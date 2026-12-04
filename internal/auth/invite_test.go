package auth

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/vuuihc/openkin/internal/store"
)

func TestInvitesLifecycleAndGuards(t *testing.T) {
	ctx := context.Background()
	_, unowned, _ := newTestAuth(t)
	unownedInv, err := unowned.IssueInvite(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := unowned.RedeemInvite(ctx, unownedInv.Code, "m@example.com", "correct horse 1", "M", SessionMeta{}); !errors.Is(err, ErrInviteUnavailable) {
		t.Fatalf("unowned redeem=%v", err)
	}
	if needs, _ := unowned.NeedsBootstrap(ctx); !needs {
		t.Fatal("unowned hub should still need bootstrap")
	}

	_, svc, clk := newTestAuth(t)
	_ = claimOwner(t, svc, "owner@example.com", "correct horse 1")

	inv1, err := svc.IssueInvite(ctx)
	if err != nil {
		t.Fatal(err)
	}
	inv2, err := svc.IssueInvite(ctx)
	if err != nil {
		t.Fatal(err)
	}
	// Redeem inv1 with dashes/lowercase normalized -> RoleMember, single use.
	sess, err := svc.RedeemInvite(ctx, strings.ToLower(strings.ReplaceAll(inv1.Code, "-", "")), "Member@Example.COM", "correct horse 2", "Member", SessionMeta{})
	if err != nil || sess.User.Role != store.RoleMember {
		t.Fatalf("redeem sess=%+v err=%v", sess, err)
	}
	if _, err := svc.RedeemInvite(ctx, inv1.Code, "m2@example.com", "correct horse 3", "M2", SessionMeta{}); !errors.Is(err, ErrInviteUnavailable) {
		t.Fatalf("replay=%v", err)
	}
	if _, err := svc.RedeemInvite(ctx, "WRONG-CODE", "m2@example.com", "correct horse 3", "M2", SessionMeta{}); !errors.Is(err, ErrInviteUnavailable) {
		t.Fatalf("unknown=%v", err)
	}

	// Second invite stays valid until DefaultInviteTTL, then expires.
	clk.Advance(DefaultInviteTTL - timeSecond)
	sess2, err := svc.RedeemInvite(ctx, inv2.Code, "m2@example.com", "correct horse 3", "M2", SessionMeta{})
	if err != nil || sess2.User.Role != store.RoleMember {
		t.Fatalf("second invite=%+v err=%v", sess2, err)
	}
	inv3, _ := svc.IssueInvite(ctx)
	clk.Advance(DefaultInviteTTL + timeSecond)
	if _, err := svc.RedeemInvite(ctx, inv3.Code, "m3@example.com", "correct horse 4", "M3", SessionMeta{}); !errors.Is(err, ErrInviteUnavailable) {
		t.Fatalf("expired=%v", err)
	}

	boot, _ := newBootstrapCode()
	inv, _ := newInviteCode()
	if len(NormalizeCode(inv)) <= len(NormalizeCode(boot)) {
		t.Fatalf("invite=%q should be longer than bootstrap=%q", inv, boot)
	}
}

const timeSecond = 1_000_000_000 // 1s without extra time import
