package api

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/vuuihc/openkin/internal/node"
	"github.com/vuuihc/openkin/internal/workspace"
)

func gitMachineHub(t *testing.T, before func(*Server), responder *node.Responder) (*Server, http.Handler, string, string, string) {
	t.Helper()
	s, master, conns := machinesServerWith(t, before)
	h := s.Handler()
	hub := httptest.NewServer(h)
	t.Cleanup(hub.Close)
	deviceToken, deviceID := pairDevice(t, h, master)
	runResponder(t, hub.URL, deviceToken, responder)
	awaitConnected(t, conns, deviceID)
	return s, h, master, deviceToken, deviceID
}

func TestGitBranchesAndCheckoutAPI(t *testing.T) {
	requireGitBin(t)

	t.Run("missing cwd, happy path, and unavailable workspace", func(t *testing.T) {
		s, token := newTestServer(t)
		dir := t.TempDir()
		initRepo(t, dir)
		s.Workspace = workspace.NewManager(dir)
		h := s.Handler()

		mustStatus(t, doHTTP(t, h, http.MethodGet, "/api/git/branches", token, nil), http.StatusBadRequest)

		got := doJSON[gitBranchesResponse](t, h, http.MethodGet, "/api/git/branches?cwd="+dir, token, nil, http.StatusOK)
		if !got.IsGit || got.Current != "main" || len(got.Branches) < 2 {
			t.Fatalf("branches = %+v", got)
		}

		moved := doJSON[gitCheckoutResponse](t, h, http.MethodPost, "/api/git/checkout", token, map[string]string{"cwd": dir, "branch": "dev"}, http.StatusOK)
		if moved.Current != "dev" {
			t.Fatalf("moved = %+v, want dev", moved)
		}

		mustWriteFile(t, filepath.Join(dir, "README"), "dirty\n")
		mustStatus(t, doHTTP(t, h, http.MethodPost, "/api/git/checkout", token, map[string]string{"cwd": dir, "branch": "main"}), http.StatusConflict)

		s.Workspace = nil
		mustStatus(t, doHTTP(t, s.Handler(), http.MethodGet, "/api/git/branches?cwd="+dir, token, nil), http.StatusServiceUnavailable)
	})
}

func TestGitDeviceRoutingAndGuards(t *testing.T) {
	requireGitBin(t)

	t.Run("branches route to local or remote machine and encode non-null slice", func(t *testing.T) {
		work := filepath.Join(t.TempDir(), "work")
		here := filepath.Join(t.TempDir(), "here")
		for _, d := range []string{work, here} {
			if err := os.MkdirAll(d, 0o755); err != nil {
				t.Fatal(err)
			}
			initRepo(t, d)
		}
		s, h, master, deviceID := hubWith(t, func(s *Server) {
			s.Workspace = workspace.NewManager(filepath.Dir(here))
		}, nil, filepath.Dir(work))

		local := doJSON[gitBranchesResponse](t, h, http.MethodGet, "/api/git/branches?cwd="+here, master, nil, http.StatusOK)
		if !local.IsGit || local.Current != "main" {
			t.Fatalf("local branches = %+v", local)
		}
		// Asking the remote machine for a directory outside its roots fails.
		mustStatus(t, doHTTP(t, h, http.MethodGet, "/api/git/branches?cwd="+here+"&device="+deviceID, master, nil), http.StatusBadRequest)

		rec := doHTTP(t, h, http.MethodGet, "/api/git/branches?cwd="+work+"&device="+deviceID, master, nil)
		mustStatus(t, rec, http.StatusOK)
		if !strings.Contains(rec.Body.String(), `"branches":[`) {
			t.Fatalf("expected non-null branches array in %s", rec.Body.String())
		}
		remote := mustJSON[gitBranchesResponse](t, rec)
		if !remote.IsGit || remote.Current != "main" || len(remote.Branches) < 2 {
			t.Fatalf("remote branches = %+v", remote)
		}
		_ = s
	})

	t.Run("offline, unknown, gitless, relative path, and option-like branch refusals", func(t *testing.T) {
		dir := t.TempDir()
		initRepo(t, dir)

		// Paired offline machine (409) vs unknown machine (non-200 error).
		sOff, masterOff, _ := machinesServer(t)
		hOff := sOff.Handler()
		_, offlineID := pairDevice(t, hOff, masterOff)
		mustStatus(t, doHTTP(t, hOff, http.MethodGet, "/api/git/branches?cwd="+dir+"&device="+offlineID, masterOff, nil), http.StatusConflict)
		unkRec := doHTTP(t, hOff, http.MethodGet, "/api/git/branches?cwd="+dir+"&device=desktop-nobody", masterOff, nil)
		if unkRec.Code == http.StatusOK || mustJSON[map[string]string](t, unkRec)["error"] == "" {
			t.Fatalf("unknown machine = %d %s", unkRec.Code, unkRec.Body.String())
		}

		// Responder without Workspace refuses git queries cleanly.
		_, hNoGit, masterNoGit, _, devNoGit := gitMachineHub(t, nil, &node.Responder{Roots: []string{filepath.Dir(dir)}})
		noGitRec := doHTTP(t, hNoGit, http.MethodGet, "/api/git/branches?cwd="+dir+"&device="+devNoGit, masterNoGit, nil)
		mustStatus(t, noGitRec, http.StatusBadRequest)
		if mustJSON[map[string]string](t, noGitRec)["error"] == "" {
			t.Fatalf("expected error message, got %s", noGitRec.Body.String())
		}

		// Relative path and option-like branch are rejected before dispatching.
		mustStatus(t, doHTTP(t, hNoGit, http.MethodGet, "/api/git/branches?cwd=relative/dir&device="+devNoGit, masterNoGit, nil), http.StatusBadRequest)
		optRec := doHTTP(t, hNoGit, http.MethodPost, "/api/git/checkout", masterNoGit, map[string]string{
			"cwd": dir, "branch": "--force", "device": devNoGit,
		})
		mustStatus(t, optRec, http.StatusBadRequest)
		if mustJSON[map[string]string](t, optRec)["error"] == "" {
			t.Fatalf("expected error for option branch, got %s", optRec.Body.String())
		}
	})

	t.Run("checkout enforces operator locally, stays inside node roots, and handles all local spellings", func(t *testing.T) {
		work := filepath.Join(t.TempDir(), "work")
		outside := filepath.Join(t.TempDir(), "outside")
		here := filepath.Join(t.TempDir(), "here")
		for _, p := range []string{work, outside, here} {
			if err := os.MkdirAll(p, 0o755); err != nil {
				t.Fatal(err)
			}
			initRepo(t, p)
		}

		roots := []string{filepath.Dir(work)}
		_, h, master, deviceToken, deviceID := gitMachineHub(t, func(s *Server) {
			s.DesktopID = "desktop_1234abcd"
			s.Workspace = workspace.NewManager(filepath.Dir(here))
		}, &node.Responder{Roots: roots, Workspace: workspace.NewManager(roots[0])})

		// Paired device token can check out on a remote machine, but is 403 on local spellings.
		for _, spelling := range []string{"", "self", "desktop_1234abcd"} {
			got := doJSON[gitBranchesResponse](t, h, http.MethodGet, "/api/git/branches?cwd="+here+"&device="+spelling, master, nil, http.StatusOK)
			if got.Current != "main" {
				t.Fatalf("spelling %q current = %q, want main", spelling, got.Current)
			}
			mustStatus(t, doHTTP(t, h, http.MethodPost, "/api/git/checkout", deviceToken, map[string]string{
				"cwd": here, "branch": "dev", "device": spelling,
			}), http.StatusForbidden)
			if cur := gitOutput(t, here, "branch", "--show-current"); cur != "main" {
				t.Fatalf("spelling %q moved local branch to %q", spelling, cur)
			}
		}

		// Outside node roots is refused (400) and branch stays main; inside roots switches to dev.
		mustStatus(t, doHTTP(t, h, http.MethodPost, "/api/git/checkout", master, map[string]string{
			"cwd": outside, "branch": "dev", "device": deviceID,
		}), http.StatusBadRequest)
		if cur := gitOutput(t, outside, "branch", "--show-current"); cur != "main" {
			t.Fatalf("outside branch = %q, want main", cur)
		}

		moved := doJSON[gitCheckoutResponse](t, h, http.MethodPost, "/api/git/checkout", deviceToken, map[string]string{
			"cwd": work, "branch": "dev", "device": deviceID,
		}, http.StatusOK)
		if moved.Current != "dev" || gitOutput(t, work, "branch", "--show-current") != "dev" {
			t.Fatalf("remote checkout = %+v, actual = %q", moved, gitOutput(t, work, "branch", "--show-current"))
		}

		localMoved := doJSON[gitCheckoutResponse](t, h, http.MethodPost, "/api/git/checkout", master, map[string]string{
			"cwd": here, "branch": "main",
		}, http.StatusOK)
		if localMoved.Current != "main" {
			t.Fatalf("master local checkout = %+v", localMoved)
		}
	})
}
