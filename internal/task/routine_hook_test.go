package task

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/adapter"
	"github.com/vuuihc/openkin/internal/notify"
	"github.com/vuuihc/openkin/internal/store"
)

func TestParseReportSignalVariants(t *testing.T) {
	for _, tc := range []struct {
		in, tldr string
		nw       bool
	}{
		{"hello\nTLDR: nothing new\nnoteworthy: false\n", "nothing new", false},
		{"TLDR: auth changed\nnoteworthy: true", "auth changed", true},
		{"noteworthy: yes\nTLDR:  x  \n", "x", true},
		{"no signal here", "", false},
	} {
		if tldr, nw := ParseReportSignal(tc.in); tldr != tc.tldr || nw != tc.nw {
			t.Fatalf("in=%q got=(%q,%v) want=(%q,%v)", tc.in, tldr, nw, tc.tldr, tc.nw)
		}
	}
}

func TestRoutineCompletionNotifyAndApprovalHook(t *testing.T) {
	ctx := context.Background()
	for _, noteworthy := range []bool{true, false} {
		name := "noteworthy pushes"
		resultText := "done\nTLDR: auth middleware touched\nnoteworthy: true\n"
		wantTLDR := "auth middleware touched"
		if !noteworthy {
			name = "silent skips push"
			resultText = "TLDR: 0 new PRs\nnoteworthy: false\n"
			wantTLDR = "0 new PRs"
		}
		t.Run(name, func(t *testing.T) {
			st := openTestStore(t)
			_ = st.SetSetting(ctx, "ui.base_url", "http://host:7777")
			now := time.Now().UnixMilli()
			if err := st.InsertRoutine(ctx, store.Routine{
				ID: "r1", Cwd: t.TempDir(), Agent: "claude-code", Prompt: "check",
				IntervalSecs: 60, Enabled: true, NextDueAt: now, CreatedAt: now, Title: "PRs",
			}); err != nil {
				t.Fatal(err)
			}
			rec := &notifyRecorder{}
			ad := &fakeAdapter{events: []adapter.Event{
				{Type: "result", Payload: mustJSON(map[string]any{"text": resultText, "is_error": false})},
			}}
			e := NewEngineFromAdapters(st, map[string]adapter.Adapter{"claude-code": ad}, NewBus(), 4)
			t.Cleanup(e.Close)
			e.SetNotifier(testSender(st, rec))

			tk := mustCreate(t, e, CreateRequest{Cwd: t.TempDir(), Prompt: "p", RoutineID: "r1"})
			waitStatus(t, e, tk.ID, StatusSucceeded, 3*time.Second)
			waitCond(t, 3*time.Second, "routine fields not persisted", func() bool {
				got, err := st.GetTask(ctx, tk.ID)
				return err == nil && got.RoutineUnread && got.RoutineTLDR == wantTLDR && got.RoutineNoteworthy == noteworthy
			})
			if !noteworthy {
				time.Sleep(80 * time.Millisecond)
				if events := rec.snapshot(); len(events) != 0 {
					t.Fatalf("silent run pushed: %+v", events)
				}
				return
			}
			events := rec.waitFor(t, 1)
			if events[0].Kind != "routine" || events[0].Body != wantTLDR || events[0].URL != "http://host:7777/tasks/"+tk.ID {
				t.Fatalf("event=%+v", events[0])
			}
		})
	}

	t.Run("approval reaches notification pipeline", func(t *testing.T) {
		st := openTestStore(t)
		_ = st.SetSetting(ctx, "ui.base_url", "http://host:7777")
		rec := &notifyRecorder{}
		e := NewEngineFromAdapters(st, map[string]adapter.Adapter{"claude-code": longRunningAdapter()}, NewBus(), 4)
		t.Cleanup(e.Close)
		e.SetNotifier(testSender(st, rec))
		tk := mustCreate(t, e, CreateRequest{Cwd: t.TempDir(), Prompt: "p"})
		waitStatus(t, e, tk.ID, StatusRunning, 2*time.Second)
		appr, err := e.RequestApproval(ctx, CreateApprovalRequest{TaskID: tk.ID, Kind: "tool_use", Payload: json.RawMessage(`{}`)})
		if err != nil {
			t.Fatal(err)
		}
		events := rec.waitFor(t, 1)
		if events[0].Kind != "approval" || events[0].ID != appr.ID || events[0].URL != "http://host:7777/tasks/"+tk.ID+"?focus="+appr.ID {
			t.Fatalf("event=%+v", events[0])
		}
	})
}

type terminalOnlyNotifier struct{ sender *notify.Sender }

func (terminalOnlyNotifier) NotifyApproval(context.Context, string, string, string) {}
func (n terminalOnlyNotifier) NotifyTaskTerminal(ctx context.Context, taskID, taskTitle, status string) {
	n.sender.NotifyTaskTerminal(ctx, taskID, taskTitle, status)
}

func TestRoutineFallbackUsesHumanCopy(t *testing.T) {
	rec := &notifyRecorder{}
	e := &Engine{notify: terminalOnlyNotifier{sender: &notify.Sender{BaseURLOverride: "https://kin.example.com", Events: rec}}}
	ctx := context.Background()
	e.pushRoutine(ctx, store.Task{ID: "task-1", Title: "Morning planning"}, true)
	e.pushRoutineFailure(ctx, store.Routine{ID: "routine-1", Title: "Nightly audit"}, "auto-disabled after 3 failures")

	byID := map[string]notify.Event{}
	for _, ev := range rec.waitFor(t, 2) {
		low := strings.ToLower(ev.Title + " " + ev.Body)
		for _, leak := range []string{"noteworthy", "disabled"} {
			if strings.Contains(low, leak) {
				t.Fatalf("%q leaked into banner: %q / %q", leak, ev.Title, ev.Body)
			}
		}
		if ev.Body == "" || ev.Body == ev.Title {
			t.Fatalf("banner=%q / %q", ev.Title, ev.Body)
		}
		byID[ev.ID] = ev
	}
	if byID["task-1"].Status != "noteworthy" || byID["routine-1"].Status != "disabled" || byID["task-1"].Body == byID["routine-1"].Body {
		t.Fatalf("events=%+v", byID)
	}
}
