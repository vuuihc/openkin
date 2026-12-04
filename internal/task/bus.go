package task

import (
	"encoding/json"
	"sync"
	"sync/atomic"

	"github.com/vuuihc/openkin/internal/store"
)

// WSMessage is pushed on the global bus (spec §6).
type WSMessage struct {
	Kind string `json:"kind"` // task_update | task_deleted | event | approval_update | user_question_update | notify
	Data any    `json:"data"`
	// OwnerUserID is who the message is about, and is never sent: it exists so a subscriber can decide whether to deliver at all.
	OwnerUserID string `json:"-"`
}

// TaskID names the task this message concerns, or "" when it concerns none.
func (m WSMessage) TaskID() string {
	switch d := m.Data.(type) {
	case store.Task:
		return d.ID
	case store.Event:
		return d.TaskID
	case store.Approval:
		return d.TaskID
	case store.UserQuestion:
		return d.TaskID
	case map[string]string:
		return d["id"]
	}
	return ""
}

// OwnerResolver answers "which account owns this task".
type OwnerResolver func(taskID string) string

type subscriber struct {
	ch    chan WSMessage
	scope store.TaskScope
}

// Bus is an in-process fan-out for WebSocket clients.
type Bus struct {
	mu       sync.Mutex
	subs     map[*subscriber]struct{}
	scoped   int
	bufSize  int
	overflow atomic.Uint64
	ownerOf  OwnerResolver
}

// NewBus creates a pub/sub bus.
func NewBus() *Bus {
	return &Bus{
		subs:    make(map[*subscriber]struct{}),
		bufSize: 64,
	}
}

// SetOwnerResolver installs the lookup the bus uses to attribute a message that names only a task id.
func (b *Bus) SetOwnerResolver(fn OwnerResolver) {
	b.mu.Lock()
	b.ownerOf = fn
	b.mu.Unlock()
}

// Subscribe returns a channel of messages.
func (b *Bus) Subscribe() chan WSMessage {
	return b.SubscribeFor(store.Unscoped())
}

// SubscribeFor returns a channel carrying only what the scope allows.
func (b *Bus) SubscribeFor(scope store.TaskScope) chan WSMessage {
	b.mu.Lock()
	defer b.mu.Unlock()
	if !scope.All && b.ownerOf == nil {
		return nil
	}
	sub := &subscriber{ch: make(chan WSMessage, b.bufSize), scope: scope}
	b.subs[sub] = struct{}{}
	if !scope.All {
		b.scoped++
	}
	return sub.ch
}

// Unsubscribe removes a subscriber and closes its channel.
func (b *Bus) Unsubscribe(ch chan WSMessage) {
	b.mu.Lock()
	defer b.mu.Unlock()
	for sub := range b.subs {
		if sub.ch != ch {
			continue
		}
		delete(b.subs, sub)
		if !sub.scope.All {
			b.scoped--
		}
		close(sub.ch)
		return
	}
}

// OverflowCount reports how many times a subscriber was dropped for lag.
func (b *Bus) OverflowCount() uint64 {
	return b.overflow.Load()
}

// Publish sends a message to all subscribers (non-blocking).
func (b *Bus) Publish(msg WSMessage) {
	msg = b.attribute(msg)
	b.mu.Lock()
	defer b.mu.Unlock()
	for sub := range b.subs {
		if !sub.scope.MatchesOwner(msg.OwnerUserID) {
			continue
		}
		select {
		case sub.ch <- msg:
		default:
			// Slow client: drop the subscriber rather than drop the message silently.
			// Closing the channel makes the hole observable (WS disconnect → reconnect).
			delete(b.subs, sub)
			if !sub.scope.All {
				b.scoped--
			}
			close(sub.ch)
			b.overflow.Add(1)
		}
	}
}

func (b *Bus) attribute(msg WSMessage) WSMessage {
	if msg.OwnerUserID != "" {
		return msg
	}
	if task, ok := msg.Data.(store.Task); ok {
		msg.OwnerUserID = task.OwnerUserID
		return msg
	}
	b.mu.Lock()
	scoped, ownerOf := b.scoped, b.ownerOf
	b.mu.Unlock()
	if scoped == 0 || ownerOf == nil {
		return msg
	}
	if id := msg.TaskID(); id != "" {
		msg.OwnerUserID = ownerOf(id)
	}
	return msg
}

// PublishTask broadcasts a task_update.
func (b *Bus) PublishTask(t store.Task) {
	b.Publish(WSMessage{Kind: "task_update", Data: t})
}

// PublishTaskDeleted broadcasts that a task row was permanently removed.
func (b *Bus) PublishTaskDeleted(id, ownerUserID string) {
	b.Publish(WSMessage{
		Kind:        "task_deleted",
		Data:        map[string]string{"id": id},
		OwnerUserID: ownerUserID,
	})
}

// PublishEvent broadcasts an event envelope with task_id.
func (b *Bus) PublishEvent(e store.Event) {
	b.Publish(WSMessage{Kind: "event", Data: e})
}

// PublishApproval broadcasts an approval_update.
func (b *Bus) PublishApproval(a store.Approval) {
	b.Publish(WSMessage{Kind: "approval_update", Data: a})
}

// PublishUserQuestion broadcasts a user_question_update.
func (b *Bus) PublishUserQuestion(q store.UserQuestion) {
	b.Publish(WSMessage{Kind: "user_question_update", Data: q})
}

// Marshal is a helper for tests.
func Marshal(v any) json.RawMessage {
	b, _ := json.Marshal(v)
	return b
}
