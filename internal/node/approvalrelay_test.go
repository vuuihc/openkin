package node

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/remote/worker"
	"github.com/vuuihc/openkin/internal/task"
)

func askApproval(executionID string) task.CreateApprovalRequest {
	return task.CreateApprovalRequest{
		TaskID:         "task-1",
		Kind:           "tool_use",
		Payload:        []byte(`{"tool":"Bash"}`),
		ExecutionID:    executionID,
		ExecutionAgent: "claude-code",
	}
}

func TestApprovalRelayRoundTripAndRefusal(t *testing.T) {
	conn := newTestConn("hub")
	relay := &ApprovalRelay{}
	relay.SetSender(conn.Send)

	type result struct {
		id  string
		err error
	}
	asked := make(chan result, 1)
	go func() {
		id, err := relay.Ask(context.Background(), askApproval("turn-1"))
		asked <- result{id, err}
	}()

	req := mustDecode[worker.ApprovalRequest](t, waitForKind(t, conn, "approval.request"))
	if req.TurnID != "turn-1" || req.Agent != "claude-code" || req.RequestID == "" {
		t.Fatalf("request = %+v", req)
	}
	if err := relay.Handle(context.Background(), mustFrame(t, "approval.status", worker.ApprovalStatus{
		RequestID: req.RequestID, ApprovalID: "apr-1",
	})); err != nil {
		t.Fatal(err)
	}
	if got := <-asked; got.err != nil || got.id != "apr-1" {
		t.Fatalf("ask = (%q, %v)", got.id, got.err)
	}

	waited := make(chan result, 1)
	go func() {
		dec, err := relay.Decision(context.Background(), "apr-1")
		waited <- result{dec, err}
	}()
	if err := relay.Handle(context.Background(), mustFrame(t, "approval.decision", worker.ApprovalDecision{
		RequestID: req.RequestID, Decision: worker.ApprovalDenied,
	})); err != nil {
		t.Fatal(err)
	}
	if got := <-waited; got.err != nil || got.id != worker.ApprovalDenied || relay.Pending() != 0 {
		t.Fatalf("decision=(%q,%v) pending=%d", got.id, got.err, relay.Pending())
	}

	// Refused status fails Ask with hub's reason.
	askedErr := make(chan error, 1)
	go func() {
		_, err := relay.Ask(context.Background(), askApproval("turn-1"))
		askedErr <- err
	}()
	waitFor(t, "second request", func() bool { return len(framesOfKind(conn.sent(), "approval.request")) == 2 })
	req2 := mustDecode[worker.ApprovalRequest](t, framesOfKind(conn.sent(), "approval.request")[1])
	_ = relay.Handle(context.Background(), mustFrame(t, "approval.status", worker.ApprovalStatus{
		RequestID: req2.RequestID, Error: "this hub is not running that turn",
	}))
	if err := <-askedErr; err == nil || !strings.Contains(err.Error(), "not running that turn") || relay.Pending() != 0 {
		t.Fatalf("refused err=%v pending=%d", err, relay.Pending())
	}
}

func TestApprovalRelayConnectionDrop(t *testing.T) {
	for _, at := range []string{"asking", "waiting"} {
		t.Run(at, func(t *testing.T) {
			conn := newTestConn("hub")
			relay := &ApprovalRelay{}
			relay.SetSender(conn.Send)

			failed := make(chan error, 1)
			go func() {
				id, err := relay.Ask(context.Background(), askApproval("turn-1"))
				if err != nil {
					failed <- err
					return
				}
				_, err = relay.Decision(context.Background(), id)
				failed <- err
			}()
			req := mustDecode[worker.ApprovalRequest](t, waitForKind(t, conn, "approval.request"))
			if at == "waiting" {
				_ = relay.Handle(context.Background(), mustFrame(t, "approval.status", worker.ApprovalStatus{
					RequestID: req.RequestID, ApprovalID: "apr-1",
				}))
				waitFor(t, "pending question", func() bool { return relay.Pending() == 1 })
			}
			relay.SetSender(nil)

			select {
			case err := <-failed:
				if err == nil || relay.Pending() != 0 {
					t.Fatalf("err=%v pending=%d", err, relay.Pending())
				}
			case <-time.After(2 * time.Second):
				t.Fatal("question hung after connection drop")
			}
		})
	}
}

func TestApprovalRelayBoundsAndOwnership(t *testing.T) {
	executor := &Executor{}
	relay := &ApprovalRelay{Executor: executor}
	if relay.Owns("turn-local") || relay.Owns("") {
		t.Fatal("untracked execution claimed")
	}
	if err := executor.track(&execution{turnID: "turn-dispatched"}); err != nil {
		t.Fatal(err)
	}
	if !relay.Owns("turn-dispatched") {
		t.Fatal("dispatched turn not recognized")
	}

	// Unknown request frames rejected.
	if err := relay.Handle(context.Background(), mustFrame(t, "approval.status", worker.ApprovalStatus{RequestID: "ghost", ApprovalID: "apr"})); err == nil {
		t.Fatal("unknown status accepted")
	}
	if err := relay.Handle(context.Background(), mustFrame(t, "approval.decision", worker.ApprovalDecision{RequestID: "ghost", Decision: worker.ApprovalExpired})); err == nil {
		t.Fatal("unknown decision accepted")
	}

	// Oversized payload and open-question cap refused before sending.
	conn := newTestConn("hub")
	relay.SetSender(conn.Send)
	big := askApproval("turn-1")
	big.Payload = json.RawMessage(`{"content":"` + strings.Repeat("x", worker.MaxApprovalPayload) + `"}`)
	if _, err := relay.Ask(context.Background(), big); err == nil {
		t.Fatal("oversized payload sent")
	}

	relay.mu.Lock()
	relay.waiters = make(map[string]*approvalWaiter, maxOpenQuestions)
	for i := 0; i < maxOpenQuestions; i++ {
		relay.waiters[strings.Repeat("a", 4)+string(rune('0'+i%10))+string(rune('a'+i/10))] = &approvalWaiter{}
	}
	relay.mu.Unlock()
	if _, err := relay.Ask(context.Background(), askApproval("turn-1")); err == nil {
		t.Fatal("cap exceeded")
	}
	if len(conn.sent()) != 0 {
		t.Fatalf("unexpected frames sent: %+v", conn.sent())
	}
}
