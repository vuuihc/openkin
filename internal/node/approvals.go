package node

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/vuuihc/openkin/internal/remote/worker"
	"github.com/vuuihc/openkin/internal/store"
	"github.com/vuuihc/openkin/internal/task"
)

// ApprovalAuthority is the approval inbox this Hub asks its people through.
type ApprovalAuthority interface {
	// RequestApproval records a pending question and puts it in the console.
	RequestApproval(ctx context.Context, req task.CreateApprovalRequest) (store.Approval, error)
	// WaitApproval returns when the question is answered or expires.
	WaitApproval(ctx context.Context, id string, timeout time.Duration) (store.Approval, error)
	// GetApproval reads one question back, decided or not.
	GetApproval(ctx context.Context, id string) (store.Approval, error)
	// Decide records an outcome nobody chose.
	Decide(ctx context.Context, id, decision, via string) (store.Approval, error)
}

// Approvals is the Hub's half of a cross-device approval: the questions a device is blocked on, and the answers it is owed.
type Approvals struct {
	// Turns is the registry that says which connection owns a turn.
	Turns  *Turns
	Engine ApprovalAuthority
	// Warn receives problems that have nowhere else to go. Nil means quiet.
	Warn func(format string, args ...any)
	// Poll is how long one wait for a decision lasts.
	Poll time.Duration

	mu      sync.Mutex
	pending map[string]*pendingApproval
}

// DefaultApprovalPoll is the length of one wait for a person to decide.
const DefaultApprovalPoll = 30 * time.Second

const maxOpenApprovals = 512

const approvalRetryDelay = time.Second

// pendingApproval is one question a device is blocked on.
type pendingApproval struct {
	requestID string
	approval  string
	sender    Sender
	// cancel ends this entry's wait when the connection goes away, so the
	// goroutine does not sit on a socket that can no longer carry the answer.
	cancel context.CancelFunc
}

func (a *Approvals) warn(format string, args ...any) {
	if a.Warn != nil {
		a.Warn(format, args...)
	}
}

func (a *Approvals) poll() time.Duration {
	if a.Poll > 0 {
		return a.Poll
	}
	return DefaultApprovalPoll
}

// Route handles one frame from a device.
func (a *Approvals) Route(ctx context.Context, sender Sender, frame worker.Frame) error {
	switch frame.Kind {
	case "approval.request":
		request, err := Decode[worker.ApprovalRequest](frame)
		if err != nil {
			return err
		}
		if err := request.Validate(); err != nil {
			return a.refuseIfAskable(ctx, sender, request.RequestID, err)
		}
		return a.ask(ctx, sender, request)
	default:
		return fmt.Errorf("unhandled frame kind %q", frame.Kind)
	}
}

// ask turns a device's question into a pending approval, and starts waiting for
// the answer that will be sent back to it.
func (a *Approvals) ask(ctx context.Context, sender Sender, request worker.ApprovalRequest) error {
	if a.Engine == nil {
		return a.refuseIfAskable(ctx, sender, request.RequestID, errors.New("this hub has no approval inbox"))
	}
	item, err := a.turn(sender, request.TurnID)
	if err != nil {
		if errors.Is(err, ErrTurnUnknown) {
			return err
		}
		return a.refuseIfAskable(ctx, sender, request.RequestID, err)
	}

	waitCtx, cancel := context.WithCancel(context.WithoutCancel(ctx))
	entry := &pendingApproval{
		requestID: request.RequestID,
		sender:    sender,
		cancel:    cancel,
	}
	a.mu.Lock()
	if a.pending == nil {
		a.pending = make(map[string]*pendingApproval)
	}
	_, duplicate := a.pending[request.RequestID]
	full := !duplicate && len(a.pending) >= maxOpenApprovals
	if !duplicate && !full {
		a.pending[request.RequestID] = entry
	}
	a.mu.Unlock()
	switch {
	case duplicate:
		cancel()
		return a.refuseIfAskable(ctx, sender, request.RequestID,
			fmt.Errorf("approval request %s is already open", request.RequestID))
	case full:
		cancel()
		return a.refuseIfAskable(ctx, sender, request.RequestID,
			fmt.Errorf("this hub already has %d questions open", maxOpenApprovals))
	}

	approval, err := a.Engine.RequestApproval(ctx, task.CreateApprovalRequest{
		TaskID:         item.taskID,
		Kind:           approvalKind(request.Kind),
		Payload:        request.Payload,
		ExecutionID:    request.TurnID,
		ExecutionAgent: request.Agent,
		ExecutionStep:  request.Step,
		ExecutionModel: request.Model,
	})
	if err != nil {
		a.forget(entry)
		cancel()
		a.refuse(ctx, sender, request.RequestID, err)
		return nil
	}

	a.mu.Lock()
	gone := a.pending[request.RequestID] != entry
	if !gone {
		entry.approval = approval.ID
	}
	a.mu.Unlock()
	if gone {
		cancel()
		a.settle(approval.ID)
		return nil
	}

	if err := a.status(ctx, sender, worker.ApprovalStatus{
		RequestID:  request.RequestID,
		ApprovalID: approval.ID,
	}); err != nil {
		a.forget(entry)
		cancel()
		a.settle(approval.ID)
		return fmt.Errorf("answer approval request %s: %w", request.RequestID, err)
	}
	go a.await(waitCtx, entry)
	return nil
}

func (a *Approvals) await(ctx context.Context, entry *pendingApproval) {
	defer a.forget(entry)
	var warned string
	warnOnce := func(format string, args ...any) {
		message := fmt.Sprintf(format, args...)
		if message == warned {
			return
		}
		warned = message
		a.warn("%s", message)
	}
	for {
		if ctx.Err() != nil {
			// The connection ended. Abandon settles the row.
			return
		}
		approval, err := a.Engine.WaitApproval(ctx, entry.approval, a.poll())
		if err != nil {
			if ctx.Err() != nil {
				return
			}
			read, readErr := a.Engine.GetApproval(ctx, entry.approval)
			switch {
			case readErr == nil:
				warnOnce("approval %s: waiting for a decision: %v", entry.approval, err)
				approval = read
			case errors.Is(readErr, store.ErrNotFound):
				a.refuse(ctx, entry.sender, entry.requestID,
					errors.New("the question this request opened is no longer on the hub"))
				return
			default:
				warnOnce("approval %s: the wait failed (%v) and reading it back failed too: %v",
					entry.approval, err, readErr)
				if !sleepCtx(ctx, approvalRetryDelay) {
					return
				}
				continue
			}
			if approval.Decision == store.DecisionPending {
				if !sleepCtx(ctx, approvalRetryDelay) {
					return
				}
				continue
			}
		} else if approval.Decision == store.DecisionPending {
			// Nobody has decided yet. The wait is a long poll, not a deadline: the
			// question is open until a person answers it or its TTL runs out.
			continue
		}
		if !a.stillOpen(entry) {
			return
		}
		if err := a.decide(ctx, entry, approval.Decision); err != nil {
			a.warn("approval %s: %v", entry.approval, err)
		}
		return
	}
}

// sleepCtx waits, and reports whether the wait finished rather than being
// cancelled.
func sleepCtx(ctx context.Context, d time.Duration) bool {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}

// stillOpen reports whether a question is still the one registered for its
// request, and therefore still worth answering.
func (a *Approvals) stillOpen(entry *pendingApproval) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.pending[entry.requestID] == entry
}

// turn finds the turn a request is about, and checks this connection owns it.
func (a *Approvals) turn(sender Sender, turnID string) (*turn, error) {
	if a.Turns == nil {
		return nil, errors.New("this hub has no turns")
	}
	if sender == nil {
		return nil, errors.New("no connection")
	}
	return a.Turns.owned(sender, turnID)
}

// status tells a device whether its request became a question.
func (a *Approvals) status(ctx context.Context, sender Sender, status worker.ApprovalStatus) error {
	if sender == nil {
		// Nothing to send on. Refusals are best effort by design, and the caller
		// that produced this one is the "no connection" case itself.
		return errors.New("no connection")
	}
	frame, err := worker.NewFrame("approval.status", status)
	if err != nil {
		return err
	}
	writeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), approvalWriteTimeout)
	defer cancel()
	return sender.Send(writeCtx, frame)
}

func (a *Approvals) refuse(ctx context.Context, sender Sender, requestID string, cause error) {
	message := truncateRunes(strings.TrimSpace(cause.Error()), worker.MaxApprovalError)
	if err := a.status(ctx, sender, worker.ApprovalStatus{RequestID: requestID, Error: message}); err != nil {
		a.warn("refuse approval request %s: %v", requestID, err)
	}
}

func (a *Approvals) refuseIfAskable(ctx context.Context, sender Sender, requestID string, cause error) error {
	id := strings.TrimSpace(requestID)
	if id == "" || len(id) > worker.MaxApprovalID {
		return cause
	}
	a.refuse(ctx, sender, id, cause)
	return nil
}

func truncateRunes(value string, limit int) string {
	if len(value) <= limit {
		return value
	}
	cut := value[:limit]
	for len(cut) > 0 {
		r, size := utf8.DecodeLastRuneInString(cut)
		if r != utf8.RuneError || size > 1 {
			break
		}
		cut = cut[:len(cut)-1]
	}
	return cut
}

// decide sends the answer to the machine that asked the question.
func (a *Approvals) decide(ctx context.Context, entry *pendingApproval, decision string) error {
	frame, err := worker.NewFrame("approval.decision", worker.ApprovalDecision{
		RequestID: entry.requestID,
		Decision:  decision,
	})
	if err != nil {
		return err
	}
	writeCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), approvalWriteTimeout)
	defer cancel()
	if err := entry.sender.Send(writeCtx, frame); err != nil {
		return fmt.Errorf("send decision: %w", err)
	}
	return nil
}

// Abandon settles every question asked on a connection that has ended.
func (a *Approvals) Abandon(sender Sender) []string {
	if sender == nil {
		return nil
	}
	deviceID, gen := sender.DeviceID(), sender.Generation()
	a.mu.Lock()
	var doomed []*pendingApproval
	for _, entry := range a.pending {
		if entry.sender == nil || entry.sender.DeviceID() != deviceID || entry.sender.Generation() != gen {
			continue
		}
		doomed = append(doomed, entry)
	}
	a.mu.Unlock()

	settled := make([]string, 0, len(doomed))
	for _, entry := range doomed {
		// Stop waiting first: the decision this writes is the row's last word, and
		// a waiter that is still polling would race it.
		a.forget(entry)
		entry.cancel()
		if entry.approval == "" {
			// A request whose row is still being created. ask notices that its entry
			// is gone and settles the row itself, so there is nothing to decide here.
			continue
		}
		a.settle(entry.approval)
		settled = append(settled, entry.approval)
	}
	return settled
}

func (a *Approvals) settle(approvalID string) {
	ctx, cancel := context.WithTimeout(context.Background(), approvalWriteTimeout)
	defer cancel()
	if _, err := a.Engine.Decide(ctx, approvalID, store.DecisionExpired, "device_disconnected"); err != nil &&
		!errors.Is(err, task.ErrAlreadyDecided) {
		a.warn("approval %s: settle after disconnect: %v", approvalID, err)
	}
}

// Pending lists the approvals devices are blocked on, for diagnostics.
func (a *Approvals) Pending() []string {
	a.mu.Lock()
	defer a.mu.Unlock()
	out := make([]string, 0, len(a.pending))
	for _, entry := range a.pending {
		out = append(out, entry.approval)
	}
	return out
}

// forget removes an entry, if it is still the one registered under its request.
func (a *Approvals) forget(entry *pendingApproval) {
	a.mu.Lock()
	if a.pending[entry.requestID] == entry {
		delete(a.pending, entry.requestID)
	}
	a.mu.Unlock()
}

// approvalWriteTimeout bounds one frame sent to a device waiting on an answer.
const approvalWriteTimeout = 10 * time.Second

// approvalKind is what to call the question in the console. An agent that does
// not say gets the same default a local one does.
func approvalKind(kind string) string {
	if trimmed := strings.TrimSpace(kind); trimmed != "" {
		return trimmed
	}
	return "tool_use"
}
