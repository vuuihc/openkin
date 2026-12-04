package server

import (
	"context"
	"errors"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"

	authsvc "github.com/vuuihc/openkin/internal/auth"
	"github.com/vuuihc/openkin/internal/remote"
	"github.com/vuuihc/openkin/internal/store"
)

var passwordIn = regexp.MustCompile(`[A-Z0-9]{5}(?:-[A-Z0-9]{5}){3}`)

func TestHubResetPasswordAndAccounts(t *testing.T) {
	ctx := context.Background()

	t.Run("reset prints working password and keeps other sessions", func(t *testing.T) {
		st := claimedHub(t)
		accounts := authsvc.New(st, authsvc.Config{})
		ownerSess, _ := accounts.LoginPassword(ctx, "owner@example.com", "hunter2hunter2", authsvc.SessionMeta{})
		inv, _ := accounts.IssueInvite(ctx)
		memberSess, _ := accounts.RedeemInvite(ctx, inv.Code, "member@example.com", "hunter2hunter2", "Member", authsvc.SessionMeta{})

		out := captureStdout(t, func() {
			if err := RunHubResetPassword(" Owner@Example.com "); err != nil {
				t.Fatal(err)
			}
		})
		pw := passwordIn.FindString(out)
		if pw == "" || !strings.Contains(out, "New password for owner@example.com") {
			t.Fatalf("out=\n%s", out)
		}
		if _, err := accounts.LoginPassword(ctx, "owner@example.com", "hunter2hunter2", authsvc.SessionMeta{}); !errors.Is(err, authsvc.ErrInvalidCredentials) {
			t.Fatalf("old pw err=%v", err)
		}
		if _, err := accounts.LoginPassword(ctx, "owner@example.com", pw, authsvc.SessionMeta{}); err != nil {
			t.Fatal(err)
		}
		if _, err := accounts.Authenticate(ctx, ownerSess.Token); !errors.Is(err, store.ErrNotFound) {
			t.Fatalf("owner session survived: %v", err)
		}
		if _, err := accounts.Authenticate(ctx, memberSess.Token); err != nil {
			t.Fatalf("member session killed: %v", err)
		}
	})

	t.Run("typo empty email and federated-only refusal", func(t *testing.T) {
		st := claimedHub(t)
		var resetErr error
		out := captureStdout(t, func() { resetErr = RunHubResetPassword("typo@example.com") })
		if !errors.Is(resetErr, authsvc.ErrAccountNotFound) || !strings.Contains(out, "owner@example.com") || strings.Contains(out, "New password") {
			t.Fatalf("typo err=%v out=%s", resetErr, out)
		}

		now := time.Now().UnixMilli()
		_ = st.CreateUserWithIdentity(ctx, store.User{ID: "fed-user", Email: "fed@example.com", Role: store.RoleMember, CreatedAt: now},
			store.UserIdentity{ID: "fed-id", UserID: "fed-user", Provider: "oidc:https://idp.example.com/dex", Subject: "s1", Label: "GitHub", CreatedAt: now})
		out = captureStdout(t, func() { resetErr = RunHubResetPassword("fed@example.com") })
		if resetErr == nil || !strings.Contains(resetErr.Error(), "signs in with GitHub") || !strings.Contains(resetErr.Error(), "no password to reset") || strings.Contains(out, "New password") {
			t.Fatalf("fed err=%v out=%s", resetErr, out)
		}

		t.Setenv(remote.StateDirEnv, t.TempDir())
		if err := RunHubResetPassword("   "); err == nil || !strings.Contains(err.Error(), "usage") {
			t.Fatalf("empty email err=%v", err)
		}
	})

	t.Run("accounts list sanitizes output shows methods and handles empty hub", func(t *testing.T) {
		st := claimedHub(t)
		accounts := authsvc.New(st, authsvc.Config{})
		sess, _ := accounts.LoginPassword(ctx, "owner@example.com", "hunter2hunter2", authsvc.SessionMeta{})
		_ = accounts.LinkIdentity(ctx, sess.User.ID, authsvc.ExternalIdentity{
			Provider: "oidc:https://idp.example.com/dex", Subject: "subject-1", Email: "owner@example.com", EmailVerified: true, Label: "GitHub",
		})
		inv, _ := accounts.IssueInvite(ctx)
		_, _ = accounts.RedeemInvite(ctx, inv.Code, "member@example.com", "hunter2hunter2", "Mallory\x1b]52;c;cHduZWQ=\x07\x1b[2J\u202e\u200b", authsvc.SessionMeta{})

		out := captureStdout(t, func() {
			if err := RunHubAccounts(); err != nil {
				t.Fatal(err)
			}
		})
		for _, bad := range []string{"\x1b", "\x07", "\u202e", "\u200b"} {
			if strings.Contains(out, bad) {
				t.Fatalf("unsafe rune %q leaked: %q", bad, out)
			}
		}
		if !strings.Contains(out, "member@example.com") || !strings.Contains(out, "Mallory") || !strings.Contains(out, "sign-in: password, GitHub") {
			t.Fatalf("out=\n%s", out)
		}

		dir := t.TempDir()
		t.Setenv(remote.StateDirEnv, dir)
		stEmpty, _ := store.Open(filepath.Join(dir, "kin.db"))
		_ = stEmpty.Close()
		out = captureStdout(t, func() {
			if err := RunHubAccounts(); err != nil {
				t.Fatal(err)
			}
		})
		if !strings.Contains(out, "kin hub claim-code") {
			t.Fatalf("empty out=\n%s", out)
		}
	})

	for name, email := range map[string]string{
		"long ascii": strings.Repeat("a", 300) + "@example.com",
		"non-ascii":  strings.Repeat("邮", 300) + "@example.com",
	} {
		t.Run("box/"+name, func(t *testing.T) {
			out := captureStdout(t, func() { printNewPassword(email, "ABCDE-FGHJK-MNPQR-STVWX") })
			lines := strings.Split(strings.Trim(out, "\n"), "\n")
			if !strings.HasPrefix(lines[0], "  New password for ") || !strings.HasSuffix(lines[0], "…") || !strings.Contains(out, "ABCDE-FGHJK-MNPQR-STVWX") {
				t.Fatalf("out=\n%s", out)
			}
			box := lines[2:]
			w := len([]rune(box[0]))
			for _, line := range box {
				r := []rune(line)
				if len(r) != w || !strings.ContainsRune("┌│└", r[2]) || !strings.ContainsRune("┐│┘", r[len(r)-1]) {
					t.Fatalf("broken box:\n%s", out)
				}
				for _, ch := range line {
					if ch > 0x7f && !strings.ContainsRune("┌┐└┘│─", ch) {
						t.Fatalf("leaked non-ascii %q into box:\n%s", ch, out)
					}
				}
			}
		})
	}
}
