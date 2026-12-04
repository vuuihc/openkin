package node

import (
	"context"
	"errors"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/vuuihc/openkin/internal/notify"
	"github.com/vuuihc/openkin/internal/remote/worker"
)

func waitWritten(t *testing.T, conn *testConn, n int) []worker.Frame {
	t.Helper()
	waitFor(t, "written frames", func() bool { return len(conn.sent()) >= n })
	return conn.sent()
}

func TestRoutineNotifyForwarderQueueFlushAndAck(t *testing.T) {
	t.Run("queues before handshake/upgrade, dedupes, replays, and respects ack", func(t *testing.T) {
		f := NewRoutineNotifyForwarder(nil)
		defer f.Close()
		ev := notify.RoutineEvent{Event: "report", TaskID: "task-1", Title: "Routine report", Body: "body"}
		if err := f.Send(context.Background(), ev); err != nil {
			t.Fatal(err)
		}
		// Duplicate identity is ignored.
		if err := f.Send(context.Background(), ev); err != nil {
			t.Fatal(err)
		}

		// Unsupported Hub receives nothing.
		old := newTestConn("old")
		f.SetSender(old.Send)
		time.Sleep(20 * time.Millisecond)
		if len(old.sent()) != 0 {
			t.Fatalf("unsupported hub received %d frames", len(old.sent()))
		}

		// Reconnect to upgraded Hub with write error first, then healthy Hub.
		f.SetSender(nil)
		f.SetSupported(true)
		dead := newTestConn("dead")
		dead.sendErr = errors.New("socket gone")
		f.SetSender(dead.Send)
		live := newTestConn("live")
		f.SetSender(live.Send)

		got := waitWritten(t, live, 1)
		time.Sleep(20 * time.Millisecond)
		if len(live.sent()) != 1 {
			t.Fatalf("got %d frames after dedupe/replay, want 1", len(live.sent()))
		}
		if msg := mustDecode[worker.RoutineNotify](t, got[0]); msg.EventID != "report:task-1" || msg.TaskID != "task-1" {
			t.Fatalf("msg = %+v", msg)
		}

		// Ack removes the item so subsequent reconnect does not replay it.
		f.HandleAck(mustFrame(t, "routine.notify.ack", worker.RoutineNotifyAck{EventID: "report:task-1"}))
		afterAck := newTestConn("after-ack")
		f.SetSender(nil)
		f.SetSender(afterAck.Send)
		time.Sleep(30 * time.Millisecond)
		if len(afterAck.sent()) != 0 {
			t.Fatalf("acked item replayed: %d frames", len(afterAck.sent()))
		}
	})

	t.Run("flushes queued items when current hub announces support", func(t *testing.T) {
		f := NewRoutineNotifyForwarder(nil)
		defer f.Close()
		_ = f.Send(context.Background(), notify.RoutineEvent{Event: "report", TaskID: "task-1"})
		conn := newTestConn("hub")
		f.SetSender(conn.Send)
		time.Sleep(20 * time.Millisecond)
		if len(conn.sent()) != 0 {
			t.Fatalf("unsupported hub sent %d frames", len(conn.sent()))
		}
		f.SetSupported(true)
		got := waitWritten(t, conn, 1)
		if msg := mustDecode[worker.RoutineNotify](t, got[0]); msg.TaskID != "task-1" {
			t.Fatalf("msg = %+v", msg)
		}
	})
}

func TestRoutineNotifyForwarderRetries(t *testing.T) {
	t.Run("retries unacknowledged on same connection and stops on ack", func(t *testing.T) {
		f := newRoutineNotifyForwarder(nil, 20*time.Millisecond)
		defer f.Close()
		f.SetSupported(true)
		conn := newTestConn("hub")
		f.SetSender(conn.Send)
		if err := f.Send(context.Background(), notify.RoutineEvent{Event: "report", TaskID: "task-1"}); err != nil {
			t.Fatal(err)
		}
		writes := waitWritten(t, conn, 2)
		if mustDecode[worker.RoutineNotify](t, writes[0]).EventID != mustDecode[worker.RoutineNotify](t, writes[1]).EventID {
			t.Fatal("retry changed event identity")
		}
		f.HandleAck(mustFrame(t, "routine.notify.ack", worker.RoutineNotifyAck{EventID: "report:task-1"}))
		time.Sleep(50 * time.Millisecond)
		count := len(conn.sent())
		time.Sleep(50 * time.Millisecond)
		if len(conn.sent()) != count {
			t.Fatal("acknowledged item kept retrying")
		}
	})

	t.Run("retries transient write error on same connection", func(t *testing.T) {
		f := newRoutineNotifyForwarder(nil, 20*time.Millisecond)
		defer f.Close()
		f.SetSupported(true)
		conn := newTestConn("hub")
		conn.onSend = func(call int, _ worker.Frame) error {
			if call == 1 {
				return errors.New("temporary timeout")
			}
			return nil
		}
		f.SetSender(conn.Send)
		if err := f.Send(context.Background(), notify.RoutineEvent{Event: "report", TaskID: "task-1", Title: "report"}); err != nil {
			t.Fatal(err)
		}
		waitFor(t, "retry after transient failure", func() bool { return conn.attempts() >= 2 })
		frames := waitWritten(t, conn, 1)
		f.HandleAck(mustFrame(t, "routine.notify.ack", worker.RoutineNotifyAck{
			EventID: mustDecode[worker.RoutineNotify](t, frames[0]).EventID,
		}))
	})
}

func TestRoutineNotifyForwarderBoundsAndValidation(t *testing.T) {
	f := NewRoutineNotifyForwarder(nil)
	defer f.Close()
	f.SetSupported(true)

	for _, bad := range []notify.RoutineEvent{
		{Event: "banner"},
		{Event: "report"},
	} {
		if err := f.Send(context.Background(), bad); err == nil {
			t.Fatalf("accepted malformed event %+v", bad)
		}
	}

	// Saturation drops the oldest items and keeps the newest.
	for i := 0; i < routineNotifyMaxItems+2; i++ {
		if err := f.Send(context.Background(), notify.RoutineEvent{Event: "report", TaskID: "task-" + strconv.Itoa(i)}); err != nil {
			t.Fatal(err)
		}
	}
	conn := newTestConn("hub")
	f.SetSender(conn.Send)
	written := waitWritten(t, conn, routineNotifyMaxItems)
	time.Sleep(20 * time.Millisecond)
	written = conn.sent()
	if len(written) != routineNotifyMaxItems {
		t.Fatalf("flushed %d items, want %d", len(written), routineNotifyMaxItems)
	}
	if first := mustDecode[worker.RoutineNotify](t, written[0]); first.TaskID != "task-2" {
		t.Fatalf("first = %q, want task-2 (oldest dropped)", first.TaskID)
	}
	if last := mustDecode[worker.RoutineNotify](t, written[len(written)-1]); last.TaskID != "task-"+strconv.Itoa(routineNotifyMaxItems+1) {
		t.Fatalf("last = %q", last.TaskID)
	}

	// Long CJK title/body truncated at valid UTF-8 rune boundaries.
	f2 := NewRoutineNotifyForwarder(nil)
	defer f2.Close()
	f2.SetSupported(true)
	longTitle := strings.Repeat("报", worker.MaxRoutineNotifyTitle+10)
	longBody := strings.Repeat("告", worker.MaxRoutineNotifyBody+10)
	if err := f2.Send(context.Background(), notify.RoutineEvent{
		Event: "report", TaskID: "task-1", Title: longTitle, Body: longBody,
	}); err != nil {
		t.Fatal(err)
	}
	conn2 := newTestConn("hub")
	f2.SetSender(conn2.Send)
	msg := mustDecode[worker.RoutineNotify](t, waitWritten(t, conn2, 1)[0])
	if len(msg.Title) > worker.MaxRoutineNotifyTitle || len(msg.Body) > worker.MaxRoutineNotifyBody ||
		!utf8.ValidString(msg.Title) || !utf8.ValidString(msg.Body) ||
		!strings.HasPrefix(longTitle, msg.Title) || !strings.HasPrefix(longBody, msg.Body) {
		t.Fatalf("bad truncation: title=%dB body=%dB", len(msg.Title), len(msg.Body))
	}
}

func TestRoutineNotifyForwarderNonBlockingAndStaleWrite(t *testing.T) {
	f := NewRoutineNotifyForwarder(nil)
	defer f.Close()
	f.SetSupported(true)

	started := make(chan struct{}, 1)
	release := make(chan struct{})
	var once sync.Once
	blocked := newTestConn("blocked")
	blocked.onSend = func(int, worker.Frame) error {
		once.Do(func() { started <- struct{}{} })
		<-release
		return nil
	}
	f.SetSender(blocked.Send)
	if err := f.Send(context.Background(), notify.RoutineEvent{Event: "report", TaskID: "task-1", Title: "stuck"}); err != nil {
		t.Fatal(err)
	}
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("blocked write never started")
	}

	// Send, HandleAck, and SetSender must not block behind the stuck write.
	assertQuick := func(what string, fn func()) {
		t.Helper()
		done := make(chan struct{})
		go func() { fn(); close(done) }()
		select {
		case <-done:
		case <-time.After(time.Second):
			t.Fatalf("%s blocked behind stuck write", what)
		}
	}
	assertQuick("Send", func() {
		_ = f.Send(context.Background(), notify.RoutineEvent{Event: "report", TaskID: "task-2", Title: "queued"})
	})
	assertQuick("HandleAck", func() {
		f.HandleAck(mustFrame(t, "routine.notify.ack", worker.RoutineNotifyAck{EventID: "report:task-2"}))
	})

	// Replacing sender while task-1 write is in flight replays task-1 on the new sender.
	live := newTestConn("live")
	assertQuick("SetSender", func() { f.SetSender(live.Send) })
	close(release)
	got := waitWritten(t, live, 1)
	if msg := mustDecode[worker.RoutineNotify](t, got[0]); msg.TaskID != "task-1" {
		t.Fatalf("replayed = %+v, want task-1", msg)
	}
}
