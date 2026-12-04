package node

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/remote/worker"
)

func deliverMsg(t *testing.T, turns *Turns, conn *testConn, turnID string, seq int, kind string) error {
	t.Helper()
	return turns.Deliver(conn, worker.TurnEvent{TurnID: turnID, Seq: seq, Event: testEvent(t, kind)})
}

func TestTurnsDeliveryAndCompletion(t *testing.T) {
	turns := NewTurns()
	conn := newTestConn("device-1")
	h, err := turns.Open("turn-1", "task-1", conn, "")
	if err != nil {
		t.Fatal(err)
	}
	for i, kind := range []string{"task_started", "message", "result"} {
		if err := deliverMsg(t, turns, conn, "turn-1", i+1, kind); err != nil {
			t.Fatal(err)
		}
	}
	for _, seq := range []int{2, 1} {
		if err := deliverMsg(t, turns, conn, "turn-1", seq, "message"); err != nil {
			t.Fatal(err)
		}
	}
	if err := turns.Finish(conn, worker.TurnFinish{TurnID: "turn-1", Status: worker.TurnOK}); err != nil {
		t.Fatal(err)
	}
	if got := drainHandle(t, h); len(got) != 3 || got[0].Type != "task_started" || got[1].Type != "message" || got[2].Type != "result" {
		t.Fatalf("events = %+v", got)
	}

	for _, tc := range []struct {
		name string
		act  func(*Turns, *testConn)
		want string
	}{
		{"sequence gap", func(tr *Turns, c *testConn) {
			_ = deliverMsg(t, tr, c, "turn-1", 1, "message")
			if err := deliverMsg(t, tr, c, "turn-1", 4, "message"); err == nil {
				t.Fatal("gap accepted")
			}
		}, "2..3"},
		{"unreadable event", func(tr *Turns, c *testConn) {
			if err := tr.Deliver(c, worker.TurnEvent{TurnID: "turn-1", Seq: 1, Event: json.RawMessage(`{"type":`)}); err == nil {
				t.Fatal("unreadable accepted")
			}
		}, "unreadable"},
		{"error finish", func(tr *Turns, c *testConn) {
			_ = tr.Finish(c, worker.TurnFinish{TurnID: "turn-1", Status: worker.TurnError, Error: "claude-code exited 1"})
		}, "claude-code exited 1"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			tr := NewTurns()
			c := newTestConn("device-1")
			th, _ := tr.Open("turn-1", "task-1", c, "")
			tc.act(tr, c)
			got := drainHandle(t, th)
			last := got[len(got)-1]
			if last.Type != "error" || !strings.Contains(string(last.Payload), tc.want) || len(tr.Running("")) != 0 {
				t.Fatalf("events=%+v running=%v", got, tr.Running(""))
			}
		})
	}
}

func TestTurnsOwnershipDuplicatesAndValidation(t *testing.T) {
	turns := NewTurns()
	c1, c1New, c2 := newTestConn("device-1"), newTestConn("device-1"), newTestConn("device-2")
	h, _ := turns.Open("turn-1", "task-1", c1, "")
	if _, err := turns.Open("turn-1", "task-1", c2, ""); err == nil {
		t.Fatal("duplicate turn id accepted")
	}

	for _, intruder := range []*testConn{c1New, c2} {
		if turns.Started(intruder, worker.TurnStarted{TurnID: "turn-1"}) == nil ||
			deliverMsg(t, turns, intruder, "turn-1", 1, "message") == nil ||
			turns.Finish(intruder, worker.TurnFinish{TurnID: "turn-1", Status: worker.TurnOK}) == nil {
			t.Fatal("intruder modified turn")
		}
	}
	if !errors.Is(turns.Started(c1, worker.TurnStarted{TurnID: "gone"}), ErrTurnUnknown) ||
		!errors.Is(deliverMsg(t, turns, c1, "gone", 1, "message"), ErrTurnUnknown) ||
		!errors.Is(turns.Finish(c1, worker.TurnFinish{TurnID: "gone", Status: worker.TurnOK}), ErrTurnUnknown) {
		t.Fatal("missing ErrTurnUnknown")
	}
	if turns.RouteFrame(context.Background(), c1, worker.Frame{Kind: "heartbeat"}) == nil ||
		turns.RouteFrame(context.Background(), c1, mustFrame(t, "turn.event", map[string]any{"turn_id": "t", "seq": 1, "event": map[string]string{}})) == nil {
		t.Fatal("invalid frame accepted")
	}
	if err := turns.Finish(c1, worker.TurnFinish{TurnID: "turn-1", Status: worker.TurnOK}); err != nil || len(drainHandle(t, h)) != 0 {
		t.Fatalf("turn corrupted: %v", err)
	}
}

func TestTurnsStartDeadlineAndNaming(t *testing.T) {
	turns := NewTurns()
	turns.StartTimeout = 25 * time.Millisecond
	h, _ := turns.Open("turn-1", "task-1", newTestConn("01HZZZDEVICE"), "studio")
	if got := drainHandle(t, h); len(got) != 1 || !strings.Contains(string(got[0].Payload), "device studio did not start") || len(turns.Running("")) != 0 {
		t.Fatalf("unstarted events=%+v running=%v", got, turns.Running(""))
	}

	// Started cancels deadline and tolerates duplicate acks; closed turn returns ErrTurnUnknown.
	turns2 := NewTurns()
	turns2.StartTimeout = 25 * time.Millisecond
	c := newTestConn("device-1")
	h2, _ := turns2.Open("turn-1", "task-1", c, "")
	for i := 0; i < 2; i++ {
		if err := turns2.Started(c, worker.TurnStarted{TurnID: "turn-1"}); err != nil {
			t.Fatal(err)
		}
	}
	time.Sleep(50 * time.Millisecond)
	_ = deliverMsg(t, turns2, c, "turn-1", 1, "message")
	_ = turns2.Finish(c, worker.TurnFinish{TurnID: "turn-1", Status: worker.TurnOK})
	if got := drainHandle(t, h2); len(got) != 1 || got[0].Type != "message" {
		t.Fatalf("events = %+v", got)
	}
	if !errors.Is(turns2.Started(c, worker.TurnStarted{TurnID: "turn-1"}), ErrTurnUnknown) {
		t.Fatal("expected ErrTurnUnknown after close")
	}

	// Start race invariants.
	for round := 0; round < 40; round++ {
		tr := NewTurns()
		tr.StartTimeout = time.Nanosecond
		tc := newTestConn("device-1")
		_, _ = tr.Open("turn-1", "task-1", tc, "")
		if err := tr.Started(tc, worker.TurnStarted{TurnID: "turn-1"}); err != nil {
			if !errors.Is(err, ErrTurnUnknown) {
				t.Fatal(err)
			}
			waitFor(t, "cleared", func() bool { return len(tr.Running("")) == 0 })
			continue
		}
		time.Sleep(time.Millisecond)
		if !slices.Equal(tr.Running(""), []string{"turn-1"}) {
			t.Fatalf("deadline killed started turn: %v", tr.Running(""))
		}
	}
	trRace := NewTurns()
	trRace.StartTimeout = time.Hour
	rc := newTestConn("device-1")
	hr, _ := trRace.Open("turn-1", "task-1", rc, "")
	var ackErr error
	trRace.afterStartDeadline = func(*turn) { ackErr = trRace.Started(rc, worker.TurnStarted{TurnID: "turn-1"}) }
	trRace.failIfOpen(hr.turn, "did not start")
	if !errors.Is(ackErr, ErrTurnUnknown) || len(drainHandle(t, hr)) != 1 || len(trRace.Running("")) != 0 {
		t.Fatalf("race ackErr=%v running=%v", ackErr, trRace.Running(""))
	}
}

func TestTurnsAbandonAndAdoptAcrossReconnect(t *testing.T) {
	// Abandon expires after grace without touching other device.
	turns := NewTurns()
	turns.ReconnectGrace = 30 * time.Millisecond
	c1, c2 := newTestConn("device-1"), newTestConn("device-2")
	mine, _ := turns.Open("turn-1", "task-1", c1, "")
	theirs, _ := turns.Open("turn-2", "task-1", c2, "")
	_ = turns.Started(c1, worker.TurnStarted{TurnID: "turn-1"})
	_ = turns.Started(c2, worker.TurnStarted{TurnID: "turn-2"})
	if !slices.Equal(turns.Abandon(c1), []string{"turn-1"}) {
		t.Fatal("expected turn-1 abandoned")
	}
	if got := drainHandle(t, mine); len(got) != 1 || !strings.Contains(string(got[0].Payload), "disconnected mid-turn") {
		t.Fatalf("mine = %+v", got)
	}
	_ = deliverMsg(t, turns, c2, "turn-2", 1, "message")
	_ = turns.Finish(c2, worker.TurnFinish{TurnID: "turn-2", Status: worker.TurnOK})
	if got := drainHandle(t, theirs); len(got) != 1 {
		t.Fatalf("theirs = %+v", got)
	}

	// Orphaned turn outlives StartTimeout, adopts via turn.resume, cancels unknown turns, rejects old conn.
	tr2 := NewTurns()
	tr2.StartTimeout = 25 * time.Millisecond
	first := newTestConn("device-1")
	h, _ := tr2.Open("turn-1", "task-1", first, "")
	tr2.Abandon(first)
	time.Sleep(50 * time.Millisecond)
	select {
	case ev := <-h.Events():
		t.Fatalf("killed orphaned turn: %+v", ev)
	default:
	}
	second := newTestConn("device-1")
	if err := tr2.RouteFrame(context.Background(), second, mustFrame(t, "turn.resume", worker.TurnResume{
		TurnIDs: []string{"turn-1", "turn-from-before-restart"},
	})); err != nil {
		t.Fatal(err)
	}
	time.Sleep(50 * time.Millisecond)
	if deliverMsg(t, tr2, first, "turn-1", 1, "message") == nil ||
		deliverMsg(t, tr2, second, "turn-1", 1, "message") != nil ||
		tr2.Finish(second, worker.TurnFinish{TurnID: "turn-1", Status: worker.TurnOK}) != nil {
		t.Fatal("adoption routing failed")
	}
	if got := drainHandle(t, h); len(got) != 1 || got[0].Type != "message" {
		t.Fatalf("events = %+v", got)
	}
	if cancel := mustDecode[worker.TurnCancel](t, waitForKind(t, second, "turn.cancel")); cancel.TurnID != "turn-from-before-restart" {
		t.Fatalf("cancel = %+v", cancel)
	}

	// Unclaimed and foreign turns are not adopted.
	tr3 := NewTurns()
	tr3.ReconnectGrace = 25 * time.Millisecond
	owner, intruder, reconnected := newTestConn("device-1"), newTestConn("device-2"), newTestConn("device-1")
	unclaimed, _ := tr3.Open("turn-u", "task-1", owner, "")
	foreign, _ := tr3.Open("turn-f", "task-1", owner, "")
	_ = tr3.Started(owner, worker.TurnStarted{TurnID: "turn-u"})
	_ = tr3.Started(owner, worker.TurnStarted{TurnID: "turn-f"})
	tr3.Abandon(owner)
	if adopted, unknown := tr3.Adopt(intruder, []string{"turn-f"}); len(adopted) != 0 || !slices.Equal(unknown, []string{"turn-f"}) {
		t.Fatalf("intruder adopted=%v unknown=%v", adopted, unknown)
	}
	tr3.Adopt(reconnected, nil)
	if got := drainHandle(t, unclaimed); len(got) != 1 || !strings.Contains(string(got[0].Payload), "disconnected mid-turn") {
		t.Fatalf("unclaimed = %+v", got)
	}
	if got := drainHandle(t, foreign); len(got) != 1 || got[0].Type != "error" {
		t.Fatalf("foreign = %+v", got)
	}
}

func TestTurnsCancelAndBackpressure(t *testing.T) {
	// Cancel handles slow write and offline connection without hanging.
	turns := NewTurns()
	turns.PushGrace = 5 * time.Second
	var mu sync.Mutex
	var warned []string
	turns.Warn = func(f string, a ...any) { mu.Lock(); warned = append(warned, fmt.Sprintf(f, a...)); mu.Unlock() }

	slow := newTestConn("device-1")
	slow.slowKind, slow.slowWrite = "turn.cancel", 3*time.Second
	h1, _ := turns.Open("turn-slow", "task-1", slow, "")
	for seq := 1; seq <= 200; seq++ {
		_ = deliverMsg(t, turns, slow, "turn-slow", seq, "message")
	}
	start := time.Now()
	if err := h1.Cancel(); err != nil || time.Since(start) > time.Second || len(drainHandle(t, h1)) == 0 {
		t.Fatalf("slow cancel failed: err=%v elapsed=%s", err, time.Since(start))
	}

	dead := newTestConn("device-2")
	dead.sendErr = ErrOffline
	h2, _ := turns.Open("turn-dead", "task-1", dead, "")
	_ = h2.Cancel()
	if len(turns.Running("device-2")) != 0 {
		t.Fatal("dead turn still running")
	}
	waitFor(t, "dead cancel warning", func() bool {
		mu.Lock()
		defer mu.Unlock()
		return len(warned) > 0 && strings.Contains(warned[0], "turn-dead")
	})

	// Stuck reader overflows without stalling same-connection or peer-connection turns.
	c1, c2 := newTestConn("device-1"), newTestConn("device-2")
	stuck, _ := turns.Open("turn-stuck", "task-1", c1, "")
	same, _ := turns.Open("turn-same", "task-1", c1, "")
	other, _ := turns.Open("turn-other", "task-1", c2, "")
	done := make(chan struct{})
	go func() {
		defer close(done)
		for seq := 1; seq <= 200; seq++ {
			_ = deliverMsg(t, turns, c1, "turn-stuck", seq, "message")
		}
	}()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("delivery blocked on stuck reader")
	}
	for _, p := range []struct {
		c  *testConn
		id string
		h  *Handle
	}{{c1, "turn-same", same}, {c2, "turn-other", other}} {
		_ = deliverMsg(t, turns, p.c, p.id, 1, "message")
		_ = turns.Finish(p.c, worker.TurnFinish{TurnID: p.id, Status: worker.TurnOK})
		if got := drainHandle(t, p.h); len(got) != 1 || got[0].Type != "message" {
			t.Fatalf("%s = %+v", p.id, got)
		}
	}
	if cancel := mustDecode[worker.TurnCancel](t, waitForKind(t, c1, "turn.cancel")); cancel.TurnID != "turn-stuck" || !strings.Contains(cancel.Reason, "fell behind") {
		t.Fatalf("cancel = %+v", cancel)
	}
	if got := drainHandle(t, stuck); len(got) != 65 || got[len(got)-1].Type != "error" || !strings.Contains(string(got[len(got)-1].Payload), "fell behind") {
		t.Fatalf("stuck len=%d", len(got))
	}

	// Unread overflowed turn closes after PushGrace; cancel racing delivery never panics.
	trUnread := NewTurns()
	trUnread.PushGrace = 25 * time.Millisecond
	uc := newTestConn("device-1")
	uh, _ := trUnread.Open("turn-u", "task-1", uc, "")
	for seq := 1; seq <= 200; seq++ {
		_ = deliverMsg(t, trUnread, uc, "turn-u", seq, "message")
	}
	waitFor(t, "unread closed", func() bool { return len(trUnread.Running("")) == 0 })
	if len(drainHandle(t, uh)) == 0 {
		t.Fatal("empty transcript")
	}
	for i := 0; i < 50; i++ {
		tr := NewTurns()
		rc := newTestConn("device-1")
		rh, _ := tr.Open("turn-1", "task-1", rc, "")
		drained := make(chan struct{})
		go func() { defer close(drained); drainHandle(t, rh) }()
		var wg sync.WaitGroup
		wg.Add(2)
		go func() {
			defer wg.Done()
			for seq := 1; seq <= 8; seq++ {
				_ = deliverMsg(t, tr, rc, "turn-1", seq, "message")
			}
		}()
		go func() { defer wg.Done(); _ = rh.Cancel() }()
		wg.Wait()
		<-drained
	}
}
