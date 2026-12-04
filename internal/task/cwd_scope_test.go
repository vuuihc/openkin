package task

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/oklog/ulid/v2"

	"github.com/vuuihc/openkin/internal/store"
)

type cwdScopeFixture struct {
	e                 *Engine
	st                *store.Store
	ownerID, memberID string
	project, home     string
}

func newCwdScopeFixture(t *testing.T, withProject bool) cwdScopeFixture {
	t.Helper()
	e, st := testEngine(t, 1, &fakeAdapter{})
	base := t.TempDir()
	f := cwdScopeFixture{e: e, st: st, project: filepath.Join(base, "project"), home: filepath.Join(base, "home")}
	for _, dir := range []string{f.project, f.home} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	addUser := func(email, role string) string {
		id := ulid.Make().String()
		if err := st.CreateUserWithIdentity(context.Background(),
			store.User{ID: id, Email: email, Role: role, CreatedAt: store.NowMilli(), EmailSource: store.ProviderPassword},
			store.UserIdentity{ID: ulid.Make().String(), UserID: id, Provider: store.ProviderPassword, Subject: email, Label: "password", CreatedAt: store.NowMilli()},
		); err != nil {
			t.Fatal(err)
		}
		return id
	}
	f.ownerID = addUser("owner@example.com", store.RoleOwner)
	f.memberID = addUser("member@example.com", store.RoleMember)
	if withProject {
		if err := st.InsertProject(context.Background(), store.Project{
			ID: ulid.Make().String(), Name: "the project", Mode: store.ProjectModeShip, Status: "active", OnePagerRel: "ONEPAGER.md",
		}, []string{f.project}); err != nil {
			t.Fatal(err)
		}
	}
	return f
}

func (f cwdScopeFixture) create(cwd, ownerUserID, device string) error {
	_, err := f.e.Create(context.Background(), CreateRequest{
		Agent: "claude-code", Cwd: cwd, Prompt: "hi", OwnerUserID: ownerUserID, ExecutingDeviceID: device,
	})
	return err
}

func TestCwdProjectScopeBounds(t *testing.T) {
	f := newCwdScopeFixture(t, true)
	f.e.SetRemoteRunner("desktop-self", nil)
	inside := filepath.Join(f.project, "checkout")
	sibling := f.project + "2"
	for _, d := range []string{inside, sibling} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	link := filepath.Join(f.project, "escape")
	if err := os.Symlink(f.home, link); err != nil {
		t.Fatal(err)
	}

	for _, tc := range []struct {
		name, cwd, owner, dev, wantErr string
	}{
		{"member outside project", f.home, f.memberID, "", "project"},
		{"member at project root", f.project, f.memberID, "", ""},
		{"member inside project", inside, f.memberID, "", ""},
		{"owner outside project", f.home, f.ownerID, "", ""},
		{"standalone daemon unowned", f.home, "", "", ""},
		{"unknown user fails closed", f.home, "01JZZZZZZZZZZZZZZZZZZZZZZZ", "", "non-empty"},
		{"owner remote dispatch allowed", f.home, f.ownerID, "node-somewhere-else", ""},
		{"member remote dispatch refused", f.project, f.memberID, "node-somewhere-else", "holds this machine"},
		{"member naming self still bound", f.home, f.memberID, "desktop-self", "project"},
		{"owner naming self allowed", f.home, f.ownerID, "desktop-self", ""},
		{"sibling prefix refused", sibling, f.memberID, "", "non-empty"},
		{"dotdot escape refused", filepath.Join(f.project, "..", filepath.Base(f.home)), f.memberID, "", "non-empty"},
		{"symlink escape refused", link, f.memberID, "", "non-empty"},
		{"symlink sub escape refused", filepath.Join(link, "sub"), f.memberID, "", "non-empty"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			err := f.create(tc.cwd, tc.owner, tc.dev)
			if tc.wantErr == "" {
				if err != nil {
					t.Fatalf("unexpected err: %v", err)
				}
				return
			}
			if err == nil || (tc.wantErr != "non-empty" && !strings.Contains(err.Error(), tc.wantErr)) {
				t.Fatalf("err=%v want %q", err, tc.wantErr)
			}
		})
	}

	noProj := newCwdScopeFixture(t, false)
	if err := noProj.create(t.TempDir(), noProj.memberID, ""); err == nil {
		t.Fatal("member allowed when no project registered")
	}
}
