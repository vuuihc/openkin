package task

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/adapter"
	"github.com/vuuihc/openkin/internal/store"
)

func TestCriticalEventPersistenceFailuresPreventSuccess(t *testing.T) {
	cases := []struct {
		name         string
		orchestrated bool
		events       []adapter.Event
		failType     string
		failPhase    string
		noResultInDB bool
	}{
		{
			name: "result store failure", events: successEvents(),
			failType: "result", noResultInDB: true,
		},
		{
			name: "malformed usage",
			events: []adapter.Event{
				{Type: "task_started", Payload: json.RawMessage(`{"session_id":"s1"}`)},
				{Type: "usage", Payload: json.RawMessage(`{}`)},
				{Type: "result", Payload: json.RawMessage(`{"is_error":false}`)},
			},
		},
		{
			name: "summary message store failure", orchestrated: true,
			failPhase: PhaseSummary,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			host := &fakeAdapter{events: tc.events}
			if tc.orchestrated {
				host = &fakeAdapter{events: successEvents()}
			}
			worker := &fakeAdapter{events: []adapter.Event{
				{Type: "task_started", Payload: json.RawMessage(`{"session_id":"w1"}`)},
				{Type: "message", Payload: json.RawMessage(`{"role":"assistant","content":[{"type":"text","text":"worker done"}],"partial":false}`)},
				{Type: "result", Payload: json.RawMessage(`{"is_error":false}`)},
			}}
			e, st := testEngineWithAdapters(t, 4, map[string]adapter.Adapter{"claude-code": worker, "kin": host})
			if tc.orchestrated {
				e.SetDefaultAgentFn(func() string { return "kin" })
			} else {
				e.putAdapter("claude-code", host)
			}
			if tc.failType != "" || tc.failPhase != "" {
				failFn := func(_, typ string, payload json.RawMessage) error {
					if tc.failType != "" && typ == tc.failType {
						return errors.New("injected: store down")
					}
					if tc.failPhase != "" && typ == "message" {
						var m map[string]any
						if json.Unmarshal(payload, &m) == nil && m["phase"] == tc.failPhase {
							return errors.New("injected: summary store down")
						}
					}
					return nil
				}
				e.setEventWriter(&hookEventWriter{
					inner:    storeEventWriter{st: st},
					onAppend: failFn,
					onAppendUsage: func(id, typ string, payload json.RawMessage, _ store.UsageRecord) error {
						return failFn(id, typ, payload)
					},
				})
			}
			req := CreateRequest{Prompt: "do work"}
			if tc.orchestrated {
				req = CreateRequest{Agent: "kin", Prompt: "please @claude-code investigate"}
			}
			tk := mustCreate(t, e, req)
			final := waitStatus(t, e, tk.ID, StatusFailed, 5*time.Second)
			if final.Status != StatusFailed {
				t.Fatalf("status=%s want failed", final.Status)
			}
			if tc.noResultInDB {
				for _, ev := range listEvents(t, st, tk.ID) {
					if ev.Type == "result" {
						t.Fatalf("result persisted despite append error: %v", eventTypes(listEvents(t, st, tk.ID)))
					}
				}
			}
		})
	}
}

func TestPartialProgressPersistFailureDegradesButAllowsSuccess(t *testing.T) {
	ad := &fakeAdapter{events: []adapter.Event{
		{Type: "task_started", Payload: json.RawMessage(`{"session_id":"s1"}`)},
		{Type: "tool_use", Payload: json.RawMessage(`{"tool_use_id":"t1","name":"bash","input":{"command":"echo hi"}}`)},
		{Type: "message", Payload: json.RawMessage(`{"role":"assistant","content":[{"type":"text","text":"hi"}],"partial":false}`)},
		{Type: "result", Payload: json.RawMessage(`{"is_error":false,"tokens_in":1,"tokens_out":1}`)},
	}}
	e, st := testEngine(t, 4, ad)
	var once sync.Once
	e.setEventWriter(&hookEventWriter{
		inner: storeEventWriter{st: st},
		onAppend: func(_, typ string, _ json.RawMessage) error {
			if typ == "tool_use" {
				var err error
				once.Do(func() { err = errors.New("injected: tool_use store blip") })
				return err
			}
			return nil
		},
	})
	tk := mustCreate(t, e, CreateRequest{Prompt: "tool then answer"})
	waitStatus(t, e, tk.ID, StatusSucceeded, 3*time.Second)

	var sawResult, sawDiagnostic bool
	for _, ev := range listEvents(t, st, tk.ID) {
		switch ev.Type {
		case "result":
			sawResult = true
		case "raw_output":
			if strings.Contains(string(ev.Payload), "persistence degraded") {
				sawDiagnostic = true
			}
		case "tool_use":
			t.Fatalf("failed tool_use persisted: %s", ev.Payload)
		}
	}
	if !sawResult || !sawDiagnostic {
		t.Fatalf("sawResult=%v sawDiagnostic=%v", sawResult, sawDiagnostic)
	}
}

func TestApprovalDecidedPersistFailureIsExplicit(t *testing.T) {
	ctx := context.Background()
	e, st := testEngine(t, 4, longRunningAdapter())
	tk := mustCreate(t, e, CreateRequest{Prompt: "need approval"})
	waitStatus(t, e, tk.ID, StatusRunning, 2*time.Second)
	a, err := e.RequestApproval(ctx, CreateApprovalRequest{
		TaskID: tk.ID, Kind: "tool_use", Payload: json.RawMessage(`{"tool":"bash"}`),
	})
	if err != nil {
		t.Fatal(err)
	}
	e.setEventWriter(&hookEventWriter{
		inner: storeEventWriter{st: st},
		onAppend: func(_, typ string, _ json.RawMessage) error {
			if typ == "approval_decided" {
				return errors.New("injected: approval event store down")
			}
			return nil
		},
	})
	if _, err := e.Decide(ctx, a.ID, store.DecisionApproved, "web"); err == nil {
		t.Fatal("expected Decide error")
	}
	if got, err := st.GetApproval(ctx, a.ID); err != nil || got.Decision != store.DecisionApproved {
		t.Fatalf("approval=%+v err=%v", got, err)
	}
}

func TestIsCriticalEvent(t *testing.T) {
	for _, tc := range []struct {
		typ, payload string
		want         bool
	}{
		{"result", `{"is_error":false}`, true},
		{"error", `{"message":"x"}`, true},
		{"approval_requested", `{}`, true},
		{"approval_decided", `{}`, true},
		{"tool_use", `{}`, false},
		{"raw_output", `{}`, false},
		{"usage", `{}`, true},
		{"message", `{"role":"user","text":"hi"}`, true},
		{"message", `{"role":"assistant","partial":true,"text":"…"}`, false},
		{"message", `{"role":"assistant","phase":"summary","visibility":{"user":true,"task":true}}`, true},
		{"message", `{"role":"assistant","visibility":{"user":false,"task":true}}`, false},
		{"message", `{"role":"assistant","source":"orchestrator","phase":"plan"}`, true},
	} {
		if got := isCriticalEvent(tc.typ, json.RawMessage(tc.payload)); got != tc.want {
			t.Fatalf("isCriticalEvent(%q, %s)=%v want %v", tc.typ, tc.payload, got, tc.want)
		}
	}
}
