package api

import (
	"net/http"
	"path"

	"github.com/vuuihc/openkin/internal/remote/worker"
	"github.com/vuuihc/openkin/internal/store"
	"github.com/vuuihc/openkin/internal/workspace"
)

func (s *Server) askRemoteTree(
	w http.ResponseWriter,
	r *http.Request,
	t store.Task,
	dir string,
	shape func(found worker.WorkspaceTreeResult) any,
) {
	workspacePath, ok := s.remoteWorkspacePath(w, r, t)
	if !ok {
		return
	}
	var found worker.WorkspaceTreeResult
	params := worker.WorkspaceTreeParams{Path: workspacePath, Dir: dir}
	if !s.askDeviceResult(w, r.Context(), t.ExecutingDeviceID, worker.QueryWorkspaceTree, params, &found) {
		return
	}
	writeJSON(w, http.StatusOK, shape(found))
}

// askRemoteFile asks the machine that runs this task for one text file of its
// workspace, and writes the answer in the caller's shape.
func (s *Server) askRemoteFile(
	w http.ResponseWriter,
	r *http.Request,
	t store.Task,
	file string,
	shape func(found worker.WorkspaceFileResult) any,
) {
	workspacePath, ok := s.remoteWorkspacePath(w, r, t)
	if !ok {
		return
	}
	var found worker.WorkspaceFileResult
	params := worker.WorkspaceFileParams{Path: workspacePath, File: file}
	if !s.askDeviceResult(w, r.Context(), t.ExecutingDeviceID, worker.QueryWorkspaceFile, params, &found) {
		return
	}
	writeJSON(w, http.StatusOK, shape(found))
}

// askRemoteChanges asks the machine that runs this task what has changed in its
// workspace, and writes the answer in the caller's shape.
func (s *Server) askRemoteChanges(
	w http.ResponseWriter,
	r *http.Request,
	t store.Task,
	shape func(found worker.WorkspaceChangesResult) any,
) {
	workspacePath, ok := s.remoteWorkspacePath(w, r, t)
	if !ok {
		return
	}
	var found worker.WorkspaceChangesResult
	params := worker.WorkspaceChangesParams{Path: workspacePath}
	if !s.askDeviceResult(w, r.Context(), t.ExecutingDeviceID, worker.QueryWorkspaceChanges, params, &found) {
		return
	}
	writeJSON(w, http.StatusOK, shape(found))
}

// askRemoteFiles asks the machine that runs this task which of its workspace's
// files match a query, and writes the answer in the caller's shape.
func (s *Server) askRemoteFiles(
	w http.ResponseWriter,
	r *http.Request,
	t store.Task,
	query string,
	shape func(found worker.WorkspaceFilesResult) any,
) {
	workspacePath, ok := s.remoteWorkspacePath(w, r, t)
	if !ok {
		return
	}
	var found worker.WorkspaceFilesResult
	params := worker.WorkspaceFilesParams{
		Path:  workspacePath,
		Query: query,
		Limit: worker.MaxWorkspaceFiles,
	}
	if !s.askDeviceResult(w, r.Context(), t.ExecutingDeviceID, worker.QueryWorkspaceFiles, params, &found) {
		return
	}
	writeJSON(w, http.StatusOK, shape(found))
}

func (s *Server) remoteWorkspacePath(w http.ResponseWriter, r *http.Request, t store.Task) (string, bool) {
	cwd, remote, err := s.Engine.RemoteWorkspaceCwd(r.Context(), t)
	if err != nil {
		writeError(w, http.StatusConflict, err.Error())
		return "", false
	}
	if !remote || cwd == "" {
		writeError(w, http.StatusConflict, errWorkspaceElsewhere.Error())
		return "", false
	}
	return cwd, true
}

func remoteTreeEntries(dir string, entries []worker.WorkspaceTreeEntry) []workspaceListEntry {
	out := make([]workspaceListEntry, 0, len(entries))
	for _, entry := range entries {
		item := workspaceListEntry{
			Name: entry.Name,
			Path: joinEntryPath(dir, entry.Name),
			Size: entry.Size,
		}
		if entry.Type == "tree" {
			item.Type = "dir"
		} else {
			item.Type = "file"
		}
		out = append(out, item)
	}
	return out
}

// remoteTree is a machine's listing in the shape the source routes answer with.
func remoteTree(entries []worker.WorkspaceTreeEntry) []workspace.TreeEntry {
	out := make([]workspace.TreeEntry, 0, len(entries))
	for _, entry := range entries {
		out = append(out, workspace.TreeEntry{Name: entry.Name, Type: entry.Type, Size: entry.Size})
	}
	return out
}

func remoteChanges(changes []worker.WorkspaceChange) []workspace.Change {
	out := make([]workspace.Change, 0, len(changes))
	for _, change := range changes {
		out = append(out, workspace.Change{
			Path:      change.Path,
			OldPath:   change.OldPath,
			Status:    change.Status,
			Additions: change.Additions,
			Deletions: change.Deletions,
			Binary:    change.Binary,
		})
	}
	return out
}

// joinEntryPath is one entry's path inside the listed directory.
func joinEntryPath(dir, name string) string {
	dir = path.Clean(dir)
	if dir == "." || dir == "" {
		return name
	}
	return path.Join(dir, name)
}
