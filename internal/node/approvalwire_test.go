package node

import (
	"context"
	"sync"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/remote/worker"
	"github.com/vuuihc/openkin/internal/store"
)

type approvalWire struct {
	turns     *Turns
	approvals *Approvals
	relay     *ApprovalRelay
	conn      *testConn

	mu       sync.Mutex
	handled  []string
	problems []error
}

func newApprovalWire(t *testing.T, inbox ApprovalAuthority) *approvalWire {
	t.Helper()
	turns := NewTurns()
	conn := newTestConn("device-1")
	w := &approvalWire{
		turns:     turns,
		approvals: &Approvals{Turns: turns, Engine: inbox, Poll: time.Millisecond},
		relay:     &ApprovalRelay{Executor: &Executor{}},
		conn:      conn,
	}
	if _, err := turns.Open("turn-1", "task-1", conn, "studio"); err != nil {
		t.Fatal(err)
	}
	if err := w.relay.Executor.track(&execution{turnID: "turn-1"}); err != nil {
		t.Fatal(err)
	}

	done := make(chan struct{})
	t.Cleanup(func() { close(done) })
	go func() {
		for seen := 0; ; {
			for frames := w.conn.sent(); seen < len(frames); seen++ {
				err := w.relay.Handle(context.Background(), frames[seen])
				w.mu.Lock()
				if err != nil {
					w.problems = append(w.problems, err)
				} else {
					w.handled = append(w.handled, frames[seen].Kind)
				}
				w.mu.Unlock()
			}
			select {
			case <-done:
				return
			case <-time.After(time.Millisecond):
			}
		}
	}()

	w.relay.SetSender(func(ctx context.Context, frame worker.Frame) error {
		if frame.Kind == "approval.request" {
			return w.approvals.Route(ctx, conn, frame)
		}
		return turns.RouteFrame(ctx, conn, frame)
	})
	return w
}

func TestApprovalWireEndToEnd(t *testing.T) {
	for _, earlyDecision := range []bool{false, true} {
		name := "wait then decide"
		wantDecision := store.DecisionApproved
		if earlyDecision {
			name = "decide before wait"
			wantDecision = store.DecisionDenied
		}
		t.Run(name, func(t *testing.T) {
			inbox := newFakeInbox()
			w := newApprovalWire(t, inbox)

			type askRes struct {
				id  string
				err error
			}
			asked := make(chan askRes, 1)
			go func() {
				id, err := w.relay.Ask(context.Background(), askApproval("turn-1"))
				asked <- askRes{id, err}
			}()
			waitFor(t, "hub question", func() bool { return len(inbox.questions()) > 0 })
			got := <-asked
			if got.err != nil || got.id != "apr-1" || !w.relay.Waiting(got.id) {
				t.Fatalf("ask=(%q,%v) waiting=%v", got.id, got.err, w.relay.Waiting(got.id))
			}

			inbox.decision <- wantDecision
			if earlyDecision {
				waitFor(t, "approval.decision handled", func() bool {
					w.mu.Lock()
					defer w.mu.Unlock()
					for _, k := range w.handled {
						if k == "approval.decision" {
							return true
						}
					}
					return false
				})
			}

			dec, err := w.relay.Decision(context.Background(), got.id)
			if err != nil || dec != wantDecision || w.relay.Pending() != 0 {
				t.Fatalf("decision=(%q,%v) pending=%d", dec, err, w.relay.Pending())
			}
			if again, err := w.relay.Decision(context.Background(), got.id); again != dec || err != nil {
				t.Fatalf("repeat decision=(%q,%v)", again, err)
			}
			w.mu.Lock()
			defer w.mu.Unlock()
			if len(w.problems) != 0 {
				t.Fatalf("problems = %v", w.problems)
			}
		})
	}
}
