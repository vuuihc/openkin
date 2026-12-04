package store

import (
	"context"
	"fmt"
	"testing"
	"time"
)

const (
	sliding30d = int64(30 * 24 * time.Hour / time.Millisecond)
	dayMs      = int64(24 * time.Hour / time.Millisecond)
)

func TestAuthenticateSessionSlidingCeilingAndRenewal(t *testing.T) {
	ctx, s := context.Background(), openTestStore(t)
	seedOwner(t, s)
	now := NowMilli()

	// Unused for 100d fails; used 10d ago slides expiry; past absolute ceiling fails even if recently used.
	created := now - 100*dayMs
	seedSession(t, s, "stale", "hash-stale", "user-1", created, created+sliding30d)
	seedSession(t, s, "active", "hash-active", "user-1", created, created+sliding30d)
	seedSession(t, s, "ancient", "hash-ancient", "user-1", now-AuthSessionAbsoluteTTL, now-AuthSessionAbsoluteTTL+sliding30d)
	for id, seen := range map[string]int64{"active": now - 10*dayMs, "ancient": now - 60*1000} {
		if _, err := s.db.ExecContext(ctx, `UPDATE auth_sessions SET last_seen_at = ? WHERE id = ?`, seen, id); err != nil {
			t.Fatal(err)
		}
	}
	if _, _, err := s.AuthenticateSession(ctx, "hash-stale", now, sliding30d); err == nil {
		t.Fatal("stale session authenticated")
	}
	if sess, _, err := s.AuthenticateSession(ctx, "hash-active", now, sliding30d); err != nil || sess.ExpiresAt <= now {
		t.Fatalf("active session = %+v, err=%v", sess, err)
	}
	if _, _, err := s.AuthenticateSession(ctx, "hash-ancient", now, sliding30d); err == nil {
		t.Fatal("session past absolute ceiling authenticated")
	}

	// Renewal reporting inside vs past touch window.
	seedSession(t, s, "fresh", "hash-fresh", "user-1", now, now+sliding30d)
	s1, _, err := s.AuthenticateSession(ctx, "hash-fresh", now, sliding30d)
	if err != nil || !s1.Renewed {
		t.Fatalf("first use = %+v, err=%v", s1, err)
	}
	s2, _, err := s.AuthenticateSession(ctx, "hash-fresh", now+60*1000, sliding30d)
	if err != nil || s2.Renewed {
		t.Fatalf("inside window = %+v, err=%v", s2, err)
	}
	s3, _, err := s.AuthenticateSession(ctx, "hash-fresh", now+2*60*60*1000, sliding30d)
	if err != nil || !s3.Renewed || s3.ExpiresAt <= s2.ExpiresAt {
		t.Fatalf("past window = %+v, err=%v", s3, err)
	}
}

func TestPruneAndCapAuthSessions(t *testing.T) {
	ctx := context.Background()

	t.Run("prune removes sessions past absolute ceiling and their devices", func(t *testing.T) {
		s := openTestStore(t)
		seedOwner(t, s)
		now := NowMilli()
		seedSession(t, s, "ancient", "hash-ancient", "user-1", now-(AuthSessionAbsoluteTTL+dayMs), now+sliding30d)
		seedSession(t, s, "young", "hash-young", "user-1", now, now+sliding30d)
		saveSessionDevice(t, s, "phone-ancient", "install-ancient", "token-ancient", "ancient")

		if _, err := s.PruneAuthSessions(ctx, now); err != nil {
			t.Fatal(err)
		}
		var n int
		if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM auth_sessions WHERE id IN ('ancient','young')`).Scan(&n); err != nil || n != 1 {
			t.Fatalf("sessions left = %d, err=%v", n, err)
		}
		if devices, err := s.ListPushDevices(ctx); err != nil || len(devices) != 0 {
			t.Fatalf("evicted device survived: %+v, err=%v", devices, err)
		}
	})

	t.Run("cap evicts oldest and isolates other accounts", func(t *testing.T) {
		s := openTestStore(t)
		seedOwner(t, s)
		if err := s.CreateUserWithIdentity(ctx,
			User{ID: "user-2", Email: "member@example.com", Role: RoleMember, CreatedAt: 1},
			UserIdentity{ID: "identity-2", UserID: "user-2", Provider: ProviderPassword, Subject: "member@example.com", SecretHash: "hash", CreatedAt: 1},
		); err != nil {
			t.Fatal(err)
		}
		now := NowMilli()
		for i := 1; i <= 4; i++ {
			id := fmt.Sprintf("s%d", i)
			seedSession(t, s, id, "hash-"+id, "user-1", now-int64((5-i)*1000), now+sliding30d)
		}
		seedSession(t, s, "u2-a", "hash-u2-a", "user-2", now-5000, now+sliding30d)
		saveSessionDevice(t, s, "phone-s1", "install-1", "token-1", "s1")
		saveSessionDevice(t, s, "phone-s2", "install-2", "token-2", "s2")

		// Cap above count does nothing; cap at 3 evicts only s1 and its device, leaving user-2 untouched.
		if err := s.EnforceAuthSessionCap(ctx, "user-1", 20); err != nil {
			t.Fatal(err)
		}
		if err := s.EnforceAuthSessionCap(ctx, "user-1", 3); err != nil {
			t.Fatal(err)
		}
		rows, err := s.db.QueryContext(ctx, `SELECT id FROM auth_sessions WHERE user_id = 'user-1' ORDER BY id`)
		if err != nil {
			t.Fatal(err)
		}
		defer rows.Close()
		var got []string
		for rows.Next() {
			var id string
			if err := rows.Scan(&id); err != nil {
				t.Fatal(err)
			}
			got = append(got, id)
		}
		if fmt.Sprint(got) != "[s2 s3 s4]" {
			t.Fatalf("user-1 sessions = %v, want [s2 s3 s4]", got)
		}
		if devices, err := s.ListPushDevices(ctx); err != nil || len(devices) != 1 || devices[0].OwnerSessionID != "s2" {
			t.Fatalf("devices = %+v, err=%v", devices, err)
		}
		var u2 int
		if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM auth_sessions WHERE user_id = 'user-2'`).Scan(&u2); err != nil || u2 != 1 {
			t.Fatalf("user-2 sessions = %d, err=%v", u2, err)
		}
	})
}
