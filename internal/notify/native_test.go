package notify

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/apns"
	"github.com/vuuihc/openkin/internal/store"
)

func TestDeliverFanoutExpiryDeepLinksAndErrors(t *testing.T) {
	ctx := context.Background()
	pub := &fakePublisher{}
	devs := &fakeDevices{devices: []store.PushDevice{
		{ID: "d-ok", Token: "tok-ok", Environment: "production"},
		{ID: "d-exp", Token: "tok-exp", Environment: "sandbox"},
	}}
	apnsStub := &fakeAPNs{reply: func(tok string) apns.Result {
		if tok == "tok-exp" {
			return apns.Result{OK: false, Status: 410, Reason: "Unregistered", Expired: true}
		}
		return apns.Result{OK: true, Status: 200}
	}}
	s := &Sender{
		Store:   fakeSettings{KeyBaseURL: "https://hub.example/", "notify.enabled": "false"},
		Devices: devs,
		APNs:    apnsStub,
		Events:  pub,
		Now:     func() time.Time { return time.Unix(1000, 0) },
	}

	res := s.Deliver(ctx, Payload{Title: "Hi", Body: "Done", Kind: "task", ID: "t1", URL: s.pendingLink(ctx, "t1", "a1")})
	if len(res) != 2 || len(pub.Events()) != 1 || len(devs.deleted) != 1 || devs.deleted[0] != "tok-exp" || devs.results["d-exp"] != "Unregistered" {
		t.Fatalf("res=%+v deleted=%v results=%v", res, devs.deleted, devs.results)
	}
	if link := s.DeepLink(ctx, "/tasks/t1"); link != "https://hub.example/tasks/t1" {
		t.Fatalf("deepLink=%q", link)
	}
	s.BaseURLOverride = "https://override.example"
	if link := s.pendingLink(ctx, "", ""); link != "https://override.example/sessions" {
		t.Fatalf("override pendingLink=%q", link)
	}

	// Desktop without APNs still publishes; Publish skips APNs; nil store / list failure behave safely.
	apnsStub2 := &fakeAPNs{}
	pub2 := &fakePublisher{}
	desktopOnly := &Sender{Events: pub2, Devices: devs, APNs: apnsStub2}
	if !desktopOnly.Publish(Payload{Title: "Only", Kind: "task", ID: "t2"}) || len(pub2.Events()) != 1 || len(apnsStub2.Sent()) != 0 {
		t.Fatalf("publish desktopOnly failed")
	}
	if out := desktopOnly.DeliverAPNs(ctx, Payload{Title: "NoStore"}); out != nil {
		t.Fatalf("expected nil without Store, got %+v", out)
	}
	devs.listErr = errors.New("db down")
	if out := s.DeliverAPNs(ctx, Payload{Title: "ListErr"}); out != nil {
		t.Fatalf("expected nil on list error, got %+v", out)
	}
}

func TestDeliverAPNsScopingSessionLiveAndDynamicAPNsFor(t *testing.T) {
	ctx := context.Background()
	devs := &fakeDevices{devices: []store.PushDevice{
		{ID: "d-alice", Token: "tok-a", OwnerUserID: "alice", OwnerSessionID: "ses-live"},
		{ID: "d-stale", Token: "tok-s", OwnerUserID: "alice", OwnerSessionID: "ses-dead"},
		{ID: "d-bob", Token: "tok-b", OwnerUserID: "bob"},
		{ID: "d-anon", Token: "tok-n", OwnerUserID: ""},
	}}
	apnsStub := &fakeAPNs{}
	s := &Sender{
		Store:        fakeSettings{},
		Devices:      devs,
		APNsFor:      func(context.Context) (APNsSender, error) { return apnsStub, nil },
		SessionLive:  func(_ context.Context, sid string) bool { return sid == "ses-live" },
		OwnerOf:      func(taskID string) string { return map[string]string{"t-alice": "alice"}[taskID] },
		OwnerAccount: func(context.Context) (string, error) { return "bob", nil },
	}

	// Explicit task owner -> alice (live + ownerless, skipping ended session & bob).
	s.NotifyTaskTerminal(ctx, "t-alice", "Task", "succeeded")
	waitFor(t, func() bool { return len(apnsStub.Sent()) == 2 })
	gotToks := map[string]bool{}
	for _, n := range apnsStub.Sent() {
		gotToks[n.Token] = true
	}
	if !gotToks["tok-a"] || !gotToks["tok-n"] || gotToks["tok-s"] || gotToks["tok-b"] {
		t.Fatalf("alice scoping toks=%v", gotToks)
	}

	// Empty OwnerUserID falls back to OwnerAccount ("bob"), Broadcast reaches all live devices, OwnerAccount error only sees ownerless.
	apnsStub.sent = nil
	res := s.DeliverAPNs(ctx, Payload{Title: "Operator"})
	if len(res) != 2 { // tok-b + tok-n
		t.Fatalf("operator fallback res=%+v", res)
	}
	resAll := s.DeliverAPNs(ctx, Payload{Title: "All", Broadcast: true})
	if len(resAll) != 3 { // tok-a, tok-b, tok-n (ses-dead filtered)
		t.Fatalf("broadcast res=%+v", resAll)
	}
	s.OwnerAccount = func(context.Context) (string, error) { return "", errors.New("lookup fail") }
	resOwnerless := s.DeliverAPNs(ctx, Payload{Title: "ErrFallback"})
	if len(resOwnerless) != 1 || resOwnerless[0].Device != "d-anon" {
		t.Fatalf("ownerless fallback res=%+v", resOwnerless)
	}
}
