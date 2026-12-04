package api

import (
	"context"
	"errors"
	"net/http"
	"path/filepath"
	"strings"
	"testing"

	"github.com/vuuihc/openkin/internal/node"
	"github.com/vuuihc/openkin/internal/store"
	"github.com/vuuihc/openkin/internal/workspace"
)

func TestCreateTaskBranch(t *testing.T) {
	requireGitBin(t)

	t.Run("remote checkout creates task branch and persists WorkspaceBranch without clobbering WorkspaceRepo", func(t *testing.T) {
		work := prCheckout(t, "https://github.com/octocat/Spoon-Knife.git")
		s, h, master, deviceID := hubWith(t, nil, func(r *node.Responder) {
			r.CreateBranch = func(ctx context.Context, git *workspace.Manager, dir, branch string) error {
				return git.CreateBranch(ctx, dir, branch)
			}
		}, filepath.Dir(work))
		tk := remoteTask(t, s, deviceID, work, anchoredAt(t, s, deviceID, work))
		repo := "github.com/octocat/spoon-knife"
		_ = s.Store.UpdateTask(t.Context(), tk.ID, store.TaskPatch{WorkspaceRepo: &repo})

		got := doJSON[createTaskBranchResponse](t, h, http.MethodPost, "/api/tasks/"+tk.ID+"/branch", master, nil, http.StatusOK)
		wantBranch := workspace.TaskBranch(tk.ID)
		if got.Current != wantBranch {
			t.Fatalf("branch = %+v, want %q", got, wantBranch)
		}
		stored, _ := s.Store.GetTask(t.Context(), tk.ID)
		if stored.WorkspaceBranch != wantBranch || stored.WorkspaceRepo != repo {
			t.Fatalf("stored = %+v", stored)
		}
	})

	t.Run("local task returns 409, machine error returns error and preserves branch, member gets 403", func(t *testing.T) {
		var calls int
		work := prCheckout(t, "https://github.com/octocat/Spoon-Knife.git")
		s, h, master, deviceID := hubWith(t, accountsOn, func(r *node.Responder) {
			r.CreateBranch = func(_ context.Context, _ *workspace.Manager, _, branch string) error {
				calls++
				return errors.New("branch " + branch + " already exists")
			}
		}, filepath.Dir(work))

		local := seedTask(t, s.Store, "t-branch-local")
		localRec := doHTTP(t, h, http.MethodPost, "/api/tasks/"+local.ID+"/branch", master, nil)
		mustStatus(t, localRec, http.StatusConflict)
		if !strings.Contains(localRec.Body.String(), "only writes in the checkouts") || mustJSON[map[string]string](t, localRec)["code"] != "session_runs_here" {
			t.Fatalf("local branch = %s", localRec.Body.String())
		}
		if calls != 0 {
			t.Fatalf("local task should not hit machine, got %d", calls)
		}

		tk := remoteTask(t, s, deviceID, work, anchoredAt(t, s, deviceID, work))
		br := "main"
		ownerID := "u-branch-member"
		_ = s.Store.UpdateTask(t.Context(), tk.ID, store.TaskPatch{WorkspaceBranch: &br})
		// Seed a member-owned remote task so taskInScope admits the member before holderOnly refuses 403.
		memberTk := seedTask(t, s.Store, "t-branch-member", func(row *store.Task) {
			row.OwnerUserID = ownerID
			row.Cwd = work
			row.ExecutingDeviceID = deviceID
			row.WorkspaceAnchorID = anchoredAt(t, s, deviceID, work)
		})

		owner := &authClient{t: t, h: h, master: master}
		code, err := s.Accounts.IssueBootstrapCode(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		claimOwner(t, owner, code)
		member := joinMember(t, s, h, ownerID, "branch-member@example.com")
		mustStatus(t, member.post("/api/tasks/"+memberTk.ID+"/branch", nil), http.StatusForbidden)
		if calls != 0 {
			t.Fatalf("member should not hit machine, got %d", calls)
		}

		errRec := doHTTP(t, h, http.MethodPost, "/api/tasks/"+tk.ID+"/branch", master, nil)
		mustStatus(t, errRec, http.StatusBadRequest)
		if !strings.Contains(errRec.Body.String(), "already exists") {
			t.Fatalf("errRec = %s", errRec.Body.String())
		}
		stored, _ := s.Store.GetTask(t.Context(), tk.ID)
		if stored.WorkspaceBranch != "main" {
			t.Fatalf("branch changed on failure: %q", stored.WorkspaceBranch)
		}
	})
}
