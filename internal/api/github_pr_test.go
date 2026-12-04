package api

import (
	"context"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/vuuihc/openkin/internal/github"
	"github.com/vuuihc/openkin/internal/node"
	"github.com/vuuihc/openkin/internal/remote/worker"
	"github.com/vuuihc/openkin/internal/store"
	"github.com/vuuihc/openkin/internal/workspace"
)

func prCheckout(t *testing.T, remoteURL string) string {
	t.Helper()
	dir := filepath.Join(t.TempDir(), "work")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	initRepo(t, dir)
	if remoteURL != "" {
		gitRun(t, dir, "remote", "add", "origin", remoteURL)
	}
	return dir
}

func openPullRequest(num int) github.LookupResult {
	n := num
	return github.LookupResult{
		Source: github.SourceGH,
		PR: &github.PullRequest{
			Number: &n, URL: "https://github.com/octocat/Spoon-Knife/pull/4242",
			Title: "Ship it", State: "open", BaseBranch: "main", HeadOID: "abc123",
			CI: github.CIStatus{State: github.CISuccess, Total: 2, Passed: 2},
		},
	}
}

func recordedOn(t *testing.T, s *Server, taskID string) []store.PRObservation {
	t.Helper()
	obs, err := s.Store.ListPRObservationsByTask(t.Context(), taskID)
	if err != nil {
		t.Fatal(err)
	}
	return obs
}

func publishHub(t *testing.T, before func(*Server), fn node.PublishFunc) (*Server, http.Handler, string, string, string) {
	t.Helper()
	requireGitBin(t)
	work := prCheckout(t, "https://github.com/octocat/Spoon-Knife.git")
	s, h, master, deviceID := hubWith(t, func(s *Server) {
		s.GitHub = github.NewService(s.Store)
		if before != nil {
			before(s)
		}
	}, func(r *node.Responder) {
		r.Publish = fn
	}, filepath.Dir(work))
	return s, h, master, deviceID, work
}

func TestTaskPRAuthAndRouteStates(t *testing.T) {
	t.Run("nil service 503, unknown task 200 empty, closed store 502", func(t *testing.T) {
		s, token := newTestServer(t)
		mustStatus(t, doHTTP(t, s.Handler(), http.MethodGet, "/api/tasks/any/pr", token, nil), http.StatusServiceUnavailable)

		s.GitHub = github.NewService(s.Store)
		snap := doJSON[github.Snapshot](t, s.Handler(), http.MethodGet, "/api/tasks/no-such-task/pr", token, nil, http.StatusOK)
		if len(snap.Observations) != 0 {
			t.Fatalf("expected empty observations, got %+v", snap)
		}

		_ = s.Store.Close()
		mustStatus(t, doHTTP(t, s.Handler(), http.MethodGet, "/api/tasks/any/pr", token, nil), http.StatusBadGateway)
	})

	t.Run("paired device can refresh PR while blocked from settings", func(t *testing.T) {
		s, token := newTestServer(t)
		s.GitHub = github.NewService(s.Store)
		h := s.Handler()
		devTok, _ := pairDevice(t, h, token)

		mustStatus(t, doHTTP(t, h, http.MethodPost, "/api/tasks/no-such-task/pr/refresh", token, nil), http.StatusOK)
		mustStatus(t, doHTTP(t, h, http.MethodPost, "/api/tasks/no-such-task/pr/refresh", devTok, nil), http.StatusOK)
		mustStatus(t, doHTTP(t, h, http.MethodGet, "/api/settings", devTok, nil), http.StatusForbidden)
	})

	t.Run("member can read PR but cannot refresh or publish", func(t *testing.T) {
		s, h, master, deviceID, work := publishHub(t, accountsOn, func(_ context.Context, _ *workspace.Manager, _ github.PublishRequest) (github.PublishOutcome, error) {
			t.Fatal("member must not trigger machine publish")
			return github.PublishOutcome{}, nil
		})
		code, err := s.Accounts.IssueBootstrapCode(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		claimOwner(t, &authClient{t: t, h: h, master: master}, code)
		member := joinMember(t, s, h, "u-member", "member@example.com")
		tk := seedTask(t, s.Store, "t-member", func(row *store.Task) {
			row.OwnerUserID = "u-member"
			row.Cwd = work
			row.ExecutingDeviceID = deviceID
			row.WorkspaceAnchorID = anchoredAt(t, s, deviceID, work)
		})

		mustStatus(t, member.get("/api/tasks/"+tk.ID+"/pr"), http.StatusOK)
		mustStatus(t, member.post("/api/tasks/"+tk.ID+"/pr/refresh", nil), http.StatusForbidden)
		mustStatus(t, member.post("/api/tasks/"+tk.ID+"/pr/publish", map[string]string{"title": "hi"}), http.StatusForbidden)
	})
}

func TestRemoteTaskPRObserveAndCache(t *testing.T) {
	requireGitBin(t)

	t.Run("refresh asks machine, caches snapshot, and serves GET without re-asking", func(t *testing.T) {
		work := prCheckout(t, "https://github.com/octocat/Spoon-Knife.git")
		calls := 0
		s, h, master, deviceID := hubWith(t, func(s *Server) {
			s.GitHub = github.NewService(s.Store)
		}, func(r *node.Responder) {
			r.Observe = func(_ context.Context, repo github.Repo, branch string) (github.LookupResult, error) {
				calls++
				return openPullRequest(4242), nil
			}
		}, filepath.Dir(work))
		tk := remoteTask(t, s, deviceID, work, anchoredAt(t, s, deviceID, work))
		stale := "stale-branch"
		_ = s.Store.UpdateTask(t.Context(), tk.ID, store.TaskPatch{WorkspaceBranch: &stale})

		snap := doJSON[github.Snapshot](t, h, http.MethodPost, "/api/tasks/"+tk.ID+"/pr/refresh", master, nil, http.StatusOK)
		if calls != 1 || len(snap.Observations) != 1 || *snap.Observations[0].Number != 4242 ||
			snap.Observations[0].Source != github.SourceGH || !strings.Contains(snap.Observations[0].CISummary, `"passed":2`) {
			t.Fatalf("refresh snap = %+v (calls=%d)", snap, calls)
		}
		gotTask, _ := s.Store.GetTask(t.Context(), tk.ID)
		if gotTask.WorkspaceBranch != "main" {
			t.Fatalf("WorkspaceBranch = %q, want main", gotTask.WorkspaceBranch)
		}

		cached := doJSON[github.Snapshot](t, h, http.MethodGet, "/api/tasks/"+tk.ID+"/pr", master, nil, http.StatusOK)
		if calls != 1 || len(cached.Observations) != 1 || *cached.Observations[0].Number != 4242 {
			t.Fatalf("cached GET = %+v (calls=%d)", cached, calls)
		}
	})

	t.Run("offline machine and failed observe preserve last known PR number and record error", func(t *testing.T) {
		// Offline machine preserves cached PR #42 and notes not connected.
		sOff, masterOff, _ := machinesServerWith(t, func(s *Server) { s.GitHub = github.NewService(s.Store) })
		hOff := sOff.Handler()
		_, devOff := pairDevice(t, hOff, masterOff)
		tkOff := remoteTask(t, sOff, devOff, "/remote/work", anchoredAt(t, sOff, devOff, "/remote/work"))
		repo := "github.com/octocat/spoon-knife"
		br := "main"
		_ = sOff.Store.UpdateTask(t.Context(), tkOff.ID, store.TaskPatch{WorkspaceRepo: &repo, WorkspaceBranch: &br})
		n := 42
		if err := sOff.Store.RecordPRObservation(t.Context(), store.PRObservation{
			Repo: repo, HeadBranch: br, TaskID: tkOff.ID, Number: &n, Source: github.SourceGH,
			AttemptedAt: store.NowMilli(), ObservedAt: ptrInt64(store.NowMilli()),
		}); err != nil {
			t.Fatal(err)
		}
		offSnap := doJSON[github.Snapshot](t, hOff, http.MethodPost, "/api/tasks/"+tkOff.ID+"/pr/refresh", masterOff, nil, http.StatusOK)
		if len(offSnap.Observations) != 1 || *offSnap.Observations[0].Number != 42 || !strings.Contains(offSnap.Observations[0].LastError, "not connected") {
			t.Fatalf("offline refresh = %+v", offSnap)
		}

		// Observe failure preserves #42 and records reason.
		work := prCheckout(t, "https://github.com/octocat/Spoon-Knife.git")
		s, h, master, deviceID := hubWith(t, func(s *Server) {
			s.GitHub = github.NewService(s.Store)
		}, func(r *node.Responder) {
			r.Observe = func(context.Context, github.Repo, string) (github.LookupResult, error) {
				return github.LookupResult{}, errors.New("gh: not logged in; anonymous: rate limited")
			}
		}, filepath.Dir(work))
		tk := remoteTask(t, s, deviceID, work, anchoredAt(t, s, deviceID, work))
		_ = s.Store.UpdateTask(t.Context(), tk.ID, store.TaskPatch{WorkspaceRepo: &repo, WorkspaceBranch: &br})
		if err := s.Store.RecordPRObservation(t.Context(), store.PRObservation{
			Repo: repo, HeadBranch: br, TaskID: tk.ID, Number: &n, Source: github.SourceGH,
			AttemptedAt: store.NowMilli(), ObservedAt: ptrInt64(store.NowMilli()),
		}); err != nil {
			t.Fatal(err)
		}
		errSnap := doJSON[github.Snapshot](t, h, http.MethodPost, "/api/tasks/"+tk.ID+"/pr/refresh", master, nil, http.StatusOK)
		if len(errSnap.Observations) != 1 || *errSnap.Observations[0].Number != 42 || !strings.Contains(errSnap.Observations[0].LastError, "rate limited") {
			t.Fatalf("error refresh = %+v", errSnap)
		}
	})
}

func ptrInt64(v int64) *int64 { return &v }

func TestPublishTaskPR(t *testing.T) {
	mustRepo := github.Repo{Owner: "octocat", Name: "Spoon-Knife"}

	t.Run("publishes remote checkout, updates task branch, and handles re-publish without wiping PR", func(t *testing.T) {
		var calls int
		var lastReq github.PublishRequest
		s, h, master, deviceID, work := publishHub(t, nil, func(_ context.Context, _ *workspace.Manager, req github.PublishRequest) (github.PublishOutcome, error) {
			calls++
			lastReq = req
			if calls == 1 {
				return github.PublishOutcome{
					Dir: req.Dir, Repo: mustRepo, Branch: "kin/task/t1/g1", HeadOID: "head-1",
					Pushed: true, Number: 4242, URL: "https://github.com/octocat/Spoon-Knife/pull/4242",
				}, nil
			}
			return github.PublishOutcome{
				Dir: req.Dir, Repo: mustRepo, Branch: "kin/task/t1/g1",
				Pushed: true, Number: 0, Reason: "a pull request already exists",
			}, nil
		})
		tk := remoteTask(t, s, deviceID, work, anchoredAt(t, s, deviceID, work))

		rep := doJSON[github.PublishReport](t, h, http.MethodPost, "/api/tasks/"+tk.ID+"/pr/publish", master,
			map[string]string{"title": "Ship it", "body": "Details"}, http.StatusOK)
		if rep.Number != 4242 || rep.Branch != "kin/task/t1/g1" || lastReq.Dir != work || lastReq.Title != "Ship it" || lastReq.Body != "Details" {
			t.Fatalf("publish rep=%+v req=%+v", rep, lastReq)
		}
		gotTask, _ := s.Store.GetTask(t.Context(), tk.ID)
		if gotTask.WorkspaceBranch != "kin/task/t1/g1" {
			t.Fatalf("WorkspaceBranch = %q", gotTask.WorkspaceBranch)
		}
		if obs := recordedOn(t, s, tk.ID); len(obs) != 1 || *obs[0].Number != 4242 {
			t.Fatalf("recorded obs = %+v", obs)
		}

		// Second publish with Number=0 keeps #4242 intact.
		rep2 := doJSON[github.PublishReport](t, h, http.MethodPost, "/api/tasks/"+tk.ID+"/pr/publish", master,
			map[string]string{"title": "Again", "body": ""}, http.StatusOK)
		if !rep2.Pushed || rep2.Number != 0 || !strings.Contains(rep2.Reason, "already exists") {
			t.Fatalf("second publish = %+v", rep2)
		}
		if obs := recordedOn(t, s, tk.ID); len(obs) != 1 || *obs[0].Number != 4242 {
			t.Fatalf("second publish wiped observation: %+v", obs)
		}
	})

	t.Run("blocked, machine error, malformed outcome, validation, local task 409, and 404", func(t *testing.T) {
		var mode string
		var calls int
		s, h, master, deviceID, work := publishHub(t, nil, func(_ context.Context, _ *workspace.Manager, req github.PublishRequest) (github.PublishOutcome, error) {
			calls++
			switch mode {
			case "blocked":
				return github.PublishOutcome{Dir: req.Dir, Repo: mustRepo, Branch: "main", Blocked: github.PublishBlockedDefault, Reason: "default branch"}, nil
			case "err":
				return github.PublishOutcome{}, errors.New("push rejected: non-fast-forward")
			case "empty":
				return github.PublishOutcome{Dir: req.Dir, Repo: mustRepo, Branch: "main"}, nil
			case "bad-repo":
				return github.PublishOutcome{Dir: req.Dir, Branch: "feat", Pushed: true, Number: 7}, nil
			}
			return github.PublishOutcome{}, nil
		})
		tk := remoteTask(t, s, deviceID, work, anchoredAt(t, s, deviceID, work))

		// Unknown task -> 404, local task -> 409.
		mustStatus(t, doHTTP(t, h, http.MethodPost, "/api/tasks/missing/pr/publish", master, map[string]string{"title": "t"}), http.StatusNotFound)
		local := seedTask(t, s.Store, "t-local")
		localRec := doHTTP(t, h, http.MethodPost, "/api/tasks/"+local.ID+"/pr/publish", master, map[string]string{"title": "t"})
		mustStatus(t, localRec, http.StatusConflict)
		if !strings.Contains(localRec.Body.String(), "only writes in the checkouts") || mustJSON[map[string]string](t, localRec)["code"] != "session_runs_here" {
			t.Fatalf("local publish = %s", localRec.Body.String())
		}

		// Client validation never touches machine.
		for _, body := range []any{
			map[string]string{"title": "   "},
			map[string]string{"title": "two\nlines"},
			map[string]string{"title": "t", "body": strings.Repeat("x", worker.MaxPRBody+1)},
			map[string]string{"title": "t", "body": strings.Repeat("x", publishPRBodyLimit+1)},
		} {
			mustStatus(t, doHTTP(t, h, http.MethodPost, "/api/tasks/"+tk.ID+"/pr/publish", master, body), http.StatusBadRequest)
		}
		if calls != 0 {
			t.Fatalf("validation should not hit machine, got %d calls", calls)
		}

		mode = "blocked"
		blocked := doJSON[github.PublishReport](t, h, http.MethodPost, "/api/tasks/"+tk.ID+"/pr/publish", master, map[string]string{"title": "t"}, http.StatusOK)
		if blocked.Pushed || blocked.Number != 0 || blocked.Blocked != github.PublishBlockedDefault || len(recordedOn(t, s, tk.ID)) != 0 {
			t.Fatalf("blocked = %+v", blocked)
		}

		mode = "err"
		errRec := doHTTP(t, h, http.MethodPost, "/api/tasks/"+tk.ID+"/pr/publish", master, map[string]string{"title": "t"})
		mustStatus(t, errRec, http.StatusBadRequest)
		if !strings.Contains(errRec.Body.String(), "non-fast-forward") {
			t.Fatalf("errRec = %s", errRec.Body.String())
		}

		// Check actual status on machine error and invalid outcomes:
		// askDeviceResult writes 400 when responder errors, and RecordPublish failure returns 502.
		for _, tc := range []struct {
			m    string
			want int
		}{
			{"empty", http.StatusBadGateway},
			{"bad-repo", http.StatusBadGateway},
		} {
			mode = tc.m
			mustStatus(t, doHTTP(t, h, http.MethodPost, "/api/tasks/"+tk.ID+"/pr/publish", master, map[string]string{"title": "t"}), tc.want)
		}
		if len(recordedOn(t, s, tk.ID)) != 0 {
			t.Fatalf("no PR observation should be stored on failure")
		}
	})
}
