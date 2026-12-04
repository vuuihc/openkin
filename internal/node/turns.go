package node

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"github.com/vuuihc/openkin/internal/adapter"
	"github.com/vuuihc/openkin/internal/remote/worker"
)

// Default bounds on a remote turn.
const (
	// DefaultStartTimeout is how long a turn may sit dispatched with no word from the device before the Hub concludes it never started.
	DefaultStartTimeout = 30 * time.Second
	// DefaultPushGrace is how long the reason for a stalled turn waits for room in a reader's buffer before the turn is closed without it.
	DefaultPushGrace = 30 * time.Second
	// DefaultReconnectGrace is how long a turn may outlive the connection it was dispatched on while its device reconnects.
	DefaultReconnectGrace = 5 * time.Minute
	// cancelTimeout bounds one "stop that turn" write.
	cancelTimeout = 10 * time.Second
)

// Turns tracks the turns this Hub has dispatched and not yet seen finish.
type Turns struct {
	// StartTimeout and PushGrace bound the two ways a remote turn can go quiet.
	StartTimeout time.Duration
	PushGrace    time.Duration
	// ReconnectGrace is how long a turn survives the end of the connection it was dispatched on.
	ReconnectGrace time.Duration
	// Warn receives problems that have nowhere else to go. Nil means quiet.
	Warn               func(format string, args ...any)
	afterStartDeadline func(item *turn)

	mu   sync.Mutex
	byID map[string]*turn
}

func (t *Turns) warn(format string, args ...any) {
	if t.Warn != nil {
		t.Warn(format, args...)
	}
}

// ErrTurnUnknown means a frame arrived for a turn this Hub is not running: a duplicate sent after a reconnect, or a device sending rubbish.
var ErrTurnUnknown = errors.New("unknown turn")

type turn struct {
	id       string
	deviceID string
	taskID   string
	// deviceLabel is what to call that device in a message a person reads. It
	// falls back to the id, which is all a device that never said its name has.
	deviceLabel string

	sender Sender

	orphaned bool
	// graceTimer is the deadline armed by Abandon and stopped by Adopt or
	// close. Guarded by Turns.mu.
	graceTimer *time.Timer
	failing    bool

	events chan adapter.Event

	// highest is the last local_seq accepted. A reconnecting Node resends from
	// where it thinks it left off, so duplicates are expected and dropped.
	highest int

	senders sync.WaitGroup

	// startTimer fails the turn if the device never says it began. Cleared by
	// the first word from the device.
	startTimer *time.Timer

	answered bool

	closeOnce sync.Once
	ended     chan struct{}
	// closed is guarded by Turns.mu. It is what a delivery checks before it
	// counts itself, so no sender can start after the close has begun waiting.
	closed     bool
	overflowed bool
}

func NewTurns() *Turns {
	return &Turns{
		StartTimeout: DefaultStartTimeout,
		PushGrace:    DefaultPushGrace,
		byID:         make(map[string]*turn),
	}
}

func (t *Turns) startTimeout() time.Duration {
	if t.StartTimeout > 0 {
		return t.StartTimeout
	}
	return DefaultStartTimeout
}

func (t *Turns) pushGrace() time.Duration {
	if t.PushGrace > 0 {
		return t.PushGrace
	}
	return DefaultPushGrace
}

func (t *Turns) reconnectGrace() time.Duration {
	if t.ReconnectGrace > 0 {
		return t.ReconnectGrace
	}
	return DefaultReconnectGrace
}

// Open registers a turn on the connection that is dispatching it, and returns the handle the engine will read.
func (t *Turns) Open(turnID, taskID string, sender Sender, deviceLabel string) (*Handle, error) {
	if strings.TrimSpace(turnID) == "" || sender == nil {
		return nil, errors.New("turn id and connection are required")
	}
	if strings.TrimSpace(taskID) == "" {
		return nil, errors.New("turn has no task")
	}
	if strings.TrimSpace(sender.DeviceID()) == "" {
		return nil, errors.New("turn has no device")
	}
	item := &turn{
		id:          turnID,
		deviceID:    sender.DeviceID(),
		taskID:      taskID,
		deviceLabel: deviceLabel,
		sender:      sender,
		events:      make(chan adapter.Event, 64),
		ended:       make(chan struct{}),
	}

	t.mu.Lock()
	if _, exists := t.byID[turnID]; exists {
		t.mu.Unlock()
		return nil, fmt.Errorf("turn %s is already running", turnID)
	}
	t.byID[turnID] = item
	item.startTimer = time.AfterFunc(t.startTimeout(), func() {
		t.failIfOpen(item, fmt.Sprintf("device %s did not start the turn", item.name()))
	})
	t.mu.Unlock()
	return &Handle{turns: t, turn: item}, nil
}

// name is the device as a person would recognize it.
func (item *turn) name() string {
	if strings.TrimSpace(item.deviceLabel) != "" {
		return item.deviceLabel
	}
	return item.deviceID
}

// Started records that the device has taken a dispatch and is about to run it.
func (t *Turns) Started(sender Sender, started worker.TurnStarted) error {
	item, err := t.owned(sender, started.TurnID)
	if err != nil {
		return err
	}
	t.mu.Lock()
	if item.closed || item.failing {
		t.mu.Unlock()
		return fmt.Errorf("%w: %s was given up on before the device answered", ErrTurnUnknown, started.TurnID)
	}
	if item.answered {
		t.mu.Unlock()
		return nil
	}
	item.answered = true
	if item.startTimer != nil {
		item.startTimer.Stop()
		item.startTimer = nil
	}
	t.mu.Unlock()
	return nil
}

// owned finds a turn this connection is allowed to speak for.
func (t *Turns) owned(sender Sender, turnID string) (*turn, error) {
	if sender == nil {
		return nil, errors.New("no connection")
	}
	t.mu.Lock()
	item, ok := t.byID[turnID]
	if !ok {
		t.mu.Unlock()
		return nil, fmt.Errorf("%w: %s", ErrTurnUnknown, turnID)
	}
	if item.deviceID != sender.DeviceID() || item.sender == nil || item.sender.Generation() != sender.Generation() {
		t.mu.Unlock()
		return nil, fmt.Errorf("turn %s belongs to another connection", turnID)
	}
	t.mu.Unlock()
	return item, nil
}

// Deliver hands one event from a device to the turn that is waiting for it.
func (t *Turns) Deliver(sender Sender, event worker.TurnEvent) error {
	decoded, err := decodeEvent(event.Event)
	if err != nil {
		if item, ownErr := t.owned(sender, event.TurnID); ownErr == nil {
			t.fail(item, fmt.Sprintf("device sent an unreadable turn event: %v", err))
		}
		return err
	}

	item, err := t.owned(sender, event.TurnID)
	if err != nil {
		return err
	}
	t.mu.Lock()
	if event.Seq <= item.highest {
		// A resend after a reconnect. Dropping it is the whole reason the
		// sequence number is on the wire.
		t.mu.Unlock()
		return nil
	}
	if event.Seq != item.highest+1 {
		t.mu.Unlock()
		t.fail(item, fmt.Sprintf("device skipped turn events %d..%d", item.highest+1, event.Seq-1))
		return fmt.Errorf("turn %s skipped from %d to %d", event.TurnID, item.highest, event.Seq)
	}
	item.highest = event.Seq
	t.mu.Unlock()

	t.push(item, decoded)
	return nil
}

// Finish records how a device says a turn ended.
func (t *Turns) Finish(sender Sender, finish worker.TurnFinish) error {
	item, err := t.owned(sender, finish.TurnID)
	if err != nil {
		return err
	}

	switch finish.Status {
	case worker.TurnOK, worker.TurnCanceled:
		// The events already carry the outcome; the engine reads the terminal
		// one out of the transcript and does not need to be told twice.
		t.close(item)
	case worker.TurnError:
		message := strings.TrimSpace(finish.Error)
		if message == "" {
			message = "the device reported a failed turn"
		}
		t.fail(item, message)
	}
	return nil
}

// Abandon marks every turn that was dispatched on a connection that has ended as orphaned, and gives its device ReconnectGrace to claim it...
func (t *Turns) Abandon(sender Sender) []string {
	if sender == nil {
		return nil
	}
	deviceID, gen := sender.DeviceID(), sender.Generation()
	t.mu.Lock()
	abandoned := make([]string, 0)
	for _, item := range t.byID {
		if item.deviceID != deviceID || item.closed || item.orphaned {
			continue
		}
		if item.sender == nil || item.sender.Generation() != gen {
			continue
		}
		item.orphaned = true
		item.graceTimer = time.AfterFunc(t.reconnectGrace(), func() {
			t.failIfOrphaned(item, fmt.Sprintf("device %s disconnected mid-turn", item.name()))
		})
		abandoned = append(abandoned, item.id)
	}
	t.mu.Unlock()
	return abandoned
}

// Adopt hands the turns a reconnected device still holds to its new connection, and fails the ones it used to hold but no longer lists.
func (t *Turns) Adopt(sender Sender, turnIDs []string) (adopted, unknown []string) {
	if sender == nil {
		return nil, nil
	}
	want := make(map[string]bool, len(turnIDs))
	for _, id := range turnIDs {
		if strings.TrimSpace(id) != "" {
			want[id] = true
		}
	}

	var doomed []*turn
	t.mu.Lock()
	adopted = make([]string, 0, len(want))
	unknown = make([]string, 0)
	for id := range want {
		item, ok := t.byID[id]
		if !ok || item.closed || item.failing || item.deviceID != sender.DeviceID() {
			unknown = append(unknown, id)
			continue
		}
		if item.sender == nil || item.sender.Generation() != sender.Generation() {
			item.sender = sender
		}
		if item.orphaned {
			item.orphaned = false
			if item.graceTimer != nil {
				item.graceTimer.Stop()
				item.graceTimer = nil
			}
		}
		item.answered = true
		if item.startTimer != nil {
			item.startTimer.Stop()
			item.startTimer = nil
		}
		adopted = append(adopted, id)
	}
	for _, item := range t.byID {
		if item.closed || item.deviceID != sender.DeviceID() || !item.orphaned || want[item.id] {
			continue
		}
		// Still bound to the dead connection and not claimed by this one: the
		// machine reconnected without it, so there is no run left to report.
		doomed = append(doomed, item)
	}
	t.mu.Unlock()

	for _, item := range doomed {
		t.fail(item, fmt.Sprintf("device %s disconnected mid-turn", item.name()))
	}
	return adopted, unknown
}

func (t *Turns) failIfOrphaned(item *turn, message string) {
	t.mu.Lock()
	if item.closed || !item.orphaned || item.failing {
		t.mu.Unlock()
		return
	}
	item.orphaned = false
	item.failing = true
	item.graceTimer = nil
	t.mu.Unlock()
	t.fail(item, message)
}

// Running reports the turns in flight, for one device or for all of them.
func (t *Turns) Running(deviceID string) []string {
	t.mu.Lock()
	defer t.mu.Unlock()
	var ids []string
	for id, item := range t.byID {
		if deviceID == "" || item.deviceID == deviceID {
			ids = append(ids, id)
		}
	}
	return ids
}

func (t *Turns) fail(item *turn, message string) {
	t.mu.Lock()
	item.failing = true
	t.mu.Unlock()
	t.push(item, errorEvent(message))
	t.close(item)
}

func (t *Turns) failIfOpen(item *turn, message string) {
	t.mu.Lock()
	if item.closed || item.answered || item.orphaned || item.failing {
		t.mu.Unlock()
		return
	}
	item.answered = true
	item.failing = true
	after := t.afterStartDeadline
	t.mu.Unlock()
	if after != nil {
		after(item)
	}
	t.fail(item, message)
}

// errorEvent is the transcript's record of a turn the Hub gave up on.
func errorEvent(message string) adapter.Event {
	payload, err := json.Marshal(map[string]string{"message": message})
	if err != nil {
		payload = []byte(`{"message":"turn failed"}`)
	}
	return adapter.Event{Type: "error", Payload: payload}
}

func (t *Turns) push(item *turn, event adapter.Event) bool {
	t.mu.Lock()
	if item.closed || item.overflowed {
		t.mu.Unlock()
		return false
	}
	select {
	case item.events <- event:
		t.mu.Unlock()
		return true
	default:
		item.overflowed = true
		item.senders.Add(1)
		t.mu.Unlock()
	}

	go func() {
		if err := t.cancelDevice(item, "the hub fell behind this turn's events"); err != nil {
			t.warn("turn %s: tell the device to stop: %v", item.id, err)
		}
	}()
	go func() {
		select {
		case item.events <- errorEvent("the hub fell behind this turn's events"):
		case <-item.ended:
		case <-time.After(t.pushGrace()):
		}
		// Released before the close, not after it: close waits for the senders it
		// counted, and this goroutine is one of them.
		item.senders.Done()
		t.close(item)
	}()
	return false
}

func (t *Turns) cancelDevice(item *turn, reason string) error {
	t.mu.Lock()
	owner := item.sender
	t.mu.Unlock()
	return t.cancelOn(item.id, owner, reason)
}

// cancelOn asks a specific connection to stop a turn.
func (t *Turns) cancelOn(turnID string, sender Sender, reason string) error {
	if sender == nil {
		return errors.New("no control channel")
	}
	frame, err := worker.NewFrame("turn.cancel", worker.TurnCancel{TurnID: turnID, Reason: reason})
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), cancelTimeout)
	defer cancel()
	return sender.Send(ctx, frame)
}

func (t *Turns) cancelAll(sender Sender, turnIDs []string, reason string) {
	if sender == nil || len(turnIDs) == 0 {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), cancelTimeout)
	defer cancel()
	for _, id := range turnIDs {
		frame, err := worker.NewFrame("turn.cancel", worker.TurnCancel{TurnID: id, Reason: reason})
		if err != nil {
			continue
		}
		if err := sender.Send(ctx, frame); err != nil {
			t.warn("turn %s: tell the device to stop: %v", id, err)
			return
		}
	}
}

func (t *Turns) close(item *turn) {
	item.closeOnce.Do(func() {
		t.mu.Lock()
		item.closed = true
		item.orphaned = false
		timer := item.startTimer
		item.startTimer = nil
		grace := item.graceTimer
		item.graceTimer = nil
		t.mu.Unlock()
		if timer != nil {
			timer.Stop()
		}
		if grace != nil {
			grace.Stop()
		}
		close(item.ended)
		item.senders.Wait()
		close(item.events)

		t.mu.Lock()
		if t.byID[item.id] == item {
			delete(t.byID, item.id)
		}
		t.mu.Unlock()
	})
}

// Handle is one remote turn, as the engine sees it: a local agent run.
type Handle struct {
	turns *Turns
	turn  *turn
}

func (h *Handle) Events() <-chan adapter.Event { return h.turn.events }

// Cancel asks the device to stop, and ends this side's turn either way.
func (h *Handle) Cancel() error {
	h.turns.close(h.turn)
	go func() {
		if err := h.turns.cancelDevice(h.turn, "canceled on the hub"); err != nil {
			h.turns.warn("turn %s: tell the device to stop: %v", h.turn.id, err)
		}
	}()
	return nil
}

// decodeEvent unwraps one adapter event from a turn.event payload.
func decodeEvent(raw json.RawMessage) (adapter.Event, error) {
	var event adapter.Event
	if err := json.Unmarshal(raw, &event); err != nil {
		return adapter.Event{}, fmt.Errorf("decode turn event: %w", err)
	}
	if strings.TrimSpace(event.Type) == "" {
		return adapter.Event{}, errors.New("turn event has no type")
	}
	return event, nil
}
