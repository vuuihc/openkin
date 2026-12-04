package api

import (
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/store"
	"github.com/vuuihc/openkin/internal/workspace"
)

func insertWorkspaceTask(t *testing.T, st *store.Store, cwd string) string {
	t.Helper()
	return seedTask(t, st, "task-workspace", func(tk *store.Task) {
		tk.Title, tk.Cwd, tk.Prompt = "Workspace", cwd, "inspect"
	}).ID
}

func insertRawGeneration(t *testing.T, s *Server, taskID, root string, edit func(*store.WorkspaceGeneration)) store.WorkspaceGeneration {
	t.Helper()
	now := store.NowMilli()
	ws := store.WorkspaceGeneration{
		ID: taskID + ":g1", TaskID: taskID, Generation: 1,
		State: store.WorkspaceActive, SourceRoot: root, Scope: ".",
		PhysicalRoot: root, ExecutionCwd: root, CreatedAt: now, UpdatedAt: now,
	}
	if edit != nil {
		edit(&ws)
	}
	if _, err := s.Store.InsertWorkspaceAsCurrent(t.Context(), ws); err != nil {
		t.Fatal(err)
	}
	return ws
}

func TestTaskWorkspaceListAndRead(t *testing.T) {
	t.Run("list entries, symlink filter, truncation, and status codes", func(t *testing.T) {
		s, token := newTestServer(t)
		h := s.Handler()
		root := t.TempDir()
		mustWriteFile(t, filepath.Join(root, "a.txt"), "alpha")
		mustWriteFile(t, filepath.Join(root, "B.txt"), "bravo")
		mustWriteFile(t, filepath.Join(root, "dir", "nested.txt"), "nested")
		outside := filepath.Join(t.TempDir(), "outside.txt")
		mustWriteFile(t, outside, "outside")
		if err := os.Symlink(outside, filepath.Join(root, "escape-link")); err != nil {
			t.Fatal(err)
		}
		taskID := insertWorkspaceTask(t, s.Store, root)

		got := doJSON[workspaceListResponse](t, h, http.MethodGet, "/api/tasks/"+taskID+"/workspace/list", token, nil, http.StatusOK)
		if got.Path != "." || got.Truncated || len(got.Entries) != 3 ||
			got.Entries[0].Name != "dir" || got.Entries[0].Type != "dir" ||
			got.Entries[1].Name != "a.txt" || got.Entries[2].Name != "B.txt" {
			t.Fatalf("list = %+v", got)
		}
		for _, tc := range []struct {
			path string
			want int
		}{
			{"does-not-exist", http.StatusNotFound},
			{"a.txt", http.StatusBadRequest},
			{"../..", http.StatusBadRequest},
		} {
			mustStatus(t, doHTTP(t, h, http.MethodGet, "/api/tasks/"+taskID+"/workspace/list?path="+tc.path, token, nil), tc.want)
		}

		// Truncation at workspaceListLimit.
		tRoot := t.TempDir()
		for i := range workspaceListLimit + 5 {
			mustWriteFile(t, filepath.Join(tRoot, fmt.Sprintf("file-%03d.txt", i)), "x")
		}
		tID := seedTask(t, s.Store, "task-trunc", func(tk *store.Task) { tk.Cwd = tRoot }).ID
		trunc := doJSON[workspaceListResponse](t, h, http.MethodGet, "/api/tasks/"+tID+"/workspace/list", token, nil, http.StatusOK)
		if !trunc.Truncated || len(trunc.Entries) != workspaceListLimit {
			t.Fatalf("trunc=%v len=%d", trunc.Truncated, len(trunc.Entries))
		}
	})

	t.Run("read file, binary/escape/size errors, effective cwd, and remote source refusal", func(t *testing.T) {
		s, token := newTestServer(t)
		h := s.Handler()
		root := t.TempDir()
		want := "package main\n\nfunc main() {}\n"
		mustWriteFile(t, filepath.Join(root, "main.go"), want)
		mustWriteFile(t, filepath.Join(root, "dir", "nested.txt"), "nested")
		mustWriteBytes(t, filepath.Join(root, "bin.dat"), []byte("hi\x00there"))
		mustWriteFile(t, filepath.Join(root, "huge.txt"), strings.Repeat("a", workspaceReadHardLimit+1))
		mustWriteFile(t, filepath.Join(root, "truncated.txt"), strings.Repeat("z", workspaceReadSoftLimit+1024))
		taskID := insertWorkspaceTask(t, s.Store, root)

		read := doJSON[workspaceFileResponse](t, h, http.MethodGet, "/api/tasks/"+taskID+"/workspace/file?path=main.go", token, nil, http.StatusOK)
		if read.Path != "main.go" || read.Content != want || read.Truncated {
			t.Fatalf("read=%+v", read)
		}
		for _, tc := range []struct {
			path, says string
			want       int
		}{
			{"nope.txt", "", http.StatusNotFound},
			{"dir", "", http.StatusBadRequest},
			{"bin.dat", "not UTF-8 text", http.StatusBadRequest},
			{"../bin.dat", "", http.StatusBadRequest},
			{"huge.txt", "file exceeds", http.StatusRequestEntityTooLarge},
		} {
			rec := doHTTP(t, h, http.MethodGet, "/api/tasks/"+taskID+"/workspace/file?path="+tc.path, token, nil)
			mustStatus(t, rec, tc.want)
			if tc.says != "" && !strings.Contains(rec.Body.String(), tc.says) {
				t.Fatalf("%s body=%s", tc.path, rec.Body.String())
			}
		}
		soft := doJSON[workspaceFileResponse](t, h, http.MethodGet, "/api/tasks/"+taskID+"/workspace/file?path=truncated.txt", token, nil, http.StatusOK)
		if !soft.Truncated || len(soft.Content) != workspaceReadSoftLimit {
			t.Fatalf("soft=%v len=%d", soft.Truncated, len(soft.Content))
		}

		// Effective cwd vs historical cwd.
		src, execDir := t.TempDir(), t.TempDir()
		mustWriteFile(t, filepath.Join(src, "source.txt"), "src\n")
		mustWriteFile(t, filepath.Join(execDir, "isolated.txt"), "iso\n")
		seedTask(t, s.Store, "01WSEFFECTIVE0000000000001", func(tk *store.Task) {
			tk.Cwd, tk.WorkspaceMode, tk.ExecutionCwd, tk.WorkspaceRoot = src, "worktree", execDir, execDir
		})
		seedTask(t, s.Store, "01WSHISTORICAL000000000001", func(tk *store.Task) { tk.Cwd = src })
		isoList := doJSON[workspaceListResponse](t, h, http.MethodGet, "/api/tasks/01WSEFFECTIVE0000000000001/workspace/list?path=.", token, nil, http.StatusOK)
		if len(isoList.Entries) != 1 || isoList.Entries[0].Name != "isolated.txt" {
			t.Fatalf("isoList=%+v", isoList.Entries)
		}
		mustStatus(t, doHTTP(t, h, http.MethodGet, "/api/tasks/01WSEFFECTIVE0000000000001/workspace/file?path=isolated.txt", token, nil), http.StatusOK)
		mustStatus(t, doHTTP(t, h, http.MethodGet, "/api/tasks/01WSEFFECTIVE0000000000001/workspace/file?path=source.txt", token, nil), http.StatusNotFound)
		mustStatus(t, doHTTP(t, h, http.MethodGet, "/api/tasks/01WSHISTORICAL000000000001/workspace/file?path=source.txt", token, nil), http.StatusOK)

		// Source browser refuses remote task and returns 503 when Workspace nil.
		mustWriteFile(t, filepath.Join(src, "here.txt"), "hub\n")
		seedTask(t, s.Store, "task-remote-src", func(tk *store.Task) { tk.Cwd, tk.ExecutingDeviceID = src, "studio" })
		seedTask(t, s.Store, "task-local-src", func(tk *store.Task) { tk.Cwd = src })
		for _, suffix := range []string{"/source/tree", "/source/file?path=go.mod", "/source/changes"} {
			rec := doHTTP(t, h, http.MethodGet, "/api/tasks/task-remote-src"+suffix, token, nil)
			mustStatus(t, rec, http.StatusBadRequest)
			if strings.Contains(rec.Body.String(), "here.txt") {
				t.Fatalf("leaked local file on %s", suffix)
			}
		}
		mustStatus(t, doHTTP(t, h, http.MethodGet, "/api/tasks/task-local-src/source/tree", token, nil), http.StatusServiceUnavailable)
	})
}

func TestTaskWorkspaceWriteGenerationsAndGitDiffs(t *testing.T) {
	t.Run("legacy write, escapes, and active generation root", func(t *testing.T) {
		s, token := newTestServer(t)
		s.Workspace = workspace.NewManager(t.TempDir())
		h := s.Handler()
		root := t.TempDir()
		mustWriteFile(t, filepath.Join(root, "main.go"), "package main\n")
		mustWriteFile(t, filepath.Join(root, "dir", "nested.txt"), "nested")
		outside := t.TempDir()
		mustWriteFile(t, filepath.Join(outside, "secret.txt"), "secret\n")
		if err := os.Symlink(outside, filepath.Join(root, "link")); err != nil {
			t.Fatal(err)
		}
		taskID := insertWorkspaceTask(t, s.Store, root)

		want := "package main\n\nfunc main() {}\n"
		resp := doJSON[workspaceFileResponse](t, h, http.MethodPut, "/api/tasks/"+taskID+"/workspace/file", token,
			map[string]string{"path": "main.go", "content": want}, http.StatusOK)
		if resp.Path != "main.go" || resp.Content != want || int(resp.Size) != len(want) {
			t.Fatalf("write resp=%+v", resp)
		}
		mustStatus(t, doHTTP(t, h, http.MethodPut, "/api/tasks/"+taskID+"/workspace/file", token,
			map[string]string{"path": "../escape.txt", "content": "nope"}), http.StatusBadRequest)
		dirErr := doHTTP(t, h, http.MethodPut, "/api/tasks/"+taskID+"/workspace/file", token,
			map[string]string{"path": "dir", "content": "nope"})
		mustStatus(t, dirErr, http.StatusBadRequest)
		if !strings.Contains(dirErr.Body.String(), "not a regular file") {
			t.Fatalf("dir body=%s", dirErr.Body.String())
		}
		mustStatus(t, doHTTP(t, h, http.MethodPut, "/api/tasks/"+taskID+"/workspace/file", token,
			map[string]string{"path": "link/secret.txt", "content": "changed\n"}), http.StatusBadRequest)
		if data, _ := os.ReadFile(filepath.Join(outside, "secret.txt")); string(data) != "secret\n" {
			t.Fatalf("symlink escaped: %q", data)
		}

		// Legacy workspace routes follow active generation physical root without touching source.
		srcRoot, wsRoot := t.TempDir(), t.TempDir()
		mustWriteFile(t, filepath.Join(srcRoot, "main.go"), "source\n")
		mustWriteFile(t, filepath.Join(wsRoot, "main.go"), "workspace\n")
		tGen := seedTask(t, s.Store, "task-gen-legacy", func(tk *store.Task) { tk.Cwd = srcRoot }).ID
		insertRawGeneration(t, s, tGen, srcRoot, func(ws *store.WorkspaceGeneration) {
			ws.PhysicalRoot, ws.ExecutionCwd = wsRoot, wsRoot
		})
		if r := doHTTP(t, h, http.MethodGet, "/api/tasks/"+tGen+"/workspace/file?path=main.go", token, nil); r.Code != http.StatusOK || !strings.Contains(r.Body.String(), `"content":"workspace\n"`) {
			t.Fatalf("gen read=%d %s", r.Code, r.Body.String())
		}
		mustStatus(t, doHTTP(t, h, http.MethodPut, "/api/tasks/"+tGen+"/workspace/file", token,
			map[string]string{"path": "main.go", "content": "edited workspace\n"}), http.StatusOK)
		if d, _ := os.ReadFile(filepath.Join(srcRoot, "main.go")); string(d) != "source\n" {
			t.Fatalf("source mutated: %q", d)
		}
		if d, _ := os.ReadFile(filepath.Join(wsRoot, "main.go")); string(d) != "edited workspace\n" {
			t.Fatalf("workspace=%q", d)
		}
	})

	t.Run("generation write, oversized limit, lock recheck, and percent-encoded id", func(t *testing.T) {
		requireGitBin(t)
		s, token := newTestServer(t)
		s.Workspace = workspace.NewManager(t.TempDir())
		h := s.Handler()
		root := t.TempDir()
		initRepo(t, root)
		baseOID := gitOutput(t, root, "rev-parse", "HEAD")
		mustWriteFile(t, filepath.Join(root, "main.go"), "package main\n")
		gitOutput(t, root, "add", "main.go")
		gitOutput(t, root, "commit", "-q", "-m", "add main")
		mustWriteFile(t, filepath.Join(root, "round.txt"), "round\n")
		gitOutput(t, root, "add", "round.txt")
		gitOutput(t, root, "commit", "-q", "-m", "round")

		taskID := insertWorkspaceTask(t, s.Store, root)
		ws := insertRawGeneration(t, s, taskID, root, func(ws *store.WorkspaceGeneration) { ws.BaseOID = baseOID })
		encoded := strings.ReplaceAll(ws.ID, ":", "%3A")
		base := "/api/tasks/" + taskID + "/workspaces/" + encoded

		// Percent-encoded ID works on tree, file, diff (live view with committed round work), and write; cross-task 404.
		if tree := doHTTP(t, h, http.MethodGet, base+"/tree?path=.", token, nil); tree.Code != http.StatusOK || !strings.Contains(tree.Body.String(), "main.go") {
			t.Fatalf("tree=%d %s", tree.Code, tree.Body.String())
		}
		if file := doHTTP(t, h, http.MethodGet, base+"/file?path=main.go", token, nil); file.Code != http.StatusOK || !strings.Contains(file.Body.String(), `"content":"package main\n"`) {
			t.Fatalf("file=%d %s", file.Code, file.Body.String())
		}
		diff := doJSON[genDiffResponse](t, h, http.MethodGet, base+"/diff", token, nil, http.StatusOK)
		statuses := map[string]string{}
		for _, c := range diff.Changes {
			statuses[c.Path] = c.Status
		}
		if diff.View != "live" || statuses["round.txt"] != "added" || statuses["README"] != "" {
			t.Fatalf("diff view=%q changes=%v", diff.View, statuses)
		}
		seedTask(t, s.Store, "task-other", func(tk *store.Task) { tk.Cwd = root })
		mustStatus(t, doHTTP(t, h, http.MethodGet, "/api/tasks/task-other/workspaces/"+encoded+"/tree?path=.", token, nil), http.StatusNotFound)

		// Valid write.
		mustStatus(t, doHTTP(t, h, http.MethodPut, base+"/file", token, `{"path":"main.go","content":"package edited\n"}`), http.StatusOK)
		if d, _ := os.ReadFile(filepath.Join(root, "main.go")); string(d) != "package edited\n" {
			t.Fatalf("edited=%q", d)
		}

		// Oversized body 413 without consuming whole stream.
		big := `{"path":"main.go","content":"` + strings.Repeat("x", 2*workspaceWriteBodyLimit) + `"}`
		reader := strings.NewReader(big)
		mustStatus(t, doHTTP(t, h, http.MethodPut, base+"/file", token, reader), http.StatusRequestEntityTooLarge)
		if len(big)-reader.Len() > workspaceWriteBodyLimit+1 {
			t.Fatalf("consumed %d bytes", len(big)-reader.Len())
		}

		// Lock rechecks state transition after acquiring generation lock -> 409.
		unlock := s.Workspace.LockGeneration(workspace.Metadata{Root: root})
		var wg sync.WaitGroup
		var lockCode int
		wg.Add(1)
		go func() {
			defer wg.Done()
			lockCode = doHTTP(t, h, http.MethodPut, base+"/file", token, `{"path":"main.go","content":"overwritten\n"}`).Code
		}()
		time.Sleep(20 * time.Millisecond)
		if _, err := s.Store.TransitionWorkspace(t.Context(), ws.ID, []store.WorkspaceState{store.WorkspaceActive}, store.WorkspaceFinalizing); err != nil {
			unlock()
			t.Fatal(err)
		}
		unlock()
		wg.Wait()
		if lockCode != http.StatusConflict {
			t.Fatalf("locked write=%d want 409", lockCode)
		}
		if d, _ := os.ReadFile(filepath.Join(root, "main.go")); string(d) != "package edited\n" {
			t.Fatalf("stale write mutated file: %q", d)
		}
	})

	t.Run("source changes include committed branch work", func(t *testing.T) {
		requireGitBin(t)
		s, token := newTestServer(t)
		s.Workspace = workspace.NewManager(t.TempDir())
		src := t.TempDir()
		initRepo(t, src)
		gitRun(t, src, "checkout", "-q", "-b", "feature")
		mustWriteFile(t, filepath.Join(src, "committed.txt"), "branch work\n")
		gitRun(t, src, "add", "committed.txt")
		gitRun(t, src, "commit", "-q", "-m", "branch work")
		gitRun(t, src, "branch", "--set-upstream-to=main", "feature")

		seedTask(t, s.Store, "task-branch-changes", func(tk *store.Task) { tk.Cwd = src })
		got := doJSON[genDiffResponse](t, s.Handler(), http.MethodGet, "/api/tasks/task-branch-changes/source/changes", token, nil, http.StatusOK)
		var found string
		for _, c := range got.Changes {
			if c.Path == "committed.txt" {
				found = c.Status
			}
		}
		if found != "added" {
			t.Fatalf("changes = %+v", got.Changes)
		}
	})
}
