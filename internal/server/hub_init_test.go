package server

import (
	"context"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	authsvc "github.com/vuuihc/openkin/internal/auth"
	"github.com/vuuihc/openkin/internal/store"
)

var (
	printedLoginLink = regexp.MustCompile(`^https://kin\.example\.com/#login=([0-9a-f]{64})$`)
	inviteCodeIn     = regexp.MustCompile(`[A-Z0-9]{5}(?:-[A-Z0-9]{5}){3}`)
)

func loginTokenFromOutput(t *testing.T, out string) string {
	t.Helper()
	m := printedLoginLink.FindStringSubmatch(strings.TrimSpace(out))
	if m == nil {
		t.Fatalf("not a login URL:\n%s", out)
	}
	return m[1]
}

func TestHubInitLoginLinkAndInvite(t *testing.T) {
	ctx := context.Background()

	t.Run("claim link claims hub", func(t *testing.T) {
		_, dbPath := emptyHub(t)
		var initErr error
		out := captureStdout(t, func() { initErr = RunHubInit("", "", "kin.example.com", true) })
		if initErr != nil || !strings.HasPrefix(strings.TrimSpace(out), "https://kin.example.com/#claim=") {
			t.Fatalf("out=%q err=%v", out, initErr)
		}
		code := strings.TrimPrefix(strings.TrimSpace(out), "https://kin.example.com/#claim=")
		st, _ := store.Open(dbPath)
		defer st.Close()
		sess, err := authsvc.New(st, authsvc.Config{}).ClaimWithPassword(ctx, code, "owner@example.com", "hunter2hunter2", "Owner", authsvc.SessionMeta{})
		if err != nil || !sess.User.IsOwner() {
			t.Fatalf("claim sess=%+v err=%v", sess, err)
		}
	})

	t.Run("creates owner and prints working login link", func(t *testing.T) {
		_, dbPath := emptyHub(t)
		var initErr error
		out := captureStdout(t, func() { initErr = RunHubInit("Owner@Example.com", "Owner", "kin.example.com", true) })
		if initErr != nil {
			t.Fatal(initErr)
		}
		tok := loginTokenFromOutput(t, out)
		st, _ := store.Open(dbPath)
		defer st.Close()
		accounts := authsvc.New(st, authsvc.Config{})
		sess, err := accounts.ConsumeLoginLink(ctx, tok, authsvc.SessionMeta{})
		if err != nil || !sess.User.IsOwner() || sess.User.Email != "owner@example.com" {
			t.Fatalf("sess=%+v err=%v", sess, err)
		}
		if _, err := accounts.LoginPassword(ctx, "owner@example.com", "hunter2hunter2", authsvc.SessionMeta{}); err == nil {
			t.Fatal("guessed password succeeded")
		}
	})

	t.Run("login link on claimed, federated, and mixed accounts", func(t *testing.T) {
		st := claimedHub(t)
		var linkErr error
		out := captureStdout(t, func() { linkErr = RunHubLoginLink("Owner@Example.com", "kin.example.com", true) })
		if linkErr != nil {
			t.Fatal(linkErr)
		}
		if sess, err := authsvc.New(st, authsvc.Config{}).ConsumeLoginLink(ctx, loginTokenFromOutput(t, out), authsvc.SessionMeta{}); err != nil || sess.User.Email != "owner@example.com" {
			t.Fatalf("claimed link sess=%+v err=%v", sess, err)
		}

		// Passwordless federated owner, then password member sharing same email prefers password user.
		_, dbPath := emptyHub(t)
		st2, _ := store.Open(dbPath)
		acc2 := authsvc.New(st2, authsvc.Config{})
		code, _ := acc2.IssueBootstrapCode(ctx)
		_, _ = acc2.ClaimWithIdentity(ctx, code, authsvc.ExternalIdentity{
			Provider: authsvc.ProviderOIDCPrefix + "https://kin.example.com/dex", Subject: "owner-subject", Email: "shared@example.com", Label: "GitHub",
		}, authsvc.SessionMeta{})
		_ = st2.Close()

		out = captureStdout(t, func() { linkErr = RunHubLoginLink("shared@example.com", "kin.example.com", true) })
		if linkErr != nil {
			t.Fatal(linkErr)
		}
		st2, _ = store.Open(dbPath)
		if sess, err := authsvc.New(st2, authsvc.Config{}).ConsumeLoginLink(ctx, loginTokenFromOutput(t, out), authsvc.SessionMeta{}); err != nil || sess.User.Email != "shared@example.com" {
			t.Fatalf("fed sess=%+v err=%v", sess, err)
		}
		inv, _ := authsvc.New(st2, authsvc.Config{}).IssueInvite(ctx)
		member, _ := authsvc.New(st2, authsvc.Config{}).RedeemInvite(ctx, inv.Code, "shared@example.com", "hunter2hunter2", "", authsvc.SessionMeta{})
		_ = st2.Close()

		out = captureStdout(t, func() { linkErr = RunHubLoginLink("shared@example.com", "kin.example.com", true) })
		if linkErr != nil {
			t.Fatal(linkErr)
		}
		st2, _ = store.Open(dbPath)
		defer st2.Close()
		if sess, err := authsvc.New(st2, authsvc.Config{}).ConsumeLoginLink(ctx, loginTokenFromOutput(t, out), authsvc.SessionMeta{}); err != nil || sess.User.ID != member.User.ID {
			t.Fatalf("preferred password sess=%+v want %s err=%v", sess, member.User.ID, err)
		}
	})

	t.Run("domain and address flags", func(t *testing.T) {
		claimedHub(t)
		var err error
		if out := captureStdout(t, func() { err = RunHubInit("", "", "kin.example.com", true) }); err != nil || strings.TrimSpace(out) != "https://kin.example.com/" {
			t.Fatalf("front door out=%q err=%v", out, err)
		}
		if out := captureStdout(t, func() { err = RunHubInit("", "", "", false) }); err != nil || strings.Contains(out, "Sign in at") || !strings.Contains(out, "--email") {
			t.Fatalf("no domain out=%q err=%v", out, err)
		}
		t.Setenv("KIN_DOMAIN", "kin.example.com")
		out := captureStdout(t, func() { err = RunHubLoginLink("owner@example.com", "", true) })
		if err != nil {
			t.Fatal(err)
		}
		loginTokenFromOutput(t, out)

		emptyHub(t)
		for _, fn := range []func() error{
			func() error { return RunHubInit("", "", "", true) },
			func() error { return RunHubLoginLink("owner@example.com", "", true) },
			func() error { return RunHubClaimCode("", true) },
		} {
			if err := fn(); err == nil || !strings.Contains(err.Error(), "--domain") {
				t.Fatalf("expected --domain error, got %v", err)
			}
		}
	})

	t.Run("invite prints joining code and rejects empty hub", func(t *testing.T) {
		st := claimedHub(t)
		out := captureStdout(t, func() {
			if err := RunHubInvite("kin.example.com"); err != nil {
				t.Fatal(err)
			}
		})
		code := inviteCodeIn.FindString(out)
		if code == "" || !strings.Contains(out, "https://kin.example.com/?invite="+code) {
			t.Fatalf("invite out=\n%s", out)
		}
		if sess, err := authsvc.New(st, authsvc.Config{}).RedeemInvite(ctx, code, "joiner@example.com", "hunter2hunter2", "Joiner", authsvc.SessionMeta{}); err != nil || sess.User.Role != store.RoleMember {
			t.Fatalf("redeem=%+v err=%v", sess, err)
		}
		if inviteLink("kin.example.com", "A-B") != "https://kin.example.com/?invite=A-B" || inviteLink("  ", "A-B") != "" {
			t.Fatal("inviteLink mismatch")
		}

		emptyHub(t)
		var invErr error
		out = captureStdout(t, func() { invErr = RunHubInvite("") })
		if invErr == nil || !strings.Contains(invErr.Error(), "kin hub claim-code") || inviteCodeIn.MatchString(out) {
			t.Fatalf("unowned invite out=%q err=%v", out, invErr)
		}
	})
}

func TestHubBackupRestoreRoundTrip(t *testing.T) {
	dir, dbPath := emptyHub(t)
	if err := RunHubInit("owner@example.com", "Owner", "kin.example.com", false); err != nil {
		t.Fatal(err)
	}
	st, _ := store.Open(dbPath)
	ctx := t.Context()
	if users, err := st.ListUsers(ctx); err != nil || len(users) != 1 {
		t.Fatalf("users=%+v err=%v", users, err)
	}
	_ = st.InsertProject(ctx, store.Project{
		ID: "proj-1", Name: "proj-1", Mode: store.ProjectModeShip, Status: "active",
		OnePagerRel: "ONEPAGER.md", CreatedAt: store.NowMilli(), UpdatedAt: store.NowMilli(),
	}, []string{filepath.Join(dir, "projects", "proj-1")})
	_ = st.Close()

	archive := filepath.Join(dir, "backup.zip")
	out := captureStdout(t, func() {
		if err := RunHubBackup(archive); err != nil {
			t.Fatal(err)
		}
	})
	if strings.Contains(out, "argon2") || strings.Contains(out, "hash=") || regexp.MustCompile(`[0-9a-f]{64}`).MatchString(out) {
		t.Fatalf("secret leaked in backup output: %s", out)
	}
	if info, err := os.Stat(archive); err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("archive stat=%v err=%v", info, err)
	}

	st2, _ := store.Open(dbPath)
	_, _ = st2.DB().ExecContext(ctx, `DELETE FROM users`)
	_ = st2.Close()

	rOut := captureStdout(t, func() {
		if err := RunHubRestore(archive, true); err != nil {
			t.Fatal(err)
		}
	})
	if !strings.Contains(rOut, "login-link") {
		t.Fatalf("restore out=%s", rOut)
	}
	st3, _ := store.Open(dbPath)
	defer st3.Close()
	if users, _ := st3.ListUsers(ctx); len(users) != 1 || users[0].Email != "owner@example.com" {
		t.Fatalf("users after restore=%+v", users)
	}
	if projects, _ := st3.ListProjects(ctx, store.ListProjectsOpts{}); len(projects) != 1 || projects[0].ID != "proj-1" {
		t.Fatalf("projects after restore=%+v", projects)
	}

	emptyHub(t)
	if err := RunHubRestore("", false); err == nil {
		t.Fatal("accepted empty restore")
	}
	if err := RunHubRestore("/nonexistent.zip", false); err == nil {
		t.Fatal("accepted restore without --yes")
	}
}
