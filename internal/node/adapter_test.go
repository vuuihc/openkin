package node

import (
	"context"
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/adapter"
	"github.com/vuuihc/openkin/internal/remote/worker"
)

func TestAdapterDispatchAndCancel(t *testing.T) {
	uploads := uploadsFor(t, "ab12.png")
	conn := newTestConn("device-1")
	conns := NewConnections(nil)
	conns.Attach(conn)
	turns := NewTurns()
	ad := &Adapter{Conns: conns, Turns: turns, DeviceID: "device-1", UploadsDir: uploads}

	hubPath := filepath.Join(uploads, "ab12.png")
	handle, err := ad.Start(context.Background(), adapter.TaskSpec{
		ID: "task-1", Agent: "claude-code", Cwd: "/code/kin",
		Prompt:         "look\n\nAttached image:\n- shot.png: " + hubPath + "\n- typed.png: /home/someone/typed.png",
		PermissionMode: adapter.PermissionDefault,
		Execution:      adapter.ExecutionRef{ID: "turn-1", Agent: "claude-code"},
	})
	if err != nil {
		t.Fatal(err)
	}

	frames := conn.sent()
	if len(frames) != 1 || frames[0].Kind != "turn.dispatch" {
		t.Fatalf("frames = %+v", frames)
	}
	raw, err := json.Marshal(frames[0])
	if err != nil {
		t.Fatal(err)
	}
	wire := strings.ToLower(string(raw))
	for _, forbidden := range []string{"provider", "api_key", "apikey", "token", "secret", "base_url", "credential", "auth"} {
		if strings.Contains(wire, forbidden) {
			t.Fatalf("dispatch leaked %q: %s", forbidden, raw)
		}
	}
	dispatch := mustDecode[worker.Dispatch](t, frames[0])
	if dispatch.TurnID != "turn-1" || dispatch.TaskID != "task-1" || dispatch.Cwd != "/code/kin" {
		t.Fatalf("dispatch = %+v", dispatch)
	}
	if len(dispatch.Attachments) != 1 || dispatch.Attachments[0] != (worker.Attachment{Path: hubPath, Stored: "ab12.png"}) {
		t.Fatalf("attachments = %#v", dispatch.Attachments)
	}

	if err := handle.Cancel(); err != nil {
		t.Fatal(err)
	}
	select {
	case _, open := <-handle.Events():
		if open {
			t.Fatal("cancel left event channel open")
		}
	case <-time.After(time.Second):
		t.Fatal("cancel did not close channel")
	}
	if cancel := mustDecode[worker.TurnCancel](t, waitForKind(t, conn, "turn.cancel")); cancel.TurnID != "turn-1" {
		t.Fatalf("cancel = %+v", cancel)
	}
}

func TestAdapterOfflineAndReconnect(t *testing.T) {
	turns := NewTurns()
	ad := &Adapter{Conns: NewConnections(nil), Turns: turns, DeviceID: "device-1"}
	if _, err := ad.Start(context.Background(), adapter.TaskSpec{
		ID: "task-1", Agent: "claude-code", Cwd: "/code/kin", Prompt: "run",
		Execution: adapter.ExecutionRef{ID: "turn-1", Agent: "claude-code"},
	}); err == nil || len(turns.Running("")) != 0 {
		t.Fatalf("offline start left err=%v running=%v", err, turns.Running(""))
	}

	first, second := newTestConn("device-1"), newTestConn("device-1")
	ad.Conns.Attach(first)
	ad.Conns.Attach(second)
	handle, err := ad.Start(context.Background(), adapter.TaskSpec{
		ID: "task-1", Agent: "claude-code", Cwd: "/code/kin", Prompt: "run",
		Execution: adapter.ExecutionRef{ID: "turn-1", Agent: "claude-code"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(first.sent()) != 0 || len(second.sent()) != 1 || second.sent()[0].Kind != "turn.dispatch" {
		t.Fatalf("first=%v second=%v", first.sent(), second.sent())
	}
	if abandoned := turns.Abandon(first); len(abandoned) != 0 {
		t.Fatalf("replaced conn abandoned %v", abandoned)
	}
	if err := turns.Deliver(first, worker.TurnEvent{TurnID: "turn-1", Seq: 1, Event: testEvent(t, "message")}); err == nil {
		t.Fatal("replaced conn spoke for turn")
	}
	_ = turns.Deliver(second, worker.TurnEvent{TurnID: "turn-1", Seq: 1, Event: testEvent(t, "message")})
	_ = turns.Finish(second, worker.TurnFinish{TurnID: "turn-1", Status: worker.TurnOK})
	if got := drainHandle(t, handle.(*Handle)); len(got) != 1 || got[0].Type != "message" {
		t.Fatalf("events = %+v", got)
	}
}
