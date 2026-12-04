package task

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/adapter"
	"github.com/vuuihc/openkin/internal/store"
)

func rateLimitThenOKAdapter() *fakeAdapter {
	return &fakeAdapter{startFn: func(_ context.Context, _ adapter.TaskSpec, idx int) (adapter.RunHandle, error) {
		ch := make(chan adapter.Event, 8)
		h := &fakeHandle{ch: ch, cancelCh: make(chan struct{})}
		go func() {
			defer close(ch)
			if idx == 0 {
				ch <- adapter.Event{
					Type: "error",
					Payload: mustJSON(map[string]any{
						"message": "You've hit your usage limit. Try again in 1 minutes.", "kind": "rate_limited",
						"provider": "claude", "reset_at": time.Now().Add(200 * time.Millisecond).Unix(),
					}),
				}
				ch <- adapter.Event{Type: "result", Payload: mustJSON(map[string]any{"is_error": true, "result": "rate limited", "kind": "rate_limited"})}
				return
			}
			ch <- adapter.Event{Type: "message", Payload: mustJSON(map[string]any{"role": "assistant", "content": []map[string]string{{"type": "text", "text": "ok after wait"}}, "partial": false})}
			ch <- adapter.Event{Type: "result", Payload: mustJSON(map[string]any{"is_error": false, "result": "ok"})}
		}()
		return h, nil
	}}
}

func setLimitPolicy(t *testing.T, e *Engine, policy string) {
	t.Helper()
	if err := e.store.SetSetting(context.Background(), KeyLimitPolicy, policy); err != nil {
		t.Fatal(err)
	}
}

func TestNormalizeLimitPolicy(t *testing.T) {
	for in, want := range map[string]string{
		"": "wait", "WAIT": "wait", "sticky": "wait", "ask": "ask", "switch": "switch", "nope": "wait",
	} {
		if got := NormalizeLimitPolicy(in); got != want {
			t.Errorf("NormalizeLimitPolicy(%q)=%q want %q", in, got, want)
		}
	}
}

func TestLimitHitAndContinueActions(t *testing.T) {
	ctx := context.Background()
	for _, action := range []string{"continue", "switch", "dismiss"} {
		t.Run(action, func(t *testing.T) {
			ad := rateLimitThenOKAdapter()
			codex := &fakeAdapter{events: successEvents()}
			e, st := testEngineWithAdapters(t, 2, map[string]adapter.Adapter{"claude-code": ad, "codex": codex})
			setLimitPolicy(t, e, LimitPolicyAsk)

			tk := mustCreate(t, e, CreateRequest{Prompt: "do work"})
			waitStatus(t, e, tk.ID, StatusFailed, 3*time.Second)

			var hit *store.Event
			for _, ev := range listEvents(t, st, tk.ID) {
				if ev.Type == "limit_hit" {
					ev := ev
					hit = &ev
				}
			}
			if hit == nil {
				t.Fatal("missing limit_hit event")
			}
			if info, ok := adapter.DetectRateLimitPayload(hit.Payload); !ok || info.Kind != adapter.RateLimitKind {
				t.Fatalf("payload=%s", hit.Payload)
			}

			req := LimitContinueRequest{Action: action}
			if action == "switch" {
				req.Agent = "codex"
			}
			res, err := e.LimitContinue(ctx, tk.ID, req)
			if err != nil {
				t.Fatal(err)
			}
			if action == "dismiss" {
				var dismissed bool
				for _, ev := range listEvents(t, st, tk.ID) {
					var m map[string]any
					if ev.Type == "limit_hit" && json.Unmarshal(ev.Payload, &m) == nil && m["status"] == "dismissed" {
						dismissed = true
					}
				}
				if !dismissed {
					t.Fatal("missing dismissed limit_hit")
				}
				return
			}
			final := waitStatus(t, e, res.ID, StatusSucceeded, 3*time.Second)
			if action == "continue" && ad.startCount() < 2 {
				t.Fatalf("calls=%d", ad.startCount())
			}
			if action == "switch" && final.Agent != "codex" {
				t.Fatalf("agent=%s want codex", final.Agent)
			}
		})
	}
}

func TestLimitPoliciesAutoWaitAndSwitch(t *testing.T) {
	t.Run("default wait policy auto-continues", func(t *testing.T) {
		ad := rateLimitThenOKAdapter()
		e, _ := testEngine(t, 2, ad)
		tk := mustCreate(t, e, CreateRequest{Prompt: "x"})
		waitStatus(t, e, tk.ID, StatusFailed, 3*time.Second)
		waitStatus(t, e, tk.ID, StatusSucceeded, 8*time.Second)
		if ad.startCount() < 2 {
			t.Fatalf("calls=%d", ad.startCount())
		}
	})

	t.Run("switch policy hands off to codex", func(t *testing.T) {
		e, _ := testEngineWithAdapters(t, 2, map[string]adapter.Adapter{
			"claude-code": rateLimitThenOKAdapter(),
			"codex":       &fakeAdapter{events: successEvents()},
		})
		setLimitPolicy(t, e, LimitPolicySwitch)
		tk := mustCreate(t, e, CreateRequest{Prompt: "x"})
		final := waitStatus(t, e, tk.ID, StatusSucceeded, 5*time.Second)
		if final.Agent != "codex" {
			t.Fatalf("agent=%s want codex", final.Agent)
		}
	})
}

func TestLimitWaitRecoveryAndBlocked(t *testing.T) {
	ctx := context.Background()
	t.Run("rearms and survives restart", func(t *testing.T) {
		st := openTestStore(t)
		ad := rateLimitThenOKAdapter()
		e1 := NewEngineFromAdapters(st, map[string]adapter.Adapter{"claude-code": ad}, NewBus(), 2)
		setLimitPolicy(t, e1, LimitPolicyAsk)
		tk := mustCreate(t, e1, CreateRequest{Prompt: "x"})
		waitStatus(t, e1, tk.ID, StatusFailed, 3*time.Second)
		future := time.Now().Add(24 * time.Hour).Unix()
		if _, err := e1.LimitContinue(ctx, tk.ID, LimitContinueRequest{Action: "wait", ResetAt: future}); err != nil {
			t.Fatal(err)
		}
		wait, err := st.GetTaskLimitWait(ctx, tk.ID)
		if err != nil || wait.State != "waiting" || wait.ResetAt != future {
			t.Fatalf("wait=%+v err=%v", wait, err)
		}
		e1.Close()

		e2 := NewEngineFromAdapters(st, map[string]adapter.Adapter{"claude-code": ad}, NewBus(), 2)
		t.Cleanup(e2.Close)
		if err := e2.Recover(ctx); err != nil {
			t.Fatal(err)
		}
		wait.NextProbeAt = time.Now().Add(-time.Second).UnixMilli()
		wait.ResetAt = time.Now().Add(-time.Second).Unix()
		if err := st.UpdateTaskLimitWait(ctx, wait); err != nil {
			t.Fatal(err)
		}
		e2.cancelLimitWait(tk.ID)
		e2.recoverLimitWaits(ctx)
		waitStatus(t, e2, tk.ID, StatusSucceeded, 8*time.Second)
		if ad.startCount() < 2 {
			t.Fatalf("calls=%d", ad.startCount())
		}
	})

	t.Run("unknown limit wait becomes blocked after max elapsed", func(t *testing.T) {
		e, st := testEngine(t, 2, rateLimitThenOKAdapter())
		setLimitPolicy(t, e, LimitPolicyAsk)
		tk := mustCreate(t, e, CreateRequest{Prompt: "x"})
		waitStatus(t, e, tk.ID, StatusFailed, 3*time.Second)
		if _, err := e.LimitContinue(ctx, tk.ID, LimitContinueRequest{Action: "wait"}); err != nil {
			t.Fatal(err)
		}
		wait, _ := st.GetTaskLimitWait(ctx, tk.ID)
		wait.FirstWaitAt = time.Now().Add(-time.Hour).UnixMilli()
		wait.ResetAt = 0
		wait.NextProbeAt = time.Now().Add(-time.Second).UnixMilli()
		_ = st.SetSetting(ctx, KeyLimitWaitMaxElapsedSecs, "1")
		_ = st.UpdateTaskLimitWait(ctx, wait)
		e.cancelLimitWait(tk.ID)
		e.recoverLimitWaits(ctx)
		waitCond(t, 3*time.Second, "wait did not become blocked", func() bool {
			w, err := st.GetTaskLimitWait(ctx, tk.ID)
			return err == nil && w.State == "blocked"
		})
	})
}
