package store

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestExportAndRestoreDirectory(t *testing.T) {
	ctx, src := context.Background(), openTestStore(t)
	now := NowMilli()

	user := User{ID: "01USER", Email: "owner@example.com", Role: RoleOwner, CreatedAt: now}
	if err := src.CreateUserWithIdentity(ctx, user, UserIdentity{
		ID: "01IDENT", UserID: user.ID, Provider: ProviderPassword,
		Subject: "owner@example.com", SecretHash: "argon2-hash", CreatedAt: now,
	}); err != nil {
		t.Fatal(err)
	}
	if err := src.InsertProject(ctx, Project{
		ID: "proj-1", Name: "proj-1", Mode: ProjectModeShip, Status: "active",
		OnePagerRel: "ONEPAGER.md", CreatedAt: now, UpdatedAt: now,
	}, []string{"/tmp/proj"}); err != nil {
		t.Fatal(err)
	}
	seedTask(t, src, "task-1", func(tk *Task) {
		tk.Title, tk.Agent, tk.Cwd, tk.Status, tk.CreatedAt = "first", "kin", ".", "completed", now
		tk.OwnerUserID, tk.WorkspaceScope, tk.EventEpoch = user.ID, ".", 1
	})
	if err := src.ReplaceKinMessages(ctx, "task-1", []KinMessage{
		{Role: "user", Content: "one"}, {Role: "assistant", Content: "two"}, {Role: "user", Content: "three"},
	}); err != nil {
		t.Fatal(err)
	}
	if err := src.SetSettings(ctx, map[string]string{
		"ui.theme":              "dark",
		"provider.api_key":      "sk-secret",
		"daemon.token":          "master-secret",
		"providers":             `{"entries":[{"api_key":"sk-nested"}]}`,
		"push.apns.private_key": "-----BEGIN PRIVATE KEY-----\napns-secret\n-----END PRIVATE KEY-----",
	}); err != nil {
		t.Fatal(err)
	}
	if err := src.InsertDeviceCredential(ctx, DeviceCredential{ID: "ios-device", TokenHash: "hash", CreatedAt: now}); err != nil {
		t.Fatal(err)
	}
	if _, err := src.SavePushDevice(ctx, PushDevice{
		ID: "push-1", InstallID: "install-0001", Platform: "ios",
		Token: "aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899", Environment: "sandbox", UpdatedAt: now,
	}); err != nil {
		t.Fatal(err)
	}
	seedSession(t, src, "01SESSION", "session-hash", user.ID, now, now+1000)
	if err := src.IssueLoginToken(ctx, "login-hash", user.ID, now, now+1000); err != nil {
		t.Fatal(err)
	}
	if err := src.IssueLoginCode(ctx, "code-hash", "device-key", user.ID, now, now+1000); err != nil {
		t.Fatal(err)
	}
	if err := src.IssueBootstrapToken(ctx, "bootstrap-hash", now, now+1000); err != nil {
		t.Fatal(err)
	}
	if err := src.IssueInviteToken(ctx, "invite-hash", now, now+1000); err != nil {
		t.Fatal(err)
	}

	dir := t.TempDir()
	if err := src.ExportDirectory(ctx, dir); err != nil {
		t.Fatal(err)
	}
	settings, err := os.ReadFile(filepath.Join(dir, "settings.json"))
	if err != nil {
		t.Fatal(err)
	}
	for _, secret := range []string{"sk-secret", "master-secret", "sk-nested", "apns-secret"} {
		if strings.Contains(string(settings), secret) {
			t.Fatalf("secret %q leaked in settings export: %s", secret, settings)
		}
	}
	for _, excluded := range []string{
		"device_credentials.jsonl", "push_devices.jsonl", "auth_sessions.jsonl", "user_identities.jsonl",
		"login_tokens.jsonl", "login_codes.jsonl", "bootstrap_tokens.jsonl", "invite_tokens.jsonl",
	} {
		if _, err := os.Stat(filepath.Join(dir, excluded)); !os.IsNotExist(err) {
			t.Fatalf("%s was exported", excluded)
		}
	}
	if _, err := os.Stat(filepath.Join(dir, "users.jsonl")); err != nil {
		t.Fatalf("users.jsonl missing: %v", err)
	}

	// Restore into a populated destination replaces credential tables and restores non-secret state.
	dst, dstNow := openTestStore(t), NowMilli()
	_ = dst.IssueLoginToken(ctx, "dst-login", "01OTHER", dstNow, dstNow+1000)
	_ = dst.IssueLoginCode(ctx, "dst-code", "dst-dev", "01OTHER", dstNow, dstNow+1000)
	_ = dst.IssueBootstrapToken(ctx, "dst-boot", dstNow, dstNow+1000)
	_ = dst.IssueInviteToken(ctx, "dst-inv", dstNow, dstNow+1000)
	_ = dst.CreatePairingSession(ctx, PairingSession{SecretHash: "dst-pair", CreatedAt: dstNow, ExpiresAt: dstNow + 1000})
	_ = dst.InsertDeviceCredential(ctx, DeviceCredential{ID: "dst-node", TokenHash: "dst-hash", CreatedAt: dstNow})

	if err := dst.RestoreDirectory(ctx, dir); err != nil {
		t.Fatalf("restore: %v", err)
	}
	if gotUser, err := dst.GetUser(ctx, user.ID); err != nil || gotUser.Email != "owner@example.com" || gotUser.Role != RoleOwner {
		t.Fatalf("restored user = %+v, err=%v", gotUser, err)
	}
	if gotMsgs, err := dst.LoadKinMessages(ctx, "task-1"); err != nil || len(gotMsgs) != 3 || gotMsgs[0].Content != "one" || gotMsgs[2].Content != "three" {
		t.Fatalf("restored messages = %+v, err=%v", gotMsgs, err)
	}
	if _, _, err := dst.AuthenticateSession(ctx, "session-hash", now, 0); !errors.Is(err, ErrNotFound) {
		t.Fatalf("excluded session authenticated: %v", err)
	}
	for _, table := range []string{"user_identities", "login_tokens", "login_codes", "bootstrap_tokens", "invite_tokens", "device_credentials", "pairing_sessions"} {
		var n int
		if err := dst.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM `+table).Scan(&n); err != nil || n != 0 {
			t.Fatalf("%s has %d rows after restore (err=%v)", table, n, err)
		}
	}
	if theme, err := dst.GetSetting(ctx, "ui.theme"); err != nil || theme != "dark" {
		t.Fatalf("ui.theme = %q, %v", theme, err)
	}
	if v, err := dst.GetSetting(ctx, "provider.api_key"); err == nil && v == "sk-secret" {
		t.Fatal("secret setting traveled through restore")
	}

	// Refuse restore archive carrying excluded tables.
	badDir := t.TempDir()
	if err := os.WriteFile(filepath.Join(badDir, "auth_sessions.jsonl"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if err := dst.RestoreDirectory(ctx, badDir); err == nil {
		t.Fatal("accepted restore archive carrying auth_sessions")
	}
}
