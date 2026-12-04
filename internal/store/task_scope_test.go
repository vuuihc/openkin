package store

import (
	"context"
	"slices"
	"testing"

	"github.com/vuuihc/openkin/internal/remote"
)

func listScopedIDs(t *testing.T, s *Store, scope TaskScope) []string {
	t.Helper()
	tasks, err := s.ListTasks(context.Background(), ListTasksOpts{Scope: scope, Limit: 50})
	if err != nil {
		t.Fatalf("list tasks: %v", err)
	}
	ids := make([]string, 0, len(tasks))
	for _, tk := range tasks {
		ids = append(ids, tk.ID)
	}
	return ids
}

func TestTaskScopeQueriesAndMatches(t *testing.T) {
	s := openTestStore(t)
	seedTask(t, s, "task-alice", func(tk *Task) { tk.OwnerUserID, tk.Status = "user-alice", "queued" })
	seedTask(t, s, "task-bob", func(tk *Task) { tk.OwnerUserID, tk.Status = "user-bob", "queued" })
	seedTask(t, s, "task-unowned", func(tk *Task) { tk.Status = "queued" })

	cases := []struct {
		name  string
		scope TaskScope
		want  []string
	}{
		{"unscoped sees all", Unscoped(), []string{"task-alice", "task-bob", "task-unowned"}},
		{"alice sees own", OwnedBy("user-alice"), []string{"task-alice"}},
		{"bob sees own", OwnedBy("user-bob"), []string{"task-bob"}},
		{"unknown sees none", OwnedBy("user-carol"), nil},
		{"zero scope sees none", TaskScope{}, nil},
		{"blank id sees none", OwnedBy("   "), nil},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := listScopedIDs(t, s, tc.scope); !sameIDs(got, tc.want) {
				t.Fatalf("ids = %v, want %v", got, tc.want)
			}
		})
	}

	// Scope.Matches agrees with ListTasks for every task and scope.
	scopes := []TaskScope{Unscoped(), OwnedBy("user-alice"), OwnedBy("user-bob"), OwnedBy("user-carol"), {}}
	for _, id := range []string{"task-alice", "task-bob", "task-unowned"} {
		task, err := s.GetTask(context.Background(), id)
		if err != nil {
			t.Fatal(err)
		}
		for _, sc := range scopes {
			inQuery := slices.Contains(listScopedIDs(t, s, sc), id)
			if sc.Matches(task) != inQuery {
				t.Fatalf("scope %+v on %s: Matches=%v query=%v", sc, id, sc.Matches(task), inQuery)
			}
		}
	}

	// Owner round-trip and SQL NULL for unowned.
	if task, err := s.GetTask(context.Background(), "task-alice"); err != nil || task.OwnerUserID != "user-alice" {
		t.Fatalf("owned task = %+v, err=%v", task, err)
	}
	var rawOwner *string
	if err := s.DB().QueryRowContext(context.Background(), `SELECT owner_user_id FROM tasks WHERE id = 'task-unowned'`).Scan(&rawOwner); err != nil || rawOwner != nil {
		t.Fatalf("unowned raw owner = %v, err=%v", rawOwner, err)
	}
}

func TestScopeForPrincipalAndZeroScope(t *testing.T) {
	for _, tc := range []struct {
		name      string
		principal remote.Principal
		all       bool
		owner     string
	}{
		{"master", remote.Principal{Kind: remote.PrincipalMaster}, true, ""},
		{"device", remote.Principal{Kind: remote.PrincipalDevice, DeviceID: "device-1"}, true, ""},
		{"owner user", remote.Principal{Kind: remote.PrincipalUser, UserID: "user-owner", Role: RoleOwner}, true, ""},
		{"member", remote.Principal{Kind: remote.PrincipalUser, UserID: "user-member", Role: RoleMember}, false, "user-member"},
		{"no role", remote.Principal{Kind: remote.PrincipalUser, UserID: "user-none"}, false, "user-none"},
		{"other role", remote.Principal{Kind: remote.PrincipalUser, UserID: "user-other", Role: "admin"}, false, "user-other"},
		{"member no id", remote.Principal{Kind: remote.PrincipalUser, Role: RoleMember}, false, ""},
		{"owner no id", remote.Principal{Kind: remote.PrincipalUser, Role: RoleOwner}, true, ""},
		{"unknown kind", remote.Principal{Kind: "service"}, false, ""},
		{"empty principal", remote.Principal{}, false, ""},
	} {
		scope := ScopeForPrincipal(tc.principal)
		if scope.All != tc.all || scope.OwnerUserID != tc.owner || ActsForHolder(tc.principal) != tc.all {
			t.Fatalf("%s: scope=%+v acts=%v, want all=%v owner=%q", tc.name, scope, ActsForHolder(tc.principal), tc.all, tc.owner)
		}
	}

	var zero TaskScope
	if zero.MatchesOwner("") || zero.MatchesOwner("user-1") || OwnedBy("   ").All || OwnedBy("").MatchesOwner("") || OwnedBy("user-1").MatchesOwner("") {
		t.Fatal("zero or blank scope matched unexpectedly")
	}
}
