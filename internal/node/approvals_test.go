package node

import (
	"context"
	"errors"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/vuuihc/openkin/internal/remote/worker"
	"github.com/vuuihc/openkin/internal/store"
)

func approvalReq(requestID, turnID string) worker.ApprovalRequest {
	return worker.ApprovalRequest{
		RequestID: requestID, TurnID: turnID, Kind: "tool_use",
		Payload: []byte(`{"tool":"Bash","input":{"command":"ls"}}`), Agent: "claude-code",
	}
}

func setupApprovals(t *testing.T, warn func(string, ...any)) (*Approvals, *Turns, *fakeInbox, *testConn) {
	t.Helper()
	turns := NewTurns()
	inbox := newFakeInbox()
	approvals := &Approvals{Turns: turns, Engine: inbox, Poll: time.Millisecond, Warn: warn}
	conn := newTestConn("device-1")
	if _, err := turns.Open("turn-1", "task-1", conn, "studio"); err != nil {
		t.Fatal(err)
	}
	return approvals, turns, inbox, conn
}

func TestApprovalsRoundTripAndDuplicates(t *testing.T) {
	approvals, _, inbox, conn := setupApprovals(t, nil)
	if err := approvals.Route(context.Background(), conn, mustFrame(t, "approval.request", approvalReq("req-1", "turn-1"))); err != nil {
		t.Fatal(err)
	}
	asked := inbox.questions()
	if len(asked) != 1 || asked[0].TaskID != "task-1" || asked[0].ExecutionID != "turn-1" || asked[0].ExecutionAgent != "claude-code" {
		t.Fatalf("asked = %+v", asked)
	}
	if st := mustDecode[worker.ApprovalStatus](t, waitForKind(t, conn, "approval.status")); st.ApprovalID != "apr-1" || st.Error != "" {
		t.Fatalf("status = %+v", st)
	}

	// Duplicate request ID returns error status without opening a second row.
	if err := approvals.Route(context.Background(), conn, mustFrame(t, "approval.request", approvalReq("req-1", "turn-1"))); err != nil {
		t.Fatal(err)
	}
	statuses := framesOfKind(conn.sent(), "approval.status")
	if len(inbox.questions()) != 1 || len(statuses) != 2 || len(approvals.Pending()) != 1 ||
		!strings.Contains(mustDecode[worker.ApprovalStatus](t, statuses[1]).Error, "already open") {
		t.Fatalf("dup handling failed: statuses=%d pending=%v", len(statuses), approvals.Pending())
	}

	inbox.decision <- store.DecisionApproved
	if dec := mustDecode[worker.ApprovalDecision](t, waitForKind(t, conn, "approval.decision")); dec.RequestID != "req-1" || dec.Decision != worker.ApprovalApproved {
		t.Fatalf("decision = %+v", dec)
	}
}

func TestApprovalsRefusals(t *testing.T) {
	// Unknown turn returns ErrTurnUnknown to router without replying or asking inbox.
	approvals, turns, inbox, conn := setupApprovals(t, nil)
	if err := approvals.Route(context.Background(), conn, mustFrame(t, "approval.request", approvalReq("req-1", "turn-ghost"))); !errors.Is(err, ErrTurnUnknown) ||
		len(framesOfKind(conn.sent(), "approval.status")) != 0 || len(inbox.questions()) != 0 {
		t.Fatalf("unknown turn leaked status or question")
	}
	_ = turns

	for _, tc := range []struct {
		name, turnID, wantErr string
		refuse                error
		check                 func(*testing.T, worker.ApprovalStatus)
	}{
		{"wrong connection", "turn-2", "belongs to another connection", nil, nil},
		{"inbox refuses", "turn-1", "cannot request approval", errors.New("task status failed cannot request approval"), nil},
		{"long CJK refusal clipped cleanly", "turn-1", "", errors.New(strings.Repeat("拒", worker.MaxApprovalError)), func(t *testing.T, s worker.ApprovalStatus) {
			if err := s.Validate(); err != nil || !utf8.ValidString(s.Error) {
				t.Fatalf("invalid refusal status: %v %q", err, s.Error)
			}
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			a, tr, inb, mine := setupApprovals(t, nil)
			inb.refuse = tc.refuse
			other := newTestConn("device-2")
			_, _ = tr.Open("turn-2", "task-2", other, "studio")
			if err := a.Route(context.Background(), mine, mustFrame(t, "approval.request", approvalReq("req-x", tc.turnID))); err != nil {
				t.Fatal(err)
			}
			st := mustDecode[worker.ApprovalStatus](t, waitForKind(t, mine, "approval.status"))
			if st.RequestID != "req-x" || st.ApprovalID != "" || st.Error == "" ||
				(tc.wantErr != "" && !strings.Contains(st.Error, tc.wantErr)) ||
				len(framesOfKind(mine.sent(), "approval.decision")) != 0 || len(a.Pending()) != 0 {
				t.Fatalf("status = %+v", st)
			}
			if tc.check != nil {
				tc.check(t, st)
			}
		})
	}
}

func TestApprovalsDisconnectRetryAndMissingRow(t *testing.T) {
	// Abandon expires own connection's rows, spares replacements, and ignores late decisions.
	approvals, turns, inbox, old := setupApprovals(t, nil)
	replacement := newTestConn("device-1")
	_, _ = turns.Open("turn-2", "task-1", replacement, "studio")
	_ = approvals.Route(context.Background(), old, mustFrame(t, "approval.request", approvalReq("req-1", "turn-1")))
	_ = approvals.Route(context.Background(), replacement, mustFrame(t, "approval.request", approvalReq("req-2", "turn-2")))
	waitForKind(t, old, "approval.status")
	waitForKind(t, replacement, "approval.status")

	if settled := approvals.Abandon(old); !slices.Equal(settled, []string{"apr-1"}) || len(approvals.Pending()) != 1 {
		t.Fatalf("settled=%v pending=%v", settled, approvals.Pending())
	}
	if d, via := inbox.decided("apr-1"); d != store.DecisionExpired || via != "device_disconnected" {
		t.Fatalf("decided = (%q, %q)", d, via)
	}
	inbox.decision <- store.DecisionApproved
	time.Sleep(20 * time.Millisecond)
	if len(framesOfKind(old.sent(), "approval.decision")) != 0 {
		t.Fatal("dead question received decision")
	}

	// Failed status write settles row immediately.
	aErr, _, inbErr, cErr := setupApprovals(t, nil)
	cErr.sendErr = errors.New("socket closed")
	if err := aErr.Route(context.Background(), cErr, mustFrame(t, "approval.request", approvalReq("req-1", "turn-1"))); err == nil {
		t.Fatal("undeliverable status succeeded")
	}
	if d, via := inbErr.decided("apr-1"); d != store.DecisionExpired || via != "device_disconnected" || len(aErr.Pending()) != 0 {
		t.Fatalf("sendErr decided=(%q,%q) pending=%v", d, via, aErr.Pending())
	}

	// Wait failure retries, warns once, then delivers decision; dropped row sends refusal status.
	var mu sync.Mutex
	var warnings []string
	aWait, _, inbWait, cWait := setupApprovals(t, func(f string, _ ...any) {
		mu.Lock()
		warnings = append(warnings, f)
		mu.Unlock()
	})
	_ = aWait.Route(context.Background(), cWait, mustFrame(t, "approval.request", approvalReq("req-1", "turn-1")))
	waitForKind(t, cWait, "approval.status")
	inbWait.setWaitErr(errors.New("store unavailable"))
	waitFor(t, "wait retries", func() bool { inbWait.mu.Lock(); defer inbWait.mu.Unlock(); return inbWait.waits >= 3 })
	mu.Lock()
	nw := len(warnings)
	mu.Unlock()
	if nw != 1 {
		t.Fatalf("warned %d times, want 1", nw)
	}
	inbWait.setWaitErr(nil)
	inbWait.decision <- store.DecisionApproved
	if dec := mustDecode[worker.ApprovalDecision](t, waitForKind(t, cWait, "approval.decision")); dec.Decision != store.DecisionApproved {
		t.Fatalf("decision = %+v", dec)
	}

	aDrop, _, inbDrop, cDrop := setupApprovals(t, nil)
	_ = aDrop.Route(context.Background(), cDrop, mustFrame(t, "approval.request", approvalReq("req-1", "turn-1")))
	waitForKind(t, cDrop, "approval.status")
	inbDrop.drop("apr-1")
	inbDrop.setWaitErr(errors.New("no such approval"))
	waitFor(t, "refusal status", func() bool { return len(framesOfKind(cDrop.sent(), "approval.status")) >= 2 })
	if ref := mustDecode[worker.ApprovalStatus](t, framesOfKind(cDrop.sent(), "approval.status")[1]); ref.RequestID != "req-1" || ref.Error == "" {
		t.Fatalf("refusal = %+v", ref)
	}
}
