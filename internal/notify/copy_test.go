package notify

import (
	"context"
	"strings"
	"testing"

	"github.com/vuuihc/openkin/internal/store"
)

func TestNotificationCopyAndRouting(t *testing.T) {
	ctx := context.Background()
	pub := &fakePublisher{}
	apnsStub := &fakeAPNs{}
	devs := &fakeDevices{devices: []store.PushDevice{{ID: "d1", Token: "tok-1", Environment: "sandbox"}}}
	s := &Sender{
		Store:        fakeSettings{KeyBaseURL: "https://kin.example"},
		Devices:      devs,
		APNs:         apnsStub,
		Events:       pub,
		OwnerOf:      func(taskID string) string { return "" },
		OwnerAccount: func(context.Context) (string, error) { return "", nil },
	}

	type call struct {
		fn func()
	}
	for _, fn := range []func(){
		func() { s.NotifyApproval(ctx, "ap-01ABCDEFGH", "task-01XYZ", "Deploy script") },
		func() { s.NotifyUserQuestion(ctx, "q-01ABCDEFGH", "task-01XYZ", "Deploy script") },
		func() { s.NotifyQuota(ctx, "task-01XYZ", "Deploy script", "waiting", 123) },
		func() { s.NotifyQuota(ctx, "task-01XYZ", "Deploy script", "open", 0) },
		func() { s.NotifyQuota(ctx, "task-01XYZ", "Deploy script", "resumed", 0) },
		func() { s.NotifyQuota(ctx, "task-01XYZ", "Deploy script", "continued", 0) },
		func() { s.NotifyQuota(ctx, "task-01XYZ", "Deploy script", "blocked", 0) },
		func() { s.NotifyWorkerOffline(ctx, "wrk-01ABCDEF", "task-01XYZ", "mac-mini") },
		func() { s.NotifyTaskTerminal(ctx, "task-01XYZ", "Deploy script", "succeeded") },
		func() { s.NotifyTaskTerminal(ctx, "task-01XYZ", "Deploy script", "failed") },
		func() { s.NotifyTaskTerminal(ctx, "task-01XYZ", "Deploy script", "canceled") },
		func() { s.NotifyTaskTerminal(ctx, "task-01ABCDEFGH", "", "succeeded") },
	} {
		before := len(apnsStub.Sent())
		fn()
		waitFor(t, func() bool { return len(pub.Events()) > before && len(apnsStub.Sent()) > before })
	}
	_ = call{}

	evs := pub.Events()
	notifs := apnsStub.Sent()

	// No raw/short IDs leaked in approval/question/quota/worker titled copy.
	for i := 0; i < 8; i++ {
		if strings.Contains(evs[i].Title, shortID("task-01XYZ")) || strings.Contains(evs[i].Body, "01ABCDEF") {
			t.Fatalf("event[%d] leaked id: %+v", i, evs[i])
		}
	}
	// Quota wait/resumed/blocked distinct non-severe copy & aliases map cleanly.
	if evs[2].Body != evs[3].Body || evs[4].Body != evs[5].Body || evs[2].Body == evs[4].Body || evs[4].Body == evs[6].Body {
		t.Fatalf("quota bodies=%q %q %q %q %q", evs[2].Body, evs[3].Body, evs[4].Body, evs[5].Body, evs[6].Body)
	}
	// Approval & question share task ThreadID without sharing CollapseID; URL points at ?focus=.
	if notifs[0].Notif.ThreadID != "task-01XYZ" || notifs[1].Notif.ThreadID != "task-01XYZ" ||
		notifs[0].Notif.CollapseID == notifs[1].Notif.CollapseID ||
		!strings.Contains(evs[0].URL, "https://kin.example/tasks/task-01XYZ?focus=ap-01ABCDEFGH") {
		t.Fatalf("apns[0]=%+v apns[1]=%+v url=%q", notifs[0].Notif, notifs[1].Notif, evs[0].URL)
	}
	// Quota shares CollapseID slot across states.
	if notifs[2].Notif.CollapseID != "quota:task-01XYZ" || notifs[2].Notif.CollapseID != notifs[4].Notif.CollapseID {
		t.Fatalf("quota collapse=%q %q", notifs[2].Notif.CollapseID, notifs[4].Notif.CollapseID)
	}
	// Terminal copy labels + untitled shortID fallback.
	if evs[8].Body != "Completed" || evs[9].Body != "Failed" || evs[10].Body != "Canceled" ||
		!strings.Contains(evs[11].Title, shortID("task-01ABCDEFGH")) {
		t.Fatalf("terminal events=%+v", evs[8:12])
	}
}
