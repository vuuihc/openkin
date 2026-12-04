package node

import (
	"context"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/remote/worker"
)

func TestSendDoesNotWaitForeverForWriteTurn(t *testing.T) {
	sender := &conn{deviceID: "device-1", write: make(chan struct{}, 1)}
	sender.write <- struct{}{}
	t.Cleanup(func() { <-sender.write })

	frame := mustFrame(t, "turn.event", worker.TurnEvent{TurnID: "turn-1", Seq: 1, Event: testEvent(t, "message")})

	short, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	start := time.Now()
	if err := sender.Send(short, frame); err == nil || time.Since(start) > 2*time.Second {
		t.Fatalf("short deadline Send err=%v elapsed=%s", err, time.Since(start))
	}

	saved := sendTimeout
	sendTimeout = 200 * time.Millisecond
	defer func() { sendTimeout = saved }()
	start = time.Now()
	if err := sender.Send(context.Background(), frame); err == nil || time.Since(start) > 2*time.Second {
		t.Fatalf("default timeout Send err=%v elapsed=%s", err, time.Since(start))
	}
}
