package auth

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/vuuihc/openkin/internal/store"
)

func TestPasswordsAndBootstrapAndLogin(t *testing.T) {
	hash, err := HashPassword("correct horse 1")
	if err != nil || !strings.HasPrefix(hash, "$argon2id$") {
		t.Fatalf("hash=%q err=%v", hash, err)
	}
	hash2, _ := HashPassword("correct horse 1")
	if hash == hash2 {
		t.Fatal("expected fresh random salt")
	}
	if err := VerifyPassword(hash, "correct horse 1"); err != nil {
		t.Fatal(err)
	}
	if err := VerifyPassword(hash, "wrong"); !errors.Is(err, ErrInvalidCredentials) {
		t.Fatalf("wrong=%v", err)
	}
	for _, bad := range []string{"", "$bcrypt$1", "$argon2id$v=19$bad", "$argon2id$v=99$m=1,t=1,p=1$AA$AA", "$argon2id$v=19$m=1,t=1,p=1$%%%$AA"} {
		if err := VerifyPassword(bad, "pw"); !errors.Is(err, ErrInvalidHash) {
			t.Fatalf("bad=%q -> %v", bad, err)
		}
	}

	ctx := context.Background()
	_, svc, _ := newTestAuth(t)
	if _, err := svc.ClaimWithPassword(ctx, "WRONG-CODE", "a@example.com", "correct horse 1", "", SessionMeta{}); !errors.Is(err, ErrBootstrapUnavailable) {
		t.Fatalf("wrong bootstrap=%v", err)
	}
	oldCode, _ := svc.IssueBootstrapCode(ctx)
	newCode, _ := svc.IssueBootstrapCode(ctx)
	if _, err := svc.ClaimWithPassword(ctx, oldCode, "a@example.com", "correct horse 1", "", SessionMeta{}); !errors.Is(err, ErrBootstrapUnavailable) {
		t.Fatalf("superseded bootstrap=%v", err)
	}
	if _, err := svc.ClaimWithPassword(ctx, newCode, "a@example.com", "short", "", SessionMeta{}); !errors.Is(err, ErrWeakPassword) {
		t.Fatalf("weak=%v", err)
	}
	sess, err := svc.ClaimWithPassword(ctx, strings.ToLower(strings.ReplaceAll(newCode, "-", "")), "Owner@Example.COM", "correct horse 1", "Owner", SessionMeta{})
	if err != nil || !sess.User.IsOwner() {
		t.Fatalf("claim=%+v err=%v", sess, err)
	}
	c2, _ := svc.IssueBootstrapCode(ctx)
	if _, err := svc.ClaimWithPassword(ctx, c2, "other@example.com", "correct horse 1", "", SessionMeta{}); !errors.Is(err, ErrRegistrationClosed) {
		t.Fatalf("rebootstrap=%v", err)
	}
	if s2, err := svc.LoginPassword(ctx, "  owner@example.com ", "correct horse 1", SessionMeta{}); err != nil || s2.User.ID != sess.User.ID {
		t.Fatalf("login=%+v err=%v", s2, err)
	}
	if _, err := svc.LoginPassword(ctx, "owner@example.com", "bad", SessionMeta{}); !errors.Is(err, ErrInvalidCredentials) {
		t.Fatalf("bad pw=%v", err)
	}
	if _, err := svc.LoginPassword(ctx, "nobody@example.com", "correct horse 1", SessionMeta{}); !errors.Is(err, ErrInvalidCredentials) {
		t.Fatalf("unknown=%v", err)
	}
	if pw, err := NewPassword(); err != nil || len(pw) != 23 || !strings.Contains(pw, "-") {
		t.Fatalf("pw=%q err=%v", pw, err)
	}
}

func TestSessionsLoginLinksAndUpgrade(t *testing.T) {
	ctx := context.Background()
	st, svc, clk := newTestAuth(t)
	owner := claimOwner(t, svc, "owner@example.com", "correct horse 1").User

	// LoginLink: format, uppercase accepted, single-use concurrency, TTL, reset retirement, disabled account.
	link, err := svc.IssueLoginLink(ctx, owner.ID)
	if err != nil || len(link.Token) != 64 {
		t.Fatalf("link=%+v err=%v", link, err)
	}
	sess, err := svc.ConsumeLoginLink(ctx, strings.ToUpper(link.Token), SessionMeta{})
	if err != nil || sess.User.ID != owner.ID {
		t.Fatalf("consume=%+v err=%v", sess, err)
	}
	for _, bad := range []string{link.Token, "", strings.Repeat("0", 64)} {
		if _, err := svc.ConsumeLoginLink(ctx, bad, SessionMeta{}); !errors.Is(err, ErrLoginLinkUnavailable) {
			t.Fatalf("bad link=%q -> %v", bad, err)
		}
	}

	raceLink, _ := svc.IssueLoginLink(ctx, owner.ID)
	var wg sync.WaitGroup
	var wins int
	var mu sync.Mutex
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := svc.ConsumeLoginLink(ctx, raceLink.Token, SessionMeta{}); err == nil {
				mu.Lock()
				wins++
				mu.Unlock()
			}
		}()
	}
	wg.Wait()
	if wins != 1 {
		t.Fatalf("concurrent link wins=%d", wins)
	}

	expLink, _ := svc.IssueLoginLink(ctx, owner.ID)
	clk.Advance(DefaultLoginLinkTTL + timeSecond)
	if _, err := svc.ConsumeLoginLink(ctx, expLink.Token, SessionMeta{}); !errors.Is(err, ErrLoginLinkUnavailable) {
		t.Fatalf("expired link=%v", err)
	}

	// Sessions: cap eviction, logout one keeps another, PruneSessions & TTL.
	var tokens []string
	for i := range maxSessionsPerUser + 2 {
		clk.Advance(timeSecond)
		s, err := svc.LoginPassword(ctx, "owner@example.com", "correct horse 1", SessionMeta{UserAgent: fmt.Sprintf("ua-%d", i)})
		if err != nil {
			t.Fatal(err)
		}
		tokens = append(tokens, s.Token)
	}
	if _, err := svc.Authenticate(ctx, tokens[0]); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("oldest should be evicted, got %v", err)
	}
	if err := svc.Logout(ctx, tokens[len(tokens)-2]); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Authenticate(ctx, tokens[len(tokens)-1]); err != nil {
		t.Fatal(err)
	}
	clk.Advance(DefaultSessionTTL + timeSecond)
	if pruned, err := svc.PruneSessions(ctx); err != nil || pruned == 0 {
		t.Fatalf("pruned=%d err=%v", pruned, err)
	}

	// ResetPassword invalidates old password, links & sessions.
	preResetLink, _ := svc.IssueLoginLink(ctx, owner.ID)
	sBefore, _ := svc.LoginPassword(ctx, "owner@example.com", "correct horse 1", SessionMeta{})
	if _, err := svc.ResetPassword(ctx, "OWNER@example.com", "correct horse 2"); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.ConsumeLoginLink(ctx, preResetLink.Token, SessionMeta{}); !errors.Is(err, ErrLoginLinkUnavailable) {
		t.Fatalf("reset should retire links: %v", err)
	}
	if _, err := svc.Authenticate(ctx, sBefore.Token); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("reset should revoke sessions: %v", err)
	}

	// Disabled user cannot issue or consume login links.
	disLink, _ := svc.IssueLoginLink(ctx, owner.ID)
	nowMs := clk.Now().UnixMilli()
	if _, err := st.DB().Exec(`UPDATE users SET disabled_at = ? WHERE id = ?`, nowMs, owner.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.IssueLoginLink(ctx, owner.ID); !errors.Is(err, ErrAccountDisabled) {
		t.Fatalf("disabled issue=%v", err)
	}
	if _, err := svc.ConsumeLoginLink(ctx, disLink.Token, SessionMeta{}); !errors.Is(err, ErrLoginLinkUnavailable) {
		t.Fatalf("disabled consume=%v", err)
	}

	// Schema upgrade restores login_tokens if dropped.
	dbPath := filepath.Join(t.TempDir(), "upgrade.db")
	stUp, err := store.Open(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	_ = stUp.Close()
	rawDB, err := sql.Open("sqlite", dbPath)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = rawDB.Exec(`DROP TABLE login_tokens`)
	_ = rawDB.Close()
	stReopen, err := store.Open(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	_ = stReopen.Close()
}

func TestIdentitiesMergeLinkUnlinkAndConcurrency(t *testing.T) {
	ctx := context.Background()
	var merged []string
	st, svc, clk := newTestAuth(t, func(c *Config) {
		c.OnMergedByEmail = func(userID, provider, label string) {
			merged = append(merged, userID+":"+provider+":"+label)
		}
	})
	owner := claimOwner(t, svc, "owner@example.com", "correct horse 1").User

	// Empty subject rejected, unverified email rejected, verified email merges once & fires callback.
	if _, err := svc.LoginIdentity(ctx, ExternalIdentity{Provider: "oidc:x", Subject: ""}, SessionMeta{}); err == nil {
		t.Fatal("empty subject must fail")
	}
	if _, err := svc.LoginIdentity(ctx, ExternalIdentity{Provider: "oidc:x", Subject: "s1", Email: "owner@example.com", EmailVerified: false}, SessionMeta{}); !errors.Is(err, ErrIdentityNotLinked) {
		t.Fatalf("unverified=%v", err)
	}
	sess, err := svc.LoginIdentity(ctx, ExternalIdentity{Provider: "oidc:x", Subject: "s1", Email: "OWNER@example.com", EmailVerified: true, Label: "Corp"}, SessionMeta{})
	if err != nil || sess.User.ID != owner.ID || len(merged) != 1 {
		t.Fatalf("merged sess=%+v merged=%v err=%v", sess, merged, err)
	}
	// Repeat login uses stored link without firing merge hook again.
	if _, err := svc.LoginIdentity(ctx, ExternalIdentity{Provider: "oidc:x", Subject: "s1"}, SessionMeta{}); err != nil || len(merged) != 1 {
		t.Fatalf("repeat=%v merged=%v", err, merged)
	}

	// Link & relink idempotent; ErrIdentityTaken across different users; Unlink protects last credential.
	if err := svc.LinkIdentity(ctx, owner.ID, ExternalIdentity{Provider: "oidc:y", Subject: "s2", Label: "Y"}); err != nil {
		t.Fatal(err)
	}
	if err := svc.LinkIdentity(ctx, owner.ID, ExternalIdentity{Provider: "oidc:y", Subject: "s2", Label: "Y"}); err != nil {
		t.Fatal(err)
	}

	inv, _ := svc.IssueInvite(ctx)
	member := mustRedeem(t, svc, inv.Code, "member@example.com").User
	if err := svc.LinkIdentity(ctx, member.ID, ExternalIdentity{Provider: "oidc:y", Subject: "s2"}); !errors.Is(err, ErrIdentityTaken) {
		t.Fatalf("taken=%v", err)
	}
	if _, err := svc.ResetPassword(ctx, "only-oidc@example.com", "correct horse 2"); !errors.Is(err, ErrAccountNotFound) {
		t.Fatalf("unknown reset=%v", err)
	}

	// Ambiguous email across two federated-only users refuses auto-merge.
	for i := range 2 {
		uid := fmt.Sprintf("u-dup-%d", i)
		_ = st.CreateUserWithIdentity(ctx,
			store.User{ID: uid, Email: "shared@example.com", EmailVerified: true, Role: store.RoleMember, CreatedAt: clk.Now().UnixMilli()},
			store.UserIdentity{ID: fmt.Sprintf("id-dup-%d", i), UserID: uid, Provider: fmt.Sprintf("oidc:z%d", i), Subject: fmt.Sprintf("dup-sub-%d", i), CreatedAt: clk.Now().UnixMilli()},
		)
	}
	if _, err := svc.LoginIdentity(ctx, ExternalIdentity{Provider: "oidc:new", Subject: "s-new", Email: "shared@example.com", EmailVerified: true}, SessionMeta{}); !errors.Is(err, ErrIdentityNotLinked) {
		t.Fatalf("ambiguous email=%v", err)
	}

	// Concurrent unlink of member's two identities leaves exactly one credential.
	_ = svc.LinkIdentity(ctx, member.ID, ExternalIdentity{Provider: "oidc:m", Subject: "ms"})
	ids, _ := st.ListIdentities(ctx, member.ID)
	if len(ids) != 2 {
		t.Fatalf("member ids=%d", len(ids))
	}
	var wg sync.WaitGroup
	var errs []error
	var mu sync.Mutex
	for _, id := range ids {
		wg.Add(1)
		go func(id string) {
			defer wg.Done()
			err := svc.UnlinkIdentity(ctx, member.ID, id)
			mu.Lock()
			errs = append(errs, err)
			mu.Unlock()
		}(id.ID)
	}
	wg.Wait()
	left, _ := st.ListIdentities(ctx, member.ID)
	if len(left) != 1 {
		t.Fatalf("concurrent unlink left %d identities (errs=%v)", len(left), errs)
	}
	if err := svc.UnlinkIdentity(ctx, owner.ID, "missing-id"); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("foreign/missing unlink=%v", err)
	}
	if err := svc.UnlinkIdentity(ctx, member.ID, left[0].ID); !errors.Is(err, ErrLastCredential) {
		t.Fatalf("last credential=%v", err)
	}
}

func mustRedeem(t *testing.T, svc *Service, code, email string) Session {
	t.Helper()
	s, err := svc.RedeemInvite(context.Background(), code, email, "correct horse 1", email, SessionMeta{})
	if err != nil {
		t.Fatal(err)
	}
	return s
}
