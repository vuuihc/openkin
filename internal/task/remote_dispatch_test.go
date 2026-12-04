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
	"github.com/vuuihc/openkin/internal/skills"
	"github.com/vuuihc/openkin/internal/store"
)

func TestRemoteDispatchRouting(t *testing.T) {
	ctx := context.Background()
	t.Run("routes to remote runner and records events", func(t *testing.T) {
		local := &fakeAdapter{events: successEvents()}
		e, st := testEngine(t, 4, local)
		remote := &fakeAdapter{events: successEvents()}
		var mu sync.Mutex
		var calls []string
		e.SetRemoteRunner("this-machine", func(tk store.Task, execID string) (adapter.Adapter, error) {
			mu.Lock()
			calls = append(calls, tk.ExecutingDeviceID)
			mu.Unlock()
			if execID == "" {
				t.Error("empty executionID")
			}
			return remote, nil
		})
		created := mustCreate(t, e, CreateRequest{Cwd: "/code/kin", Prompt: "run this over there", ExecutingDeviceID: "studio"})
		waitStatus(t, e, created.ID, StatusSucceeded, 5*time.Second)
		mu.Lock()
		gotCalls := append([]string(nil), calls...)
		mu.Unlock()
		if len(gotCalls) != 1 || gotCalls[0] != "studio" || local.startCount() != 0 {
			t.Fatalf("calls=%v localStarts=%d", gotCalls, local.startCount())
		}
		evs := listEvents(t, st, created.ID)
		if len(evs) < 3 {
			t.Fatalf("events=%+v", evs)
		}
		for i, ev := range evs {
			if ev.Seq != i+1 {
				t.Fatalf("seq[%d]=%d", i, ev.Seq)
			}
		}
		if stored, _ := st.GetTask(ctx, created.ID); stored.ExecutingDeviceID != "studio" {
			t.Fatalf("executing_device_id=%q", stored.ExecutingDeviceID)
		}
	})

	for _, tc := range []struct {
		name      string
		selfID    string
		runner    func(store.Task, string) (adapter.Adapter, error)
		prompt    string
		wantStat  string
		wantLocal int
		wantErr   string
	}{
		{
			name: "own device runs locally", selfID: "studio", prompt: "run here",
			runner:   func(store.Task, string) (adapter.Adapter, error) { return nil, errors.New("should not run") },
			wantStat: StatusSucceeded, wantLocal: 1,
		},
		{
			name: "runner error fails task", selfID: "this-machine", prompt: "run over there",
			runner:   func(store.Task, string) (adapter.Adapter, error) { return nil, errors.New("device is not connected") },
			wantStat: StatusFailed, wantErr: "device is not connected",
		},
		{
			name: "missing runner refuses dispatch", selfID: "", prompt: "run over there",
			wantStat: StatusFailed, wantErr: "cannot dispatch",
		},
		{
			name: "remote turn skips local planning", selfID: "this-machine", prompt: "@codex and @claude-code both look at this",
			runner:   func(store.Task, string) (adapter.Adapter, error) { return &fakeAdapter{events: successEvents()}, nil },
			wantStat: StatusSucceeded,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			local := &fakeAdapter{events: successEvents()}
			e, st := testEngine(t, 4, local)
			if tc.selfID != "" {
				e.SetRemoteRunner(tc.selfID, tc.runner)
			}
			created := mustCreate(t, e, CreateRequest{Prompt: tc.prompt, ExecutingDeviceID: "studio"})
			waitStatus(t, e, created.ID, tc.wantStat, 5*time.Second)
			if local.startCount() != tc.wantLocal {
				t.Fatalf("localStarts=%d want %d", local.startCount(), tc.wantLocal)
			}
			if tc.wantErr != "" && reportsNaming(t, st, created.ID, 0, tc.wantErr) == 0 {
				t.Fatalf("missing error %q", tc.wantErr)
			}
		})
	}
}

func TestRemoteTaskDeviceFieldAndLocalSkillsIsolation(t *testing.T) {
	ctx := context.Background()
	e, st := testEngine(t, 4, &fakeAdapter{events: successEvents()})
	created := mustCreate(t, e, CreateRequest{Prompt: "say hi"})
	if stored, _ := st.GetTask(ctx, created.ID); stored.ExecutingDeviceID != "" {
		t.Fatalf("executing_device_id=%q want empty", stored.ExecutingDeviceID)
	}
	raw, err := json.Marshal(store.Task{ID: "t1", ExecutingDeviceID: "studio"})
	if err != nil || !strings.Contains(string(raw), `"executing_device_id":"studio"`) {
		t.Fatalf("raw=%s err=%v", raw, err)
	}
	var decoded store.Task
	if err := json.Unmarshal(raw, &decoded); err != nil || decoded.ExecutingDeviceID != "studio" {
		t.Fatalf("decoded=%+v err=%v", decoded, err)
	}

	e2, st2 := testEngine(t, 4, &fakeAdapter{events: successEvents()})
	e2.SetRemoteRunner("this-machine", func(store.Task, string) (adapter.Adapter, error) {
		return &fakeAdapter{events: successEvents()}, nil
	})
	work := t.TempDir()
	if err := st2.InsertProject(ctx, store.Project{ID: "proj-1", Name: "OpenKin", Mode: store.ProjectModeShip, OnePagerRel: "PRINCIPLE.md"}, []string{work}); err != nil {
		t.Fatal(err)
	}
	resolver := &recordingSkills{}
	e2.SetSkillResolver(resolver)

	elsewhere := mustCreate(t, e2, CreateRequest{Cwd: work, Prompt: "run over there", ExecutingDeviceID: "studio"})
	waitStatus(t, e2, elsewhere.ID, StatusSucceeded, 5*time.Second)
	if elsewhere.ProjectID != "" || resolver.calls != 0 {
		t.Fatalf("elsewhere=%+v calls=%d", elsewhere, resolver.calls)
	}
	here := mustCreate(t, e2, CreateRequest{Cwd: work, Prompt: "run here"})
	waitStatus(t, e2, here.ID, StatusSucceeded, 5*time.Second)
	if here.ProjectID != "proj-1" || resolver.calls == 0 {
		t.Fatalf("here=%+v calls=%d", here, resolver.calls)
	}
}

type recordingSkills struct{ calls int }

func (r *recordingSkills) Context(context.Context, string, string) (skills.Context, error) {
	r.calls++
	return skills.Context{Instructions: "this machine's skills"}, nil
}
