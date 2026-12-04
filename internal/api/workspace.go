package api

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/vuuihc/openkin/internal/remote/worker"
	"github.com/vuuihc/openkin/internal/store"
	"github.com/vuuihc/openkin/internal/workspace"
)

const (
	workspaceListLimit     = 500
	workspaceReadSoftLimit = 512 * 1024
	workspaceReadHardLimit = 1024 * 1024
)

type workspaceListEntry struct {
	Name string `json:"name"`
	Path string `json:"path"`
	Type string `json:"type"`
	Size int64  `json:"size,omitempty"`
}

type workspaceListResponse struct {
	Root      string               `json:"root"`
	Path      string               `json:"path"`
	Entries   []workspaceListEntry `json:"entries"`
	Truncated bool                 `json:"truncated,omitempty"`
}

type workspaceFileResponse struct {
	Root      string `json:"root"`
	Path      string `json:"path"`
	Size      int64  `json:"size"`
	Truncated bool   `json:"truncated"`
	Content   string `json:"content"`
}

type workspaceEnv struct {
	Root string
}

type workspaceResolvedPath struct {
	Abs string
	Rel string
}

func newWorkspaceEnv(cwd string) (*workspaceEnv, error) {
	if strings.TrimSpace(cwd) == "" {
		return nil, errors.New("task cwd is empty")
	}
	abs, err := filepath.Abs(cwd)
	if err != nil {
		return nil, err
	}
	root, err := filepath.EvalSymlinks(abs)
	if err != nil {
		root = abs
	}
	fi, err := os.Stat(root)
	if err != nil {
		return nil, fmt.Errorf("cwd %q: %w", root, err)
	}
	if !fi.IsDir() {
		return nil, fmt.Errorf("cwd %q is not a directory", root)
	}
	return &workspaceEnv{Root: root}, nil
}

func (e *workspaceEnv) resolvePath(p string) (workspaceResolvedPath, error) {
	p = strings.TrimSpace(p)
	if p == "" {
		p = "."
	}
	p = filepath.FromSlash(p)

	var candidate string
	if filepath.IsAbs(p) {
		candidate = filepath.Clean(p)
	} else {
		candidate = filepath.Clean(filepath.Join(e.Root, p))
	}
	if !pathWithinRoot(e.Root, candidate) {
		return workspaceResolvedPath{}, fmt.Errorf("path %q escapes workspace %q", p, e.Root)
	}

	abs := candidate
	if real, err := filepath.EvalSymlinks(candidate); err == nil {
		abs = real
	}
	if !pathWithinRoot(e.Root, abs) {
		return workspaceResolvedPath{}, fmt.Errorf("path %q escapes workspace %q", p, e.Root)
	}

	rel, err := filepath.Rel(e.Root, candidate)
	if err != nil {
		return workspaceResolvedPath{}, err
	}
	if rel == "." {
		return workspaceResolvedPath{Abs: abs, Rel: "."}, nil
	}
	if strings.HasPrefix(rel, ".."+string(os.PathSeparator)) || rel == ".." {
		return workspaceResolvedPath{}, fmt.Errorf("path %q escapes workspace %q", p, e.Root)
	}
	return workspaceResolvedPath{Abs: abs, Rel: filepath.ToSlash(rel)}, nil
}

func pathWithinRoot(root, target string) bool {
	root = filepath.Clean(root)
	target = filepath.Clean(target)
	if root == target {
		return true
	}
	sep := string(os.PathSeparator)
	return strings.HasPrefix(target, root+sep)
}

var errWorkspaceElsewhere = errors.New("this task runs on another machine, so its files are not here")

// writeWorkspaceEnvError maps the two ways a task's workspace can be out of
// reach onto statuses a client can act on: gone, or not on this machine.
func writeWorkspaceEnvError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, store.ErrNotFound):
		writeError(w, http.StatusNotFound, "not found")
	case errors.Is(err, errWorkspaceElsewhere):
		writeError(w, http.StatusConflict, err.Error())
	default:
		writeError(w, http.StatusBadRequest, err.Error())
	}
}

func (s *Server) taskForWorkspaceRead(w http.ResponseWriter, r *http.Request) (store.Task, bool) {
	t, err := s.Engine.Get(r.Context(), chi.URLParam(r, "id"))
	switch {
	case errors.Is(err, store.ErrNotFound):
		writeError(w, http.StatusNotFound, "not found")
		return store.Task{}, false
	case err != nil:
		writeError(w, http.StatusInternalServerError, err.Error())
		return store.Task{}, false
	}
	return t, true
}

func (s *Server) workspaceEnvForTask(r *http.Request) (*workspaceEnv, error) {
	id := chi.URLParam(r, "id")
	t, err := s.Engine.Get(r.Context(), id)
	if err != nil {
		return nil, err
	}
	if s.Engine.RunsElsewhere(t) {
		return nil, fmt.Errorf("%w (device %s)", errWorkspaceElsewhere, t.ExecutingDeviceID)
	}
	return newWorkspaceEnv(t.EffectiveCwd())
}

func (s *Server) handleListTaskWorkspace(w http.ResponseWriter, r *http.Request) {
	if t, ok := s.taskForWorkspaceRead(w, r); !ok {
		return
	} else if s.Engine.RunsElsewhere(t) {
		dir := strings.TrimSpace(r.URL.Query().Get("path"))
		s.askRemoteTree(w, r, t, dir, func(found worker.WorkspaceTreeResult) any {
			return workspaceListResponse{
				Root:      found.Path,
				Path:      found.Dir,
				Entries:   remoteTreeEntries(found.Dir, found.Entries),
				Truncated: found.Truncated,
			}
		})
		return
	}

	env, err := s.workspaceEnvForTask(r)
	if err != nil {
		writeWorkspaceEnvError(w, err)
		return
	}

	resolved, err := env.resolvePath(r.URL.Query().Get("path"))
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	fi, err := os.Stat(resolved.Abs)
	if errors.Is(err, fs.ErrNotExist) {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if !fi.IsDir() {
		writeError(w, http.StatusBadRequest, "path is not a directory")
		return
	}

	dirEntries, err := os.ReadDir(resolved.Abs)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	resp := workspaceListResponse{
		Root:    env.Root,
		Path:    resolved.Rel,
		Entries: make([]workspaceListEntry, 0, minInt(len(dirEntries), workspaceListLimit)),
	}
	for _, entry := range dirEntries {
		childRel := entry.Name()
		if resolved.Rel != "." {
			childRel = path.Join(resolved.Rel, childRel)
		}
		child, err := env.resolvePath(childRel)
		if err != nil {
			continue
		}
		info, err := os.Stat(child.Abs)
		if err != nil {
			if errors.Is(err, fs.ErrPermission) || errors.Is(err, fs.ErrNotExist) {
				continue
			}
			continue
		}

		item := workspaceListEntry{
			Name: entry.Name(),
			Path: child.Rel,
		}
		switch {
		case info.IsDir():
			item.Type = "dir"
		case info.Mode().IsRegular():
			item.Type = "file"
			item.Size = info.Size()
		default:
			continue
		}

		if len(resp.Entries) >= workspaceListLimit {
			resp.Truncated = true
			continue
		}
		resp.Entries = append(resp.Entries, item)
	}

	sort.Slice(resp.Entries, func(i, j int) bool {
		a, b := resp.Entries[i], resp.Entries[j]
		if a.Type != b.Type {
			return a.Type == "dir"
		}
		an, bn := strings.ToLower(a.Name), strings.ToLower(b.Name)
		if an != bn {
			return an < bn
		}
		return a.Name < b.Name
	})

	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) handleReadTaskWorkspaceFile(w http.ResponseWriter, r *http.Request) {
	reqPath := strings.TrimSpace(r.URL.Query().Get("path"))
	if reqPath == "" {
		writeError(w, http.StatusBadRequest, "path is required")
		return
	}

	if t, ok := s.taskForWorkspaceRead(w, r); !ok {
		return
	} else if s.Engine.RunsElsewhere(t) {
		s.askRemoteFile(w, r, t, reqPath, func(found worker.WorkspaceFileResult) any {
			return workspaceFileResponse{
				Root:      found.Path,
				Path:      found.File,
				Size:      found.Size,
				Truncated: found.Truncated,
				Content:   found.Content,
			}
		})
		return
	}

	env, err := s.workspaceEnvForTask(r)
	if err != nil {
		writeWorkspaceEnvError(w, err)
		return
	}

	data, err := workspace.ReadLiveFile(workspace.SharedMetadata(env.Root), reqPath)
	if errors.Is(err, fs.ErrNotExist) {
		writeError(w, http.StatusNotFound, "not found")
		return
	}
	if err != nil {
		status := http.StatusBadRequest
		if errors.Is(err, workspace.ErrOutputTooLarge) {
			status = http.StatusRequestEntityTooLarge
		}
		writeError(w, status, err.Error())
		return
	}

	size := len(data)
	truncated := false
	if len(data) > workspaceReadSoftLimit {
		data = workspace.TrimValidUTF8(data[:workspaceReadSoftLimit])
		truncated = true
	}

	writeJSON(w, http.StatusOK, workspaceFileResponse{
		Root:      env.Root,
		Path:      filepath.ToSlash(filepath.Clean(reqPath)),
		Size:      int64(size),
		Truncated: truncated,
		Content:   string(data),
	})
}

func (s *Server) handleWriteTaskWorkspaceFile(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Path    string `json:"path"`
		Content string `json:"content"`
	}
	r.Body = http.MaxBytesReader(w, r.Body, workspaceWriteBodyLimit)
	decoder := json.NewDecoder(r.Body)
	decodeErr := decoder.Decode(&body)
	if decodeErr == nil {
		decodeErr = ensureJSONEOF(decoder)
	}
	if decodeErr != nil {
		if _, ok := errors.AsType[*http.MaxBytesError](decodeErr); ok {
			writeError(w, http.StatusRequestEntityTooLarge, "request body too large")
			return
		}
		writeError(w, http.StatusBadRequest, "invalid json")
		return
	}

	reqPath := strings.TrimSpace(body.Path)
	if reqPath == "" {
		writeError(w, http.StatusBadRequest, "path is required")
		return
	}
	env, err := s.workspaceEnvForTask(r)
	if err != nil {
		writeWorkspaceEnvError(w, err)
		return
	}

	content, err := workspace.WriteLiveFile(
		workspace.Metadata{Root: env.Root, Scope: "."},
		reqPath,
		body.Content,
	)
	if err != nil {
		status := http.StatusBadRequest
		if errors.Is(err, workspace.ErrOutputTooLarge) {
			status = http.StatusRequestEntityTooLarge
		}
		writeError(w, status, err.Error())
		return
	}

	writeJSON(w, http.StatusOK, workspaceFileResponse{
		Root:      env.Root,
		Path:      filepath.ToSlash(filepath.Clean(reqPath)),
		Size:      int64(len(content)),
		Truncated: false,
		Content:   string(content),
	})
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}
