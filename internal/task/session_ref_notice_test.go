package task

import (
	"context"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/adapter"
	"github.com/vuuihc/openkin/internal/store"
)

func TestSessionRefResumableProvenance(t *testing.T) {
	e, _ := testEngine(t, 4, &fakeAdapter{events: successEvents()})
	e.SetRemoteRunner("this-machine", nil)
	ref := "s1"
	for _, tc := range []struct {
		name string
		task store.Task
		want bool
	}{
		{"minted here, runs here", store.Task{SessionRef: &ref, SessionRefDeviceID: strPtr("this-machine")}, true},
		{"minted elsewhere, runs here", store.Task{SessionRef: &ref, SessionRefDeviceID: strPtr("other-machine")}, false},
		{"minted on target device", store.Task{SessionRef: &ref, SessionRefDeviceID: strPtr("other-machine"), ExecutingDeviceID: "other-machine"}, true},
		{"minted here, runs elsewhere", store.Task{SessionRef: &ref, SessionRefDeviceID: strPtr("this-machine"), ExecutingDeviceID: "other-machine"}, false},
		{"no provenance", store.Task{SessionRef: &ref}, true},
		{"no ref", store.Task{SessionRefDeviceID: strPtr("this-machine")}, false},
		{"blank ref", store.Task{SessionRef: strPtr("  "), SessionRefDeviceID: strPtr("this-machine")}, false},
		{"blank provenance local", store.Task{SessionRef: &ref, SessionRefDeviceID: strPtr("")}, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if got := e.sessionRefResumable(tc.task); got != tc.want {
				t.Fatalf("got=%v want %v", got, tc.want)
			}
		})
	}
}

func TestSessionRefCrossDeviceRebuildAndStamping(t *testing.T) {
	ctx := context.Background()
	t.Run("foreign ref rebuilds context pack and preserves provenance on local turn", func(t *testing.T) {
		ad := &fakeAdapter{events: successEvents()}
		e, st := testEngine(t, 4, ad)
		e.SetRemoteRunner("this-machine", nil)
		created := mustCreate(t, e, CreateRequest{Prompt: "first"})
		waitStatus(t, e, created.ID, StatusSucceeded, 2*time.Second)

		_ = st.UpdateTask(ctx, created.ID, store.TaskPatch{SessionRef: strPtr("other-session"), SessionRefDeviceID: strPtr("other-machine")})
		before, _ := e.Get(ctx, created.ID)
		if !e.sessionRefResumable(store.Task{SessionRef: before.SessionRef, SessionRefDeviceID: before.SessionRefDeviceID, ExecutingDeviceID: "other-machine"}) {
			t.Fatal("binding not preserved for origin machine")
		}
		if _, err := e.FollowUpWith(ctx, created.ID, FollowUpRequest{Prompt: "second"}); err != nil {
			t.Fatal(err)
		}
		done := waitStatus(t, e, created.ID, StatusSucceeded, 2*time.Second)
		spec := ad.startedSpecs()[1]
		if spec.SessionRef != "" || !strings.Contains(spec.Prompt, "Continue this Kin task.") || !strings.Contains(spec.Prompt, "second") {
			t.Fatalf("rebuilt spec=%+v", spec)
		}
		if done.SessionRef == nil || *done.SessionRef == "" || done.SessionRefDeviceID == nil || *done.SessionRefDeviceID != "this-machine" {
			t.Fatalf("done=%+v", done)
		}

		// Local turn on this machine's own ref still resumes without rebuild.
		if _, err := e.FollowUpWith(ctx, created.ID, FollowUpRequest{Prompt: "third"}); err != nil {
			t.Fatal(err)
		}
		waitStatus(t, e, created.ID, StatusSucceeded, 2*time.Second)
		spec3 := ad.startedSpecs()[2]
		if spec3.SessionRef != "s1" || !strings.HasPrefix(spec3.Prompt, "third") || strings.Contains(spec3.Prompt, "Continue this Kin task.") {
			t.Fatalf("resumed spec=%+v", spec3)
		}
	})

	t.Run("foreign ref with zero prior events still wraps pack", func(t *testing.T) {
		e, st := testEngine(t, 4, &fakeAdapter{events: successEvents()})
		e.SetRemoteRunner("this-machine", nil)
		row := store.Task{
			ID: "01TESTFOREIGNREF00000000000", Title: "attached", Agent: "claude-code", Cwd: "/tmp",
			Prompt: "first", Status: StatusSucceeded, CreatedAt: store.NowMilli(),
			SessionRef: strPtr("other-session"), SessionRefDeviceID: strPtr("other-machine"),
		}
		insertTask(t, st, row)
		got, err := e.applyFollowUp(ctx, row.ID, row, FollowUpRequest{Prompt: "second"}, false, 0, respectCancel)
		if err != nil || strings.HasPrefix(got.Prompt, "second") || !strings.Contains(got.Prompt, "Continue this Kin task.") || !strings.Contains(got.Prompt, "second") {
			t.Fatalf("got=%+v err=%v", got, err)
		}
	})

	t.Run("remote turn stamps session ref with remote device", func(t *testing.T) {
		local := &fakeAdapter{events: successEvents()}
		remote := &fakeAdapter{events: successEvents()}
		e, _ := testEngine(t, 4, local)
		e.SetRemoteRunner("this-machine", func(store.Task, string) (adapter.Adapter, error) { return remote, nil })
		created := mustCreate(t, e, CreateRequest{Prompt: "run over there", ExecutingDeviceID: "other-machine"})
		waitStatus(t, e, created.ID, StatusSucceeded, 5*time.Second)
		if remote.startCount() != 1 || local.startCount() != 0 {
			t.Fatalf("remote=%d local=%d", remote.startCount(), local.startCount())
		}
		stored, _ := e.Get(ctx, created.ID)
		if stored.SessionRef == nil || *stored.SessionRef != "s1" || stored.SessionRefDeviceID == nil || *stored.SessionRefDeviceID != "other-machine" {
			t.Fatalf("stored=%+v", stored)
		}
	})
}

type fakeSessionHooks struct {
	mu     sync.Mutex
	resets int
}

func (h *fakeSessionHooks) Reset(context.Context, string) error {
	h.mu.Lock()
	h.resets++
	h.mu.Unlock()
	return nil
}

func TestCrossDeviceSessionNotices(t *testing.T) {
	ctx := context.Background()
	seedForeign := func(t *testing.T, id, ref, dev string) (*Engine, *store.Store, store.Task) {
		t.Helper()
		e, st := testEngine(t, 4, &fakeAdapter{events: successEvents()})
		e.SetRemoteRunner("this-machine", nil)
		row := store.Task{
			ID: id, Title: "attached", Agent: "claude-code", Cwd: "/tmp", Prompt: "first",
			Status: StatusSucceeded, CreatedAt: store.NowMilli(), SessionRef: strPtr(ref), SessionRefDeviceID: strPtr(dev),
		}
		insertTask(t, st, row)
		return e, st, row
	}

	t.Run("paired label vs fallback device ID on follow-up", func(t *testing.T) {
		for _, withHello := range []bool{true, false} {
			e, st, row := seedForeign(t, "01NOTICEHELLO000000000000"+map[bool]string{true: "1", false: "2"}[withHello], "other-session", "other-machine")
			wantName := "other-machine"
			if withHello {
				_ = st.RecordDeviceHello(ctx, "other-machine", store.Device{Label: "studio", Platform: "darwin", Role: "node"}, nil, store.NowMilli())
				wantName = "studio"
			}
			if _, err := e.FollowUpWith(ctx, row.ID, FollowUpRequest{Prompt: "second"}); err != nil {
				t.Fatal(err)
			}
			waitStatus(t, e, row.ID, StatusSucceeded, 2*time.Second)
			notices := noticesIn(t, st, row.ID)
			if len(notices) != 1 || notices[0]["severity"] != "info" || notices[0]["session_ref_device_id"] != "other-machine" ||
				!strings.Contains(notices[0]["message"].(string), wantName) {
				t.Fatalf("notices=%+v", notices)
			}
		}
	})

	t.Run("attached foreign ref on create announces without transcript claim", func(t *testing.T) {
		ad := &fakeAdapter{events: successEvents()}
		e, st := testEngine(t, 4, ad)
		e.SetRemoteRunner("this-machine", nil)
		created := mustCreate(t, e, CreateRequest{Prompt: "carry on", SessionRef: "other-session", SessionRefDeviceID: "other-machine"})
		waitStatus(t, e, created.ID, StatusSucceeded, 2*time.Second)
		notices := noticesIn(t, st, created.ID)
		if ad.startedSpecs()[0].SessionRef != "" || len(notices) != 1 ||
			!strings.Contains(notices[0]["message"].(string), "other-machine") ||
			strings.Contains(notices[0]["message"].(string), "transcript") {
			t.Fatalf("spec=%+v notices=%+v", ad.startedSpecs()[0], notices)
		}
	})

	t.Run("blank ref and ordinary resume emit no notice", func(t *testing.T) {
		e, st, blank := seedForeign(t, "01NOTICEBLANK0000000000000", "   ", "other-machine")
		if _, err := e.FollowUpWith(ctx, blank.ID, FollowUpRequest{Prompt: "second"}); err != nil {
			t.Fatal(err)
		}
		waitStatus(t, e, blank.ID, StatusSucceeded, 2*time.Second)
		if len(noticesIn(t, st, blank.ID)) != 0 {
			t.Fatal("blank ref emitted notice")
		}

		created := mustCreate(t, e, CreateRequest{Prompt: "first"})
		waitStatus(t, e, created.ID, StatusSucceeded, 2*time.Second)
		_, _ = e.FollowUpWith(ctx, created.ID, FollowUpRequest{Prompt: "second"})
		waitStatus(t, e, created.ID, StatusSucceeded, 2*time.Second)
		if len(noticesIn(t, st, created.ID)) != 0 {
			t.Fatal("ordinary resume emitted notice")
		}
	})

	t.Run("managed transcript agent resets hooks without notice while non-managed notifies", func(t *testing.T) {
		hooks := &fakeSessionHooks{}
		e, st, ad := managedTranscriptEngine(t, hooks)
		e.SetRemoteRunner("this-machine", nil)
		created := mustCreate(t, e, CreateRequest{Agent: "kin", Prompt: "carry on", SessionRef: "other-session", SessionRefDeviceID: "other-machine"})
		waitStatus(t, e, created.ID, StatusSucceeded, 2*time.Second)
		_, _ = e.FollowUpWith(ctx, created.ID, FollowUpRequest{Prompt: "second"})
		waitStatus(t, e, created.ID, StatusSucceeded, 2*time.Second)
		if len(noticesIn(t, st, created.ID)) != 0 || ad.startCount() != 2 || hooks.resets == 0 {
			t.Fatalf("notices=%d starts=%d resets=%d", len(noticesIn(t, st, created.ID)), ad.startCount(), hooks.resets)
		}
		for _, sp := range ad.startedSpecs() {
			if sp.SessionRef == "other-session" {
				t.Fatal("leaked foreign session ref to adapter")
			}
		}

		e2, st2, _ := managedTranscriptEngine(t, nil)
		e2.SetRemoteRunner("this-machine", nil)
		c2 := mustCreate(t, e2, CreateRequest{Agent: "kin", Prompt: "carry on", SessionRef: "other-session", SessionRefDeviceID: "other-machine"})
		waitStatus(t, e2, c2.ID, StatusSucceeded, 2*time.Second)
		if len(noticesIn(t, st2, c2.ID)) != 1 {
			t.Fatal("non-managed agent missing notice")
		}

		managed, _, _ := managedTranscriptEngine(t, &fakeSessionHooks{})
		plain, _ := testEngine(t, 4, &fakeAdapter{events: successEvents()})
		for _, tc := range []struct {
			on    *Engine
			agent string
			want  bool
		}{
			{managed, "kin", false}, {plain, "claude-code", true}, {managed, "nobody", true}, {&Engine{}, "kin", true},
		} {
			if got := tc.on.resumeUsesNativeRef(tc.agent); got != tc.want {
				t.Fatalf("resumeUsesNativeRef(%q)=%v want %v", tc.agent, got, tc.want)
			}
		}
	})
}
