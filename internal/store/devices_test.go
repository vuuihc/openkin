package store

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/remote"
)

func TestPairingSessionsAndCredentialRevocation(t *testing.T) {
	ctx, s := context.Background(), openTestStore(t)
	now := NowMilli()

	// Expired session fails; usable session consumes once and rejects replay.
	_ = s.CreatePairingSession(ctx, PairingSession{SecretHash: remote.HashToken("expired"), CreatedAt: now, ExpiresAt: now + 100})
	if _, err := s.ConsumePairingSession(ctx, remote.HashToken("expired"), now+101); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expired consume = %v", err)
	}
	_ = s.CreatePairingSession(ctx, PairingSession{SecretHash: remote.HashToken("usable"), CreatedAt: now, ExpiresAt: now + 1000})
	if _, err := s.ConsumePairingSession(ctx, remote.HashToken("usable"), now+1); err != nil {
		t.Fatal(err)
	}
	if _, err := s.ConsumePairingSession(ctx, remote.HashToken("usable"), now+2); !errors.Is(err, ErrNotFound) {
		t.Fatalf("replay = %v", err)
	}

	// Concurrent consume allows exactly one winner.
	_ = s.CreatePairingSession(ctx, PairingSession{SecretHash: remote.HashToken("concurrent"), CreatedAt: now, ExpiresAt: now + time.Minute.Milliseconds()})
	var wg sync.WaitGroup
	results := make(chan error, 2)
	for range 2 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, err := s.ConsumePairingSession(ctx, remote.HashToken("concurrent"), now+1)
			results <- err
		}()
	}
	wg.Wait()
	close(results)
	var okCount, notFoundCount int
	for err := range results {
		switch {
		case err == nil:
			okCount++
		case errors.Is(err, ErrNotFound):
			notFoundCount++
		default:
			t.Fatalf("unexpected err = %v", err)
		}
	}
	if okCount != 1 || notFoundCount != 1 {
		t.Fatalf("concurrent ok=%d notFound=%d", okCount, notFoundCount)
	}

	// Invalidate by label.
	for _, secret := range []string{"old-1", "old-2"} {
		_ = s.CreatePairingSession(ctx, PairingSession{SecretHash: remote.HashToken(secret), Label: "relay", CreatedAt: now, ExpiresAt: now + time.Minute.Milliseconds()})
	}
	if err := s.InvalidatePairingSessions(ctx, "relay", now+1); err != nil {
		t.Fatal(err)
	}
	for _, secret := range []string{"old-1", "old-2"} {
		if _, err := s.ConsumePairingSession(ctx, remote.HashToken(secret), now+2); !errors.Is(err, ErrNotFound) {
			t.Fatalf("%s after invalidate = %v", secret, err)
		}
	}

	// Credential auth and revocation.
	tokHash := remote.HashToken("device-token")
	if err := s.InsertDeviceCredential(ctx, DeviceCredential{ID: "ios-device", TokenHash: tokHash, CreatedAt: now}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.AuthenticateDevice(ctx, tokHash, now+1); err != nil {
		t.Fatal(err)
	}
	if err := s.RevokeDeviceCredential(ctx, "ios-device", now+2); err != nil {
		t.Fatal(err)
	}
	if _, err := s.AuthenticateDevice(ctx, tokHash, now+3); !errors.Is(err, ErrNotFound) {
		t.Fatalf("revoked auth = %v", err)
	}
}
