// KIN-NOTIFY-001: native device registry and the removal of the old channels.
package store

import (
	"context"
	"errors"
	"testing"
	"time"
)

func pushDev(id, install, token string, muts ...func(*PushDevice)) PushDevice {
	d := PushDevice{
		ID: id, InstallID: install, Platform: "ios", Token: token,
		Environment: "sandbox", CreatedAt: 1000, UpdatedAt: 1000,
	}
	for _, mut := range muts {
		mut(&d)
	}
	return d
}

func TestPushDeviceCRUDUniquenessAndOwnerScope(t *testing.T) {
	ctx := context.Background()

	t.Run("round trip result tracking and deletes", func(t *testing.T) {
		s := openTestStore(t)
		if id, err := s.SavePushDevice(ctx, pushDev("d1", "i1", "tok1", func(d *PushDevice) { d.Name = "iPhone" })); err != nil || id != "d1" {
			t.Fatalf("save = (%q, %v)", id, err)
		}
		if _, err := s.SavePushDevice(ctx, pushDev("d2", "i2", "tok2")); err != nil {
			t.Fatal(err)
		}
		if got, err := s.GetPushDevice(ctx, "d1"); err != nil || got.Name != "iPhone" {
			t.Fatalf("get = %+v, err=%v", got, err)
		}
		if n, _ := s.CountPushDevices(ctx); n != 2 {
			t.Fatalf("count = %d", n)
		}

		if err := s.MarkPushDeviceResult(ctx, "d1", 5000, ""); err != nil {
			t.Fatal(err)
		}
		if err := s.MarkPushDeviceResult(ctx, "d1", 6000, "BadDeviceToken"); err != nil {
			t.Fatal(err)
		}
		if got, _ := s.GetPushDevice(ctx, "d1"); got.LastOKAt != 5000 || got.LastError != "BadDeviceToken" {
			t.Fatalf("after result = %+v", got)
		}

		if err := s.DeletePushDevice(ctx, "d1"); err != nil {
			t.Fatal(err)
		}
		if _, err := s.GetPushDevice(ctx, "d1"); !errors.Is(err, ErrNotFound) {
			t.Fatalf("get after delete = %v", err)
		}
		if err := s.DeletePushDeviceByInstall(ctx, "i2"); err != nil {
			t.Fatal(err)
		}
		if _, err := s.SavePushDevice(ctx, pushDev("d3", "i3", "tok3")); err != nil {
			t.Fatal(err)
		}
		if err := s.DeletePushDeviceByToken(ctx, "tok3"); err != nil {
			t.Fatal(err)
		}
		if n, _ := s.CountPushDevices(ctx); n != 0 {
			t.Fatalf("count after deletes = %d", n)
		}
	})

	t.Run("install uniqueness and token reassignment", func(t *testing.T) {
		s := openTestStore(t)
		if _, err := s.SavePushDevice(ctx, pushDev("d1", "install-1", "token-old")); err != nil {
			t.Fatal(err)
		}
		id, err := s.SavePushDevice(ctx, pushDev("d2", "install-1", "token-new", func(d *PushDevice) {
			d.Environment, d.Name, d.UpdatedAt = "production", "iPhone", 2000
		}))
		if err != nil || id != "d1" {
			t.Fatalf("re-register = (%q, %v)", id, err)
		}
		devices, _ := s.ListPushDevices(ctx)
		if len(devices) != 1 || devices[0].Token != "token-new" || devices[0].Environment != "production" || devices[0].ID != "d1" {
			t.Fatalf("after re-register = %+v", devices)
		}

		if _, err := s.SavePushDevice(ctx, pushDev("d2", "install-2", "token-2")); err != nil {
			t.Fatal(err)
		}
		if _, err := s.SavePushDevice(ctx, pushDev("d3", "install-2", "token-new")); err != nil {
			t.Fatal(err)
		}
		devices, _ = s.ListPushDevices(ctx)
		if len(devices) != 1 || devices[0].InstallID != "install-2" || devices[0].Token != "token-new" {
			t.Fatalf("after token move = %+v", devices)
		}
	})

	t.Run("owner scoping and validation", func(t *testing.T) {
		s := openTestStore(t)
		if _, err := s.SavePushDevice(ctx, pushDev("operator", "i-op", "t-op")); err != nil {
			t.Fatal(err)
		}
		if _, err := s.SavePushDevice(ctx, pushDev("member", "i-mem", "t-mem", func(d *PushDevice) {
			d.OwnerUserID, d.OwnerSessionID = "user-1", "session-1"
		})); err != nil {
			t.Fatal(err)
		}
		if op, err := s.ListPushDevicesForOwner(ctx, ""); err != nil || len(op) != 1 || op[0].ID != "operator" {
			t.Fatalf("empty owner = %+v, err=%v", op, err)
		}
		if mem, err := s.ListPushDevicesForOwner(ctx, "user-1"); err != nil || len(mem) != 2 {
			t.Fatalf("member owner = %+v, err=%v", mem, err)
		}
		if got, err := s.GetPushDevice(ctx, "member"); err != nil || got.OwnerSessionID != "session-1" || got.OwnerUserID != "user-1" {
			t.Fatalf("session binding = %+v, err=%v", got, err)
		}

		for i, bad := range []PushDevice{
			{InstallID: "i", Platform: "ios", Token: "t", Environment: "sandbox", UpdatedAt: 1},
			{ID: "d", Platform: "ios", Token: "t", Environment: "sandbox", UpdatedAt: 1},
			{ID: "d", InstallID: "i", Token: "t", Environment: "sandbox", UpdatedAt: 1},
			{ID: "d", InstallID: "i", Platform: "ios", Environment: "sandbox", UpdatedAt: 1},
			{ID: "d", InstallID: "i", Platform: "ios", Token: "t", UpdatedAt: 1},
			{ID: "d", InstallID: "i", Platform: "ios", Token: "t", Environment: "sandbox"},
		} {
			if _, err := s.SavePushDevice(ctx, bad); err == nil {
				t.Errorf("missing field case %d accepted", i)
			}
		}
	})
}

func TestPushDeviceSessionLifecycleAndAuthLive(t *testing.T) {
	ctx := context.Background()

	listIDs := func(t *testing.T, s *Store) map[string]bool {
		t.Helper()
		devices, err := s.ListPushDevices(ctx)
		if err != nil {
			t.Fatal(err)
		}
		out := make(map[string]bool, len(devices))
		for _, d := range devices {
			out[d.ID] = true
		}
		return out
	}

	t.Run("logout revoke others and prune", func(t *testing.T) {
		s := openTestStore(t)
		seedOwner(t, s)
		seedSession(t, s, "s1", "h1", "user-1", 1000, 2000)
		seedSession(t, s, "s2", "h2", "user-1", 1000, 9000)
		seedSession(t, s, "s3", "h3", "user-1", 1000, 9000)
		saveSessionDevice(t, s, "p1", "i1", "t1", "s1")
		saveSessionDevice(t, s, "p2", "i2", "t2", "s2")
		saveSessionDevice(t, s, "p3", "i3", "t3", "s3")
		if _, err := s.SavePushDevice(ctx, pushDev("shared", "i-shared", "t-shared")); err != nil {
			t.Fatal(err)
		}

		if err := s.DeleteAuthSession(ctx, "h2"); err != nil {
			t.Fatal(err)
		}
		if got := listIDs(t, s); got["p2"] || !got["p1"] || !got["p3"] || !got["shared"] {
			t.Fatalf("after logout = %v", got)
		}
		if _, err := s.PruneAuthSessions(ctx, 3000); err != nil {
			t.Fatal(err)
		}
		if got := listIDs(t, s); got["p1"] || !got["p3"] {
			t.Fatalf("after prune = %v", got)
		}
		saveSessionDevice(t, s, "p4", "i4", "t4", "s3")
		seedSession(t, s, "s-keep", "h-keep", "user-1", 1000, 9000)
		saveSessionDevice(t, s, "p-keep", "i-keep", "t-keep", "s-keep")
		if _, err := s.DeleteUserAuthSessions(ctx, "user-1", "h-keep"); err != nil {
			t.Fatal(err)
		}
		if got := listIDs(t, s); got["p4"] || !got["p-keep"] || !got["shared"] {
			t.Fatalf("after revoke others = %v", got)
		}
	})

	t.Run("password reset deletes only target user session devices", func(t *testing.T) {
		s := openTestStore(t)
		seedOwner(t, s)
		if err := s.CreateUserWithIdentity(ctx,
			User{ID: "user-2", Email: "other@example.com", Role: RoleMember, CreatedAt: 1},
			UserIdentity{ID: "identity-2", UserID: "user-2", Provider: ProviderPassword, Subject: "other@example.com", SecretHash: "hash", CreatedAt: 1},
		); err != nil {
			t.Fatal(err)
		}
		seedSession(t, s, "s1", "h1", "user-1", 1000, 9000)
		seedSession(t, s, "s2", "h2", "user-1", 1000, 9000)
		seedSession(t, s, "s-other", "h-other", "user-2", 1000, 9000)
		saveSessionDevice(t, s, "p1", "i1", "t1", "s1")
		saveSessionDevice(t, s, "p2", "i2", "t2", "s2")
		if _, err := s.SavePushDevice(ctx, pushDev("p-other", "i-other", "t-other", func(d *PushDevice) {
			d.OwnerUserID, d.OwnerSessionID = "user-2", "s-other"
		})); err != nil {
			t.Fatal(err)
		}
		if _, err := s.SavePushDevice(ctx, pushDev("operator", "i-op", "t-op")); err != nil {
			t.Fatal(err)
		}
		if _, err := s.SavePushDevice(ctx, pushDev("paired", "i-paired", "t-paired", func(d *PushDevice) {
			d.OwnerUserID, d.OwnerDeviceID = "user-1", "device-1"
		})); err != nil {
			t.Fatal(err)
		}

		if err := s.ReplacePasswordAndEndSessions(ctx, "identity-1", "user-1", "new-hash", time.Now().UnixMilli()); err != nil {
			t.Fatal(err)
		}
		got := listIDs(t, s)
		if got["p1"] || got["p2"] || !got["p-other"] || !got["operator"] || !got["paired"] {
			t.Fatalf("after password reset = %v", got)
		}
	})

	t.Run("AuthSessionLive", func(t *testing.T) {
		s := openTestStore(t)
		seedOwner(t, s)
		now := time.Now().UnixMilli()
		seedSession(t, s, "live", "hl", "user-1", now-1000, now+60_000)
		seedSession(t, s, "over", "ho", "user-1", now-2000, now-1000)
		disabledAt := now - 500
		if err := s.CreateUserWithIdentity(ctx,
			User{ID: "user-2", Email: "other@example.com", Role: RoleMember, CreatedAt: 1, DisabledAt: &disabledAt},
			UserIdentity{ID: "identity-2", UserID: "user-2", Provider: ProviderPassword, Subject: "other@example.com", SecretHash: "hash", CreatedAt: 1},
		); err != nil {
			t.Fatal(err)
		}
		seedSession(t, s, "disabled", "hd", "user-2", now-1000, now+60_000)

		if !s.AuthSessionLive(ctx, "live") || s.AuthSessionLive(ctx, "over") ||
			s.AuthSessionLive(ctx, "") || s.AuthSessionLive(ctx, "missing") || s.AuthSessionLive(ctx, "disabled") {
			t.Fatal("AuthSessionLive returned unexpected result")
		}
	})
}

func TestPushDeviceMigrationsAndReconcile(t *testing.T) {
	ctx := context.Background()

	t.Run("removes legacy push state keeping non-secret settings", func(t *testing.T) {
		s, path := openTempStore(t)
		if _, err := s.db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS push_subscriptions (
			id TEXT PRIMARY KEY, endpoint TEXT NOT NULL UNIQUE, p256dh TEXT NOT NULL, auth TEXT NOT NULL, created_at INTEGER NOT NULL)`); err != nil {
			t.Fatal(err)
		}
		for k, v := range map[string]string{
			"notify.bark_url": "https://api.day.app/example", "notify.ntfy_topic": "topic",
			"push.vapid_private": "key", "ui.base_url": "https://kin.example.com",
		} {
			if err := s.SetSetting(ctx, k, v); err != nil {
				t.Fatal(err)
			}
		}
		up := reopenAfterSQL(t, s, path, `PRAGMA user_version = 44`)
		for _, k := range []string{"notify.bark_url", "notify.ntfy_topic", "push.vapid_private"} {
			if _, err := up.GetSetting(ctx, k); !errors.Is(err, ErrNotFound) {
				t.Errorf("%s survived: %v", k, err)
			}
		}
		if got, err := up.GetSetting(ctx, "ui.base_url"); err != nil || got != "https://kin.example.com" {
			t.Errorf("ui.base_url = %q, %v", got, err)
		}
		if tableExists(t, up, "push_subscriptions") {
			t.Fatal("push_subscriptions survived")
		}
		if _, err := up.SavePushDevice(ctx, pushDev("d1", "i1", "t1")); err != nil {
			t.Fatal(err)
		}
	})

	t.Run("v46 session binding upgrade and missing column or table reconcile", func(t *testing.T) {
		s, path := openTempStore(t)
		if _, err := s.SavePushDevice(ctx, pushDev("old", "i-old", "t-old", func(d *PushDevice) { d.Name = "iPhone" })); err != nil {
			t.Fatal(err)
		}
		if _, err := s.SavePushDevice(ctx, pushDev("member", "i-mem", "t-mem", func(d *PushDevice) { d.OwnerUserID = "user-1" })); err != nil {
			t.Fatal(err)
		}
		up := reopenAfterSQL(t, s, path, `DROP INDEX IF EXISTS idx_push_devices_session; ALTER TABLE push_devices DROP COLUMN owner_session_id; PRAGMA user_version = 46;`)
		if got, err := up.GetPushDevice(ctx, "old"); err != nil || got.Token != "t-old" || got.OwnerSessionID != "" {
			t.Fatalf("upgraded old row = %+v, err=%v", got, err)
		}
		if _, err := up.GetPushDevice(ctx, "member"); !errors.Is(err, ErrNotFound) {
			t.Fatalf("unbound session row survived: %v", err)
		}
		if _, err := up.SavePushDevice(ctx, pushDev("new", "i-new", "t-new", func(d *PushDevice) {
			d.OwnerUserID, d.OwnerSessionID = "user-1", "s1"
		})); err != nil {
			t.Fatal(err)
		}

		// Reconcile missing column at current schema version.
		up2 := reopenAfterSQL(t, up, path, `DROP INDEX IF EXISTS idx_push_devices_session; ALTER TABLE push_devices DROP COLUMN owner_session_id;`)
		if got, err := up2.GetPushDevice(ctx, "old"); err != nil || got.OwnerSessionID != "" || got.Token != "t-old" {
			t.Fatalf("reconciled column row = %+v, err=%v", got, err)
		}

		// Recreate missing push_devices table from v46.
		up3 := reopenAfterSQL(t, up2, path, `DROP TABLE push_devices; PRAGMA user_version = 46;`)
		if _, err := up3.SavePushDevice(ctx, pushDev("d1", "i1", "t1")); err != nil {
			t.Fatal(err)
		}
	})
}
