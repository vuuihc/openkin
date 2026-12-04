package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"mime"
	"net/http"
	"net/url"
	"path"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/go-chi/chi/v5"

	"github.com/vuuihc/openkin/internal/remote/worker"
	"github.com/vuuihc/openkin/internal/store"
	"github.com/vuuihc/openkin/internal/workspace"
)

// A JSON string can expand each decoded byte to a six-byte \u00xx escape.
const workspaceWriteBodyLimit = 6*workspaceReadHardLimit + 64*1024

// workspaceGenEntry is one item in GET /api/tasks/{id}/workspaces.
type workspaceGenEntry struct {
	ID            string `json:"id"`
	TaskID        string `json:"task_id"`
	Generation    int    `json:"generation"`
	State         string `json:"state"`
	SourceRoot    string `json:"source_root"`
	Scope         string `json:"scope"`
	TargetBranch  string `json:"target_branch,omitempty"`
	BaseOID       string `json:"base_oid,omitempty"`
	ReviewBaseOID string `json:"review_base_oid,omitempty"`
	FinalHeadOID  string `json:"final_head_oid,omitempty"`
	FinalTreeOID  string `json:"final_tree_oid,omitempty"`
	IntegratedOID string `json:"integrated_oid,omitempty"`
	FailureReason string `json:"failure_reason,omitempty"`
	CreatedAt     int64  `json:"created_at"`
	UpdatedAt     int64  `json:"updated_at"`
	IntegratedAt  *int64 `json:"integrated_at,omitempty"`
	ReleasedAt    *int64 `json:"released_at,omitempty"`
}

// workspaceTreeResponse is GET .../tree.
type genTreeResponse struct {
	WorkspaceID string                `json:"workspace_id"`
	Generation  int                   `json:"generation"`
	View        string                `json:"view"` // live|snapshot|source
	Path        string                `json:"path"`
	Entries     []workspace.TreeEntry `json:"entries"`
	Truncated   bool                  `json:"truncated,omitempty"`
}

// workspaceFileResponse is GET .../file.
type genFileResponse struct {
	WorkspaceID string `json:"workspace_id"`
	Generation  int    `json:"generation"`
	View        string `json:"view"`
	Path        string `json:"path"`
	Size        int64  `json:"size"`
	Truncated   bool   `json:"truncated"`
	Content     string `json:"content"`
}

// genFilesResponse is GET .../source/files.
type genFilesResponse struct {
	View  string   `json:"view"`
	Files []string `json:"files"`
	// Truncated reports that more files matched than the answer carries; a caller shows the matches it has and lets the query get longer.
	Truncated bool `json:"truncated,omitempty"`
}

// workspaceDiffResponse is GET .../diff.
type genDiffResponse struct {
	WorkspaceID string             `json:"workspace_id"`
	Generation  int                `json:"generation"`
	View        string             `json:"view"`
	Changes     []workspace.Change `json:"changes"`
	// Truncated reports that Changes is the beginning of a longer list, which a machine answering about its own filesystem decides (see...
	Truncated bool `json:"truncated,omitempty"`
}

// handleListTaskWorkspaces lists all workspace generations for a task.
func (s *Server) handleListTaskWorkspaces(w http.ResponseWriter, r *http.Request) {
	t, ok := s.sourceTask(w, r)
	if !ok {
		return
	}
	wss, err := s.Store.ListTaskWorkspaces(r.Context(), t.ID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}

	entries := make([]workspaceGenEntry, 0, len(wss))
	for _, ws := range wss {
		entries = append(entries, workspaceGenEntry{
			ID:            ws.ID,
			TaskID:        ws.TaskID,
			Generation:    ws.Generation,
			State:         string(ws.State),
			SourceRoot:    ws.SourceRoot,
			Scope:         ws.Scope,
			TargetBranch:  ws.TargetBranch,
			BaseOID:       ws.BaseOID,
			ReviewBaseOID: ws.ReviewBaseOID,
			FinalHeadOID:  ws.FinalHeadOID,
			FinalTreeOID:  ws.FinalTreeOID,
			IntegratedOID: ws.IntegratedOID,
			FailureReason: ws.FailureReason,
			CreatedAt:     ws.CreatedAt,
			UpdatedAt:     ws.UpdatedAt,
			IntegratedAt:  ws.IntegratedAt,
			ReleasedAt:    ws.ReleasedAt,
		})
	}
	writeJSON(w, http.StatusOK, entries)
}

func workspaceIDParam(r *http.Request) string {
	id := chi.URLParam(r, "workspace_id")
	if decoded, err := url.PathUnescape(id); err == nil {
		return decoded
	}
	return id
}

func (s *Server) workspaceGenForTask(w http.ResponseWriter, r *http.Request) (store.WorkspaceGeneration, bool) {
	taskID := chi.URLParam(r, "id")
	ws, err := s.Store.GetWorkspace(r.Context(), workspaceIDParam(r))
	if errors.Is(err, store.ErrNotFound) || (err == nil && ws.TaskID != taskID) {
		writeError(w, http.StatusNotFound, "workspace not found")
		return store.WorkspaceGeneration{}, false
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return store.WorkspaceGeneration{}, false
	}
	return ws, true
}

func resolveSidePath(r *http.Request, ws store.WorkspaceGeneration) (side, reqPath string) {
	reqPath = r.URL.Query().Get("path")
	if reqPath == "" {
		reqPath = ws.Scope
		if reqPath == "" {
			reqPath = "."
		}
	}
	side = r.URL.Query().Get("side")
	if side == "" {
		side = defaultSide(ws.State)
	}
	return side, reqPath
}

func (s *Server) serveWorkspaceTree(w http.ResponseWriter, r *http.Request, ws store.WorkspaceGeneration, side, reqPath, treeOverride string) {
	if err := validateScopePath(ws.Scope, reqPath); err != nil {
		writeError(w, http.StatusForbidden, err.Error())
		return
	}
	if s.Workspace == nil {
		writeError(w, http.StatusServiceUnavailable, "workspace manager unavailable")
		return
	}
	meta := generationMetadata(ws)
	if side == "live" {
		entries, truncated, err := s.Workspace.ListLiveTree(r.Context(), meta, reqPath)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, genTreeResponse{
			WorkspaceID: ws.ID, Generation: ws.Generation, View: "live",
			Path: reqPath, Entries: entries, Truncated: truncated,
		})
		return
	}
	treeOID := treeOverride
	if treeOID == "" {
		switch side {
		case "base":
			if ws.BaseOID == "" {
				writeError(w, http.StatusBadRequest, "base OID not recorded")
				return
			}
			treeOID = ws.BaseOID + "^{tree}"
		case "final":
			if ws.FinalTreeOID == "" {
				writeError(w, http.StatusBadRequest, "final tree OID not recorded")
				return
			}
			treeOID = ws.FinalTreeOID
		default:
			writeError(w, http.StatusBadRequest, "side must be live, base, or final")
			return
		}
	}
	entries, err := s.Workspace.ListSnapshotTree(r.Context(), ws.TaskID, meta, treeOID, reqPath)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, genTreeResponse{
		WorkspaceID: ws.ID, Generation: ws.Generation, View: side, Path: reqPath, Entries: entries,
	})
}

func (s *Server) handleListWorkspaceTree(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.workspaceGenForTask(w, r)
	if !ok {
		return
	}
	side, reqPath := resolveSidePath(r, ws)
	s.serveWorkspaceTree(w, r, ws, side, reqPath, "")
}

func (s *Server) serveWorkspaceFile(w http.ResponseWriter, r *http.Request, ws store.WorkspaceGeneration, side, reqPath string, raw, download bool, treeOverride string) {
	if err := validateScopePath(ws.Scope, reqPath); err != nil {
		writeError(w, http.StatusForbidden, err.Error())
		return
	}
	if s.Workspace == nil {
		writeError(w, http.StatusServiceUnavailable, "workspace manager unavailable")
		return
	}
	meta := generationMetadata(ws)
	if side == "live" {
		if download {
			s.serveLiveFileDownload(w, r, meta, reqPath)
			return
		}
		if raw {
			data, err := s.Workspace.ReadLiveFileRaw(r.Context(), meta, reqPath)
			if err != nil {
				writeError(w, http.StatusBadRequest, err.Error())
				return
			}
			writeFileBytes(w, reqPath, data, true)
			return
		}
		content, err := s.Workspace.ReadLiveFile(r.Context(), meta, reqPath)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, genFileResponse{
			WorkspaceID: ws.ID, Generation: ws.Generation, View: "live",
			Path: reqPath, Size: int64(len(content)), Content: string(content),
		})
		return
	}
	treeOID := treeOverride
	if treeOID == "" {
		switch side {
		case "base":
			if ws.BaseOID == "" {
				writeError(w, http.StatusBadRequest, "base OID not recorded")
				return
			}
			treeOID = ws.BaseOID + "^{tree}"
		case "final":
			if ws.FinalTreeOID == "" {
				writeError(w, http.StatusBadRequest, "final tree OID not recorded")
				return
			}
			treeOID = ws.FinalTreeOID
		default:
			writeError(w, http.StatusBadRequest, "side must be live, base, or final")
			return
		}
	}
	data, err := s.Workspace.ReadSnapshotFile(r.Context(), ws.TaskID, meta, treeOID, reqPath)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if raw || download {
		writeFileBytes(w, reqPath, data, raw && !download)
		return
	}
	writeJSON(w, http.StatusOK, genFileResponse{
		WorkspaceID: ws.ID, Generation: ws.Generation, View: side,
		Path: reqPath, Size: int64(len(data)), Content: string(data),
	})
}

func (s *Server) handleReadWorkspaceFile(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.workspaceGenForTask(w, r)
	if !ok {
		return
	}
	reqPath := strings.TrimSpace(r.URL.Query().Get("path"))
	if reqPath == "" {
		writeError(w, http.StatusBadRequest, "path is required")
		return
	}
	side := r.URL.Query().Get("side")
	if side == "" {
		side = defaultSide(ws.State)
	}
	s.serveWorkspaceFile(w, r, ws, side, reqPath,
		r.URL.Query().Get("raw") == "1", r.URL.Query().Get("download") == "1", "")
}

func (s *Server) handleWriteWorkspaceFile(w http.ResponseWriter, r *http.Request) {
	s.writeWorkspaceFile(w, r, chi.URLParam(r, "id"), workspaceIDParam(r))
}

func (s *Server) writeWorkspaceFile(w http.ResponseWriter, r *http.Request, taskID, wsID string) {
	ws, err := s.Store.GetWorkspace(r.Context(), wsID)
	if errors.Is(err, store.ErrNotFound) || (err == nil && ws.TaskID != taskID) {
		writeError(w, http.StatusNotFound, "workspace not found")
		return
	}
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	switch ws.State {
	case store.WorkspaceActive, store.WorkspaceMergeBlocked, store.WorkspaceFinalizeBlocked:
	default:
		writeError(w, http.StatusConflict, "workspace is not writable")
		return
	}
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
	body.Path = strings.TrimSpace(body.Path)
	if body.Path == "" {
		writeError(w, http.StatusBadRequest, "path is required")
		return
	}
	if err := validateScopePath(ws.Scope, body.Path); err != nil {
		writeError(w, http.StatusForbidden, err.Error())
		return
	}
	if s.Workspace == nil {
		writeError(w, http.StatusServiceUnavailable, "workspace manager unavailable")
		return
	}
	meta := generationMetadata(ws)
	unlock := s.Workspace.LockGeneration(meta)
	defer unlock()
	ws, err = s.Store.GetWorkspace(r.Context(), wsID)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	switch ws.State {
	case store.WorkspaceActive, store.WorkspaceMergeBlocked, store.WorkspaceFinalizeBlocked:
	default:
		writeError(w, http.StatusConflict, "workspace is not writable")
		return
	}
	content, err := s.Workspace.WriteLiveFile(r.Context(), meta, body.Path, body.Content)
	if err != nil {
		status := http.StatusBadRequest
		if errors.Is(err, workspace.ErrOutputTooLarge) {
			status = http.StatusRequestEntityTooLarge
		}
		writeError(w, status, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, genFileResponse{
		WorkspaceID: ws.ID,
		Generation:  ws.Generation,
		View:        "live",
		Path:        body.Path,
		Size:        int64(len(content)),
		Content:     string(content),
	})
}

// handleGetWorkspaceDiff returns the diff for a workspace generation.
func (s *Server) handleGetWorkspaceDiff(w http.ResponseWriter, r *http.Request) {
	ws, ok := s.workspaceGenForTask(w, r)
	if !ok {
		return
	}
	if s.Workspace == nil {
		writeError(w, http.StatusServiceUnavailable, "workspace manager unavailable")
		return
	}
	meta := generationMetadata(ws)
	view := defaultSide(ws.State)
	if view == "live" {
		changes, err := s.Workspace.ListBranchChanges(r.Context(), meta)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, genDiffResponse{
			WorkspaceID: ws.ID, Generation: ws.Generation, View: "live", Changes: changes,
		})
		return
	}
	if ws.ReviewBaseOID == "" || ws.FinalTreeOID == "" {
		writeError(w, http.StatusBadRequest, "snapshot OIDs not recorded")
		return
	}
	changes, err := s.Workspace.ListSnapshotChanges(r.Context(), ws.TaskID, meta, ws.ReviewBaseOID, ws.FinalTreeOID)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, genDiffResponse{
		WorkspaceID: ws.ID, Generation: ws.Generation, View: "final", Changes: changes,
	})
}

func (s *Server) sourceTask(w http.ResponseWriter, r *http.Request) (store.Task, bool) {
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

// handleListSourceTree lists entries in the source repository tree.
func (s *Server) handleListSourceTree(w http.ResponseWriter, r *http.Request) {
	t, ok := s.sourceTask(w, r)
	if !ok {
		return
	}

	if s.Engine.RunsElsewhere(t) {
		dir := strings.TrimSpace(r.URL.Query().Get("path"))
		s.askRemoteTree(w, r, t, dir, func(found worker.WorkspaceTreeResult) any {
			return genTreeResponse{
				View:      "source",
				Path:      found.Dir,
				Entries:   remoteTree(found.Entries),
				Truncated: found.Truncated,
			}
		})
		return
	}

	if s.Workspace == nil {
		writeError(w, http.StatusServiceUnavailable, "workspace manager unavailable")
		return
	}

	meta, err := sourceWorkspaceMetadata(r.Context(), s.Workspace, t)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	reqPath := r.URL.Query().Get("path")
	if reqPath == "" {
		reqPath = meta.Scope
		if reqPath == "" {
			reqPath = "."
		}
	}
	if err := validateScopePath(meta.Scope, reqPath); err != nil {
		writeError(w, http.StatusForbidden, err.Error())
		return
	}
	entries, truncated, err := s.Workspace.ListLiveTree(r.Context(), meta, reqPath)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	writeJSON(w, http.StatusOK, genTreeResponse{
		View:      "source",
		Path:      reqPath,
		Entries:   entries,
		Truncated: truncated,
	})
}

// handleReadSourceFile reads a file from the source repository.
func (s *Server) handleReadSourceFile(w http.ResponseWriter, r *http.Request) {
	t, ok := s.sourceTask(w, r)
	if !ok {
		return
	}

	reqPath := strings.TrimSpace(r.URL.Query().Get("path"))
	if reqPath == "" {
		writeError(w, http.StatusBadRequest, "path is required")
		return
	}

	raw := r.URL.Query().Get("raw") == "1"
	download := r.URL.Query().Get("download") == "1"
	if s.Engine.RunsElsewhere(t) {
		if raw || download {
			writeError(w, http.StatusNotImplemented, "raw preview and download are not available for a remote workspace")
			return
		}
		s.askRemoteFile(w, r, t, reqPath, func(found worker.WorkspaceFileResult) any {
			return genFileResponse{
				View:      "source",
				Path:      found.File,
				Size:      int64(len(found.Content)),
				Truncated: found.Truncated,
				Content:   found.Content,
			}
		})
		return
	}

	if s.Workspace == nil {
		writeError(w, http.StatusServiceUnavailable, "workspace manager unavailable")
		return
	}

	meta, err := sourceWorkspaceMetadata(r.Context(), s.Workspace, t)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := validateScopePath(meta.Scope, reqPath); err != nil {
		writeError(w, http.StatusForbidden, err.Error())
		return
	}
	if download {
		s.serveLiveFileDownload(w, r, meta, reqPath)
		return
	}
	if raw {
		data, err := s.Workspace.ReadLiveFileRaw(r.Context(), meta, reqPath)
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeFileBytes(w, reqPath, data, true)
		return
	}
	content, err := s.Workspace.ReadLiveFile(r.Context(), meta, reqPath)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	writeJSON(w, http.StatusOK, genFileResponse{
		View:    "source",
		Path:    reqPath,
		Size:    int64(len(content)),
		Content: string(content),
	})
}

func (s *Server) handleListSourceFiles(w http.ResponseWriter, r *http.Request) {
	t, ok := s.sourceTask(w, r)
	if !ok {
		return
	}

	query, ok := sourceFileQuery(w, r)
	if !ok {
		return
	}

	if s.Engine.RunsElsewhere(t) {
		s.askRemoteFiles(w, r, t, query, func(found worker.WorkspaceFilesResult) any {
			return genFilesResponse{
				View:      "source",
				Files:     found.Files,
				Truncated: found.Truncated,
			}
		})
		return
	}

	if s.Workspace == nil {
		writeError(w, http.StatusServiceUnavailable, "workspace manager unavailable")
		return
	}
	meta, err := sourceWorkspaceMetadata(r.Context(), s.Workspace, t)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	files, truncated, err := s.Workspace.ListLiveFiles(r.Context(), meta, query, workspace.LiveFilesLimit)
	if err != nil {
		// A directory that is not a checkout has no file list; the console
		// offers no file section rather than an empty one.
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if files == nil {
		files = []string{}
	}
	writeJSON(w, http.StatusOK, genFilesResponse{
		View:      "source",
		Files:     files,
		Truncated: truncated,
	})
}

func sourceFileQuery(w http.ResponseWriter, r *http.Request) (string, bool) {
	query := strings.TrimSpace(r.URL.Query().Get("q"))
	if query == "" {
		writeError(w, http.StatusBadRequest, "q is required")
		return "", false
	}
	if len(query) > worker.MaxFileQuery {
		writeError(w, http.StatusBadRequest,
			fmt.Sprintf("q exceeds %d bytes", worker.MaxFileQuery))

		return "", false
	}
	if strings.ContainsAny(query, "\x00\n\r") {
		writeError(w, http.StatusBadRequest,
			"q contains a control character")

		return "", false
	}
	return query, true
}

func (s *Server) handleListSourceChanges(w http.ResponseWriter, r *http.Request) {
	t, ok := s.sourceTask(w, r)
	if !ok {
		return
	}

	if s.Engine.RunsElsewhere(t) {
		s.askRemoteChanges(w, r, t, func(found worker.WorkspaceChangesResult) any {
			return genDiffResponse{View: "source", Changes: remoteChanges(found.Changes), Truncated: found.Truncated}
		})
		return
	}

	if s.Workspace == nil {
		writeError(w, http.StatusServiceUnavailable, "workspace manager unavailable")
		return
	}
	meta, err := sourceWorkspaceMetadata(r.Context(), s.Workspace, t)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	changes, err := s.Workspace.ListBranchChanges(r.Context(), meta)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if changes == nil {
		// Never null: the console reads this as an array.
		changes = []workspace.Change{}
	}
	writeJSON(w, http.StatusOK, genDiffResponse{View: "source", Changes: changes})
}

// generationMetadata builds workspace.Metadata from a WorkspaceGeneration.
func generationMetadata(ws store.WorkspaceGeneration) workspace.Metadata {
	return workspace.Metadata{
		Mode:         workspace.ResolvedWorktree,
		Generation:   ws.Generation,
		SourceRoot:   ws.SourceRoot,
		Root:         ws.PhysicalRoot,
		Cwd:          ws.ExecutionCwd,
		Scope:        ws.Scope,
		BaseOID:      ws.BaseOID,
		Branch:       ws.WorkspaceBranch,
		TargetBranch: ws.TargetBranch,
	}
}

func sourceWorkspaceMetadata(ctx context.Context, manager *workspace.Manager, task store.Task) (workspace.Metadata, error) {
	source, err := manager.ResolveSource(ctx, task.Cwd)
	if err == nil {
		return workspace.Metadata{
			Mode:       workspace.ResolvedShared,
			SourceRoot: source.SourceRoot,
			Root:       source.SourceRoot,
			Cwd:        source.Cwd,
			Scope:      source.Scope,
			BaseOID:    source.HeadOID,
		}, nil
	}
	root := strings.TrimSpace(task.WorkspaceSourceRoot)
	scope := strings.TrimSpace(task.WorkspaceScope)
	if root == "" {
		root = task.Cwd
		scope = "."
	}
	if scope == "" {
		scope = "."
	}
	return workspace.Metadata{
		Mode:       workspace.ResolvedShared,
		SourceRoot: root,
		Root:       root,
		Cwd:        task.Cwd,
		Scope:      scope,
	}, nil
}

func fileResponseHeaders(w http.ResponseWriter, name string, inline bool) {
	contentType, drawable := rawFileType(name)
	w.Header().Set("Content-Type", contentType)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "no-store")
	disposition := "attachment"
	if inline && drawable {
		disposition = "inline"
	}
	// FormatMediaType quotes and escapes a name that needs it, so a file called
	// `my shot.png` cannot end the header early.
	if value := mime.FormatMediaType(disposition, map[string]string{"filename": filepath.Base(name)}); value != "" {
		w.Header().Set("Content-Disposition", value)
	}
}

// writeFileBytes answers with a file's bytes already in memory, inline only
// when the caller asks for a preview and the type is drawable.
func writeFileBytes(w http.ResponseWriter, name string, data []byte, inline bool) {
	fileResponseHeaders(w, name, inline)
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(data)
}

func (s *Server) serveLiveFileDownload(w http.ResponseWriter, r *http.Request, meta workspace.Metadata, name string) {
	file, info, err := s.Workspace.OpenLiveFile(r.Context(), meta, name)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	defer file.Close()
	fileResponseHeaders(w, name, false)
	http.ServeContent(w, r, filepath.Base(name), info.ModTime(), file)
}

func rawFileType(name string) (string, bool) {
	switch strings.ToLower(filepath.Ext(name)) {
	case ".png":
		return "image/png", true
	case ".jpg", ".jpeg":
		return "image/jpeg", true
	case ".gif":
		return "image/gif", true
	case ".webp":
		return "image/webp", true
	case ".bmp":
		return "image/bmp", true
	case ".ico":
		return "image/x-icon", true
	case ".avif":
		return "image/avif", true
	case ".pdf":
		return "application/pdf", false
	default:
		return "application/octet-stream", false
	}
}

// defaultSide returns the default view side for a workspace state.
func defaultSide(state store.WorkspaceState) string {
	switch state {
	case store.WorkspaceActive, store.WorkspaceReady,
		store.WorkspaceMergeBlocked, store.WorkspaceFinalizeBlocked,
		store.WorkspaceLegacyPending:
		return "live"
	case store.WorkspaceIntegrated, store.WorkspaceReleased:
		return "final"
	default:
		return "live"
	}
}

// validateScopePath checks that a requested path is within the task scope.
func validateScopePath(scope, reqPath string) error {
	if scope == "" || scope == "." {
		return nil
	}
	clean := path.Clean(reqPath)
	scopeClean := path.Clean(scope)
	if clean == "." {
		return fmt.Errorf("path %q is outside task scope %q", reqPath, scope)
	}
	if clean == scopeClean || strings.HasPrefix(clean, scopeClean+"/") {
		return nil
	}
	return fmt.Errorf("path %q is outside task scope %q", reqPath, scope)
}

// handleLegacyListWorkspace delegates to the current generation or original handler.
func (s *Server) handleLegacyListWorkspace(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	if s.Workspace != nil {
		if ws, err := s.Store.GetCurrentWorkspace(r.Context(), id); err == nil {
			reqPath := r.URL.Query().Get("path")
			if reqPath == "" {
				reqPath = ws.Scope
				if reqPath == "" || reqPath == "." {
					reqPath = "."
				}
			}
			s.serveWorkspaceTree(w, r, ws, defaultSide(ws.State), reqPath, "")
			return
		}
	}
	s.handleListTaskWorkspace(w, r)
}

// handleLegacyReadWorkspaceFile delegates to the current generation or original handler.
func (s *Server) handleLegacyReadWorkspaceFile(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	reqPath := strings.TrimSpace(r.URL.Query().Get("path"))
	if reqPath == "" {
		writeError(w, http.StatusBadRequest, "path is required")
		return
	}
	if s.Workspace != nil {
		if ws, err := s.Store.GetCurrentWorkspace(r.Context(), id); err == nil {
			s.serveWorkspaceFile(w, r, ws, defaultSide(ws.State), reqPath, false, false, "")
			return
		}
	}
	s.handleReadTaskWorkspaceFile(w, r)
}

// handleLegacyWriteWorkspaceFile resolves the current generation and delegates
// to the same rooted, locked writer as the generation-aware route.
func (s *Server) handleLegacyWriteWorkspaceFile(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	if s.Workspace == nil {
		s.handleWriteTaskWorkspaceFile(w, r)
		return
	}
	ws, err := s.Store.GetCurrentWorkspace(r.Context(), id)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			task, taskErr := s.Store.GetTask(r.Context(), id)
			if taskErr == nil &&
				(task.WorkspacePolicy == string(store.WorkspacePolicyShared) ||
					(task.WorkspacePolicy == "" && task.WorkspaceMode != "worktree")) {
				s.handleWriteTaskWorkspaceFile(w, r)
				return
			}
		}
		writeError(w, http.StatusConflict, "no active writable workspace generation")
		return
	}
	s.writeWorkspaceFile(w, r, id, ws.ID)
}
