package api

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/vuuihc/openkin/internal/node"
	"github.com/vuuihc/openkin/internal/remote/worker"
)

func gitOriginWithBranches(t *testing.T, extra int) string {
	t.Helper()
	gitPath, err := exec.LookPath("git")
	if err != nil {
		t.Skip("git not installed")
	}
	run := func(dir, stdin string, args ...string) {
		t.Helper()
		cmd := exec.Command(gitPath, args...)
		if dir != "" {
			cmd.Dir = dir
		}
		cmd.Stdin = strings.NewReader(stdin)
		cmd.Env = append(os.Environ(), "GIT_CONFIG_GLOBAL=/dev/null", "GIT_CONFIG_SYSTEM=/dev/null", "GIT_CONFIG_COUNT=0", "GIT_TERMINAL_PROMPT=0")
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v: %s", args, err, out)
		}
	}
	work := t.TempDir()
	run(work, "", "init", "-b", "main")
	run(work, "", "config", "user.email", "owner@example.com")
	run(work, "", "config", "user.name", "Owner")
	mustWriteFile(t, filepath.Join(work, "README.md"), "hello\n")
	run(work, "", "add", "README.md")
	run(work, "", "commit", "-m", "first")
	run(work, "", "branch", "alpha")
	if extra > 0 {
		var refs strings.Builder
		for i := range extra {
			fmt.Fprintf(&refs, "create refs/heads/b%04d HEAD\n", i)
		}
		run(work, refs.String(), "update-ref", "--stdin")
	}
	parent := t.TempDir()
	bare := filepath.Join(parent, "origin")
	run("", "", "clone", "--bare", work, bare)
	run(bare, "", "update-server-info")
	srv := httptest.NewServer(http.FileServer(http.Dir(parent)))
	t.Cleanup(srv.Close)
	return srv.URL + "/origin"
}

func fetchedMachine(t *testing.T) (http.Handler, string, string, string) {
	t.Helper()
	checkoutRoot := filepath.Join(t.TempDir(), "checkouts")
	s, h, master, deviceID := hubWith(t, nil, func(r *node.Responder) { r.CheckoutRoot = checkoutRoot }, checkoutRoot)
	_ = s
	return h, master, deviceID, checkoutRoot
}

func assertNothingFetched(t *testing.T, checkoutRoot string) {
	t.Helper()
	entries, err := os.ReadDir(checkoutRoot)
	if err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	if len(entries) != 0 {
		t.Fatalf("checkoutRoot has %v", entries)
	}
}

func TestMachineRepoBranchesAndPrepare(t *testing.T) {
	h, token, deviceID, checkoutRoot := fetchedMachine(t)
	repo := gitOriginWithBranches(t, 0)

	// Branches answer without cloning, and clone_url feeds prepare.
	branches := doJSON[struct {
		CloneURL      string   `json:"clone_url"`
		DefaultBranch string   `json:"default_branch"`
		Branches      []string `json:"branches"`
	}](t, h, http.MethodGet, "/api/machines/"+deviceID+"/repo/branches?repo="+url.QueryEscape(repo), token, nil, http.StatusOK)
	if strings.Join(branches.Branches, ",") != "alpha,main" || branches.DefaultBranch != "main" || branches.CloneURL != repo {
		t.Fatalf("branches = %+v", branches)
	}
	assertNothingFetched(t, checkoutRoot)

	type prepResp struct {
		Path   string `json:"path"`
		Branch string `json:"branch"`
		Cloned bool   `json:"cloned"`
	}
	first := doJSON[prepResp](t, h, http.MethodPost, "/api/machines/"+deviceID+"/repo/prepare", token,
		map[string]string{"repo": branches.CloneURL, "branch": "alpha"}, http.StatusOK)
	if !first.Cloned || first.Branch != "alpha" || !strings.HasPrefix(first.Path, checkoutRoot+string(filepath.Separator)) {
		t.Fatalf("first prepare = %+v", first)
	}
	if info, err := os.Stat(first.Path); err != nil || !info.IsDir() {
		t.Fatalf("missing checkout at %q: %v", first.Path, err)
	}
	second := doJSON[prepResp](t, h, http.MethodPost, "/api/machines/"+deviceID+"/repo/prepare", token,
		map[string]string{"repo": repo, "branch": "alpha"}, http.StatusOK)
	if second.Cloned || second.Path != first.Path || second.Branch != "alpha" {
		t.Fatalf("second prepare = %+v", second)
	}

	// Branch listing stops at MaxBranches and reports Truncated.
	many := gitOriginWithBranches(t, worker.MaxBranches+1)
	capped := doJSON[struct {
		Branches  []string `json:"branches"`
		Truncated bool     `json:"truncated"`
	}](t, h, http.MethodGet, "/api/machines/"+deviceID+"/repo/branches?repo="+url.QueryEscape(many), token, nil, http.StatusOK)
	if len(capped.Branches) != worker.MaxBranches || !capped.Truncated {
		t.Fatalf("capped = len %d truncated=%v", len(capped.Branches), capped.Truncated)
	}
}

func TestMachineRepoRefusalsAndBoundaries(t *testing.T) {
	t.Run("invalid repo args fetch nothing", func(t *testing.T) {
		h, token, deviceID, checkoutRoot := fetchedMachine(t)
		for _, tc := range []struct{ repo, says string }{
			{"ext::sh -c whoami", "ext"},
			{"repo", "owner/repo"},
			{"", "repo"},
		} {
			rec := doHTTP(t, h, http.MethodPost, "/api/machines/"+deviceID+"/repo/prepare", token, map[string]string{"repo": tc.repo, "branch": "main"})
			mustStatus(t, rec, http.StatusBadRequest)
			if !strings.Contains(rec.Body.String(), tc.says) {
				t.Fatalf("repo=%q error=%s", tc.repo, rec.Body.String())
			}
		}
		assertNothingFetched(t, checkoutRoot)
	})

	t.Run("no checkout root or outside roots", func(t *testing.T) {
		_, h1, master1, dev1 := hubWith(t, nil, nil, treeOf(t))
		rec1 := doHTTP(t, h1, http.MethodPost, "/api/machines/"+dev1+"/repo/prepare", master1, map[string]string{"repo": "owner/repo", "branch": "main"})
		mustStatus(t, rec1, http.StatusBadRequest)
		if !strings.Contains(rec1.Body.String(), "nowhere to fetch") {
			t.Fatalf("rec1 = %s", rec1.Body.String())
		}

		checkoutRoot := filepath.Join(t.TempDir(), "checkouts")
		_, h2, master2, dev2 := hubWith(t, nil, func(r *node.Responder) { r.CheckoutRoot = checkoutRoot }, treeOf(t))
		rec2 := doHTTP(t, h2, http.MethodPost, "/api/machines/"+dev2+"/repo/prepare", master2, map[string]string{"repo": gitOriginWithBranches(t, 0), "branch": "main"})
		mustStatus(t, rec2, http.StatusBadRequest)
		if !strings.Contains(rec2.Body.String(), "not a directory this machine works in") {
			t.Fatalf("rec2 = %s", rec2.Body.String())
		}
	})

	t.Run("guest, offline, and unknown device", func(t *testing.T) {
		s, master, _ := machinesServer(t)
		h := s.Handler()
		guestSession(t, s)
		for _, tc := range []struct{ method, path, body string }{
			{http.MethodGet, "/api/machines/self/repo/branches?repo=owner/repo", ""},
			{http.MethodPost, "/api/machines/self/repo/prepare", `{"repo":"owner/repo"}`},
		} {
			mustStatus(t, doHTTP(t, h, tc.method, tc.path, "", tc.body, func(r *http.Request) {
				r.AddCookie(guestCookie())
			}), http.StatusForbidden)
		}

		tok, offID := pairDevice(t, h, master)
		mustStatus(t, doHTTP(t, h, http.MethodPost, "/api/machines/"+offID+"/repo/prepare", tok, map[string]string{"repo": "owner/repo", "branch": "main"}), http.StatusConflict)
		unk := doHTTP(t, h, http.MethodPost, "/api/machines/device-nobody/repo/prepare", master, map[string]string{"repo": "owner/repo", "branch": "main"})
		mustStatus(t, unk, http.StatusBadRequest)
		if !strings.Contains(unk.Body.String(), "unknown device") {
			t.Fatalf("unknown = %s", unk.Body.String())
		}
	})
}
