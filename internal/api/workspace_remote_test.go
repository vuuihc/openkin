package api

import (
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/vuuihc/openkin/internal/remote/worker"
	"github.com/vuuihc/openkin/internal/store"
	"github.com/vuuihc/openkin/internal/workspace"
)

func remoteTask(t *testing.T, s *Server, deviceID, cwd, anchorID string) store.Task {
	t.Helper()
	return seedTask(t, s.Store, "task-remote-"+strings.ReplaceAll(t.Name(), "/", "-"), func(tk *store.Task) {
		tk.Title, tk.Cwd, tk.Prompt = "Remote", cwd, "inspect"
		tk.ExecutingDeviceID, tk.WorkspaceAnchorID = deviceID, anchorID
	})
}

func anchoredAt(t *testing.T, s *Server, deviceID, path string) string {
	t.Helper()
	anchor, err := s.Store.EnsureDeviceAnchor(t.Context(), deviceID, path, 1)
	if err != nil {
		t.Fatal(err)
	}
	return anchor.ID
}

func checkout(t *testing.T, name string) string {
	t.Helper()
	dir := filepath.Join(t.TempDir(), name)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	initRepo(t, dir)
	return dir
}

func twoCheckouts(t *testing.T) (onTheMachine, here string) {
	t.Helper()
	return checkout(t, "work"), checkout(t, "work")
}

func TestRemoteSourceAndWorkspaceReads(t *testing.T) {
	t.Run("source tree, file, changes, files search, and workspace list hit the machine", func(t *testing.T) {
		work, here := twoCheckouts(t)
		mustWriteFile(t, filepath.Join(work, "on-the-machine.txt"), "node\n")
		mustWriteFile(t, filepath.Join(work, "note.txt"), "node\n")
		mustWriteFile(t, filepath.Join(work, "added-on-the-machine.txt"), "node\n")
		mustWriteFile(t, filepath.Join(work, "README"), "edited on the machine\n")
		mustWriteFile(t, filepath.Join(work, "machine-only-notes.md"), "node\n")
		if err := os.MkdirAll(filepath.Join(work, "src"), 0o755); err != nil {
			t.Fatal(err)
		}
		mustWriteFile(t, filepath.Join(here, "here-at-the-same-address.txt"), "hub\n")
		mustWriteFile(t, filepath.Join(here, "note.txt"), "hub\n")
		mustWriteFile(t, filepath.Join(here, "only-here.txt"), "hub\n")
		mustWriteFile(t, filepath.Join(here, "hub-only-notes.md"), "hub\n")

		s, h, master, deviceID := hubWith(t, func(s *Server) { s.Workspace = workspace.NewManager(t.TempDir()) }, nil, filepath.Dir(work))
		tk := remoteTask(t, s, deviceID, here, anchoredAt(t, s, deviceID, work))

		tree := doJSON[genTreeResponse](t, h, http.MethodGet, "/api/tasks/"+tk.ID+"/source/tree", master, nil, http.StatusOK)
		names := map[string]bool{}
		for _, e := range tree.Entries {
			names[e.Name] = true
		}
		if !names["on-the-machine.txt"] || names["here-at-the-same-address.txt"] {
			t.Fatalf("tree=%v", names)
		}

		file := doJSON[genFileResponse](t, h, http.MethodGet, "/api/tasks/"+tk.ID+"/source/file?path=note.txt", master, nil, http.StatusOK)
		if file.Content != "node\n" || file.Size != int64(len("node\n")) {
			t.Fatalf("file=%+v", file)
		}

		diff := doJSON[genDiffResponse](t, h, http.MethodGet, "/api/tasks/"+tk.ID+"/source/changes", master, nil, http.StatusOK)
		st := map[string]string{}
		for _, c := range diff.Changes {
			st[c.Path] = c.Status
		}
		if st["added-on-the-machine.txt"] != "added" || st["README"] != "modified" || st["only-here.txt"] != "" {
			t.Fatalf("changes=%v", st)
		}

		files := doJSON[genFilesResponse](t, h, http.MethodGet, "/api/tasks/"+tk.ID+"/source/files?q=notes", master, nil, http.StatusOK)
		if len(files.Files) != 1 || files.Files[0] != "machine-only-notes.md" {
			t.Fatalf("files=%v", files.Files)
		}

		wsList := doJSON[workspaceListResponse](t, h, http.MethodGet, "/api/tasks/"+tk.ID+"/workspace/list?path=.", master, nil, http.StatusOK)
		types, paths := map[string]string{}, map[string]string{}
		for _, e := range wsList.Entries {
			types[e.Name], paths[e.Name] = e.Type, e.Path
		}
		if types["README"] != "file" || paths["README"] != "README" || types["src"] != "dir" || types[".git"] != "" {
			t.Fatalf("wsList types=%v paths=%v", types, paths)
		}
		inSrc := doJSON[workspaceListResponse](t, h, http.MethodGet, "/api/tasks/"+tk.ID+"/workspace/list?path=src", master, nil, http.StatusOK)
		if inSrc.Path != "src" || len(inSrc.Entries) != 0 {
			t.Fatalf("inSrc=%+v", inSrc)
		}
	})

	t.Run("local source reads, query validation, offline, and outside roots", func(t *testing.T) {
		s, master, _ := machinesServer(t)
		s.Workspace = workspace.NewManager(t.TempDir())
		h := s.Handler()
		work := checkout(t, "work")
		if err := os.MkdirAll(filepath.Join(work, "docs"), 0o755); err != nil {
			t.Fatal(err)
		}
		mustWriteFile(t, filepath.Join(work, "here.txt"), "hub\n")
		mustWriteFile(t, filepath.Join(work, "docs/guide.md"), "# guide\n")

		seedTask(t, s.Store, "task-local", func(tk *store.Task) { tk.Cwd = work })
		seedTask(t, s.Store, "task-scoped", func(tk *store.Task) { tk.Cwd = filepath.Join(work, "docs") })

		tree := doJSON[genTreeResponse](t, h, http.MethodGet, "/api/tasks/task-local/source/tree", master, nil, http.StatusOK)
		hasHere := false
		for _, e := range tree.Entries {
			if e.Name == "here.txt" {
				hasHere = true
			}
		}
		if !hasHere {
			t.Fatalf("local tree=%+v", tree.Entries)
		}
		if f := doJSON[genFilesResponse](t, h, http.MethodGet, "/api/tasks/task-local/source/files?q=here", master, nil, http.StatusOK); len(f.Files) != 1 || f.Files[0] != "here.txt" {
			t.Fatalf("local files=%v", f.Files)
		}
		if f := doJSON[genFilesResponse](t, h, http.MethodGet, "/api/tasks/task-scoped/source/files?q=md", master, nil, http.StatusOK); len(f.Files) != 1 || f.Files[0] != "guide.md" {
			t.Fatalf("scoped files=%v", f.Files)
		}
		for _, badQ := range []string{"?q=", "?q=%20%20", "?q=" + strings.Repeat("a", worker.MaxFileQuery+1), "?q=a%0Ab"} {
			mustStatus(t, doHTTP(t, h, http.MethodGet, "/api/tasks/task-local/source/files"+badQ, master, nil), http.StatusBadRequest)
		}

		// Offline machine rejects bad query before asking machine, and reports 409 on valid query.
		_, offID := pairDevice(t, h, master)
		offTask := remoteTask(t, s, offID, work, "")
		badRemote := doHTTP(t, h, http.MethodGet, "/api/tasks/"+offTask.ID+"/source/files?q=a%0Ab", master, nil)
		mustStatus(t, badRemote, http.StatusBadRequest)
		if !strings.Contains(badRemote.Body.String(), "control character") {
			t.Fatalf("badRemote=%s", badRemote.Body.String())
		}
		offRec := doHTTP(t, h, http.MethodGet, "/api/tasks/"+offTask.ID+"/source/tree", master, nil)
		mustStatus(t, offRec, http.StatusConflict)
		if !strings.Contains(offRec.Body.String(), "not connected") {
			t.Fatalf("offRec=%s", offRec.Body.String())
		}

		// Outside roots carries machine refusal.
		s2, h2, m2, dev2 := hubWith(t, nil, nil, t.TempDir())
		outTask := remoteTask(t, s2, dev2, checkout(t, "work"), "")
		outRec := doHTTP(t, h2, http.MethodGet, "/api/tasks/"+outTask.ID+"/source/tree", m2, nil)
		mustStatus(t, outRec, http.StatusBadRequest)
		if !strings.Contains(outRec.Body.String(), "works in") {
			t.Fatalf("outRec=%s", outRec.Body.String())
		}
	})
}

func TestCreatingRemoteSessionRecordsRepoAndBranch(t *testing.T) {
	root := t.TempDir()
	work := filepath.Join(root, "app")
	if err := os.MkdirAll(work, 0o755); err != nil {
		t.Fatal(err)
	}
	initRepo(t, work)
	gitRun(t, work, "remote", "add", "origin", "https://github.com/owner/app.git")

	s, h, master, deviceID := hubWith(t, nil, nil, root)
	created := createTask(t, h, master, map[string]any{
		"agent": "claude-code", "cwd": work, "prompt": "do it", "executing_device_id": deviceID,
	})
	stored, err := s.Store.GetTask(t.Context(), created.ID)
	if err != nil || created.WorkspaceRepo != "github.com/owner/app" || created.WorkspaceBranch != "main" ||
		stored.WorkspaceRepo != "github.com/owner/app" || stored.WorkspaceBranch != "main" {
		t.Fatalf("created=%+v stored=%+v err=%v", created, stored, err)
	}

	// Away machine still creates task without claiming repo/branch.
	s2, m2, _ := machinesServer(t)
	_, offID := pairDevice(t, s2.Handler(), m2)
	off := createTask(t, s2.Handler(), m2, map[string]any{
		"agent": "claude-code", "cwd": "/work/app", "prompt": "away", "executing_device_id": offID,
	})
	if off.WorkspaceRepo != "" || off.WorkspaceBranch != "" {
		t.Fatalf("off=%+v", off)
	}
}
