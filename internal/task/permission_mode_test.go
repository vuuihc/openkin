package task

import (
	"context"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/adapter"
)

func TestCreateAndFollowUpPermissionMode(t *testing.T) {
	ctx := context.Background()
	for _, tc := range []struct {
		name, createMode, followUpMode, wantCreate, wantFollowUp string
	}{
		{"default then yolo", "", adapter.PermissionYOLO, adapter.PermissionDefault, adapter.PermissionYOLO},
		{"yolo then acceptEdits normalized", adapter.PermissionYOLO, "acceptEdits", adapter.PermissionYOLO, adapter.PermissionAcceptEdits},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ad := &fakeAdapter{events: successEvents()}
			e, _ := testEngine(t, 4, ad)
			tk := mustCreate(t, e, CreateRequest{Prompt: "first", PermissionMode: tc.createMode})
			if got, _ := e.Get(ctx, tk.ID); tk.PermissionMode != tc.wantCreate || got.PermissionMode != tc.wantCreate {
				t.Fatalf("create mode=%q/%q want %q", tk.PermissionMode, got.PermissionMode, tc.wantCreate)
			}
			waitStatus(t, e, tk.ID, StatusSucceeded, 2*time.Second)
			if spec := ad.startedSpecs()[0]; spec.PermissionMode != tc.wantCreate {
				t.Fatalf("spec.PermissionMode=%q want %q", spec.PermissionMode, tc.wantCreate)
			}

			mode := tc.followUpMode
			if _, err := e.FollowUpWith(ctx, tk.ID, FollowUpRequest{Prompt: "second", PermissionMode: &mode}); err != nil {
				t.Fatal(err)
			}
			done := waitStatus(t, e, tk.ID, StatusSucceeded, 2*time.Second)
			specs := ad.startedSpecs()
			last := specs[len(specs)-1]
			if done.PermissionMode != tc.wantFollowUp || last.PermissionMode != tc.wantFollowUp || last.SessionRef != "s1" {
				t.Fatalf("done=%+v lastSpec=%+v", done, last)
			}
		})
	}
}

func TestOrchestratedWorkersPermissionAndModels(t *testing.T) {
	for _, tc := range []struct {
		name, host, prompt, perm string
		hostModel                *string
		wantPerms                map[string]string
		wantModels               map[string]string
	}{
		{
			name: "workers inherit yolo", host: "kin", perm: adapter.PermissionYOLO,
			prompt:    "Investigate: @claude-code find the bug @codex verify the fix",
			wantPerms: map[string]string{"claude-code": adapter.PermissionYOLO, "codex": adapter.PermissionYOLO},
		},
		{
			name: "worker inherits accept_edits", host: "kin", perm: adapter.PermissionAcceptEdits,
			prompt:    "@claude fix the flaky test",
			wantPerms: map[string]string{"claude-code": adapter.PermissionAcceptEdits},
		},
		{
			name: "workers receive per-step normalized models", host: "kin",
			prompt: "@claude[opus] implement it @codex[gpt-5.5] review it", hostModel: strPtr("task-default"),
			wantModels: map[string]string{"claude-code": "claude-opus-4-8", "codex": "gpt-5.5"},
		},
		{
			name: "codex worker ignores host model", host: "kin",
			prompt: "@codex review it", hostModel: strPtr("opus"),
			wantModels: map[string]string{"codex": ""},
		},
		{
			name: "kin worker ignores claude opus", host: "claude-code",
			prompt: "@kin compare with main", hostModel: strPtr("opus"),
			wantModels: map[string]string{"kin": ""},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ads := map[string]*fakeAdapter{
				"kin":         {events: successEvents()},
				"claude-code": {events: successEvents()},
				"codex":       {events: successEvents()},
			}
			e, _ := testEngineWithAdapters(t, 4, map[string]adapter.Adapter{
				"kin": ads["kin"], "claude-code": ads["claude-code"], "codex": ads["codex"],
			})
			e.SetDefaultAgentFn(func() string { return tc.host })
			tk := mustCreate(t, e, CreateRequest{Agent: tc.host, Prompt: tc.prompt, PermissionMode: tc.perm, Model: tc.hostModel})
			waitStatus(t, e, tk.ID, StatusSucceeded, 3*time.Second)

			for agentID, wantPerm := range tc.wantPerms {
				specs := ads[agentID].startedSpecs()
				if len(specs) == 0 || specs[len(specs)-1].PermissionMode != wantPerm {
					t.Fatalf("%s specs=%+v want perm %q", agentID, specs, wantPerm)
				}
			}
			for agentID, wantModel := range tc.wantModels {
				specs := ads[agentID].startedSpecs()
				if len(specs) == 0 || specs[len(specs)-1].Model != wantModel {
					t.Fatalf("%s specs=%+v want model %q", agentID, specs, wantModel)
				}
			}
		})
	}
}
