package task

import (
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/store"
)

func expectOne(t *testing.T, ch chan WSMessage, msg string) WSMessage {
	t.Helper()
	select {
	case got := <-ch:
		return got
	default:
		t.Fatal(msg)
		return WSMessage{}
	}
}

func expectNothing(t *testing.T, ch chan WSMessage, msg string) {
	t.Helper()
	select {
	case got := <-ch:
		t.Fatalf("%s: %+v", msg, got.Data)
	default:
	}
}

func TestBusOverflowAndNonBlockingPublish(t *testing.T) {
	b := NewBus()
	slow := b.Subscribe()
	fast := b.Subscribe()
	fastDone := make(chan struct{})
	go func() {
		defer close(fastDone)
		for range fast {
		}
	}()

	for i := 0; i < 64+8; i++ {
		b.Publish(WSMessage{Kind: "event", Data: map[string]int{"n": i}})
	}
	closed := make(chan struct{})
	go func() {
		for range slow {
		}
		close(closed)
	}()
	select {
	case <-closed:
	case <-time.After(200 * time.Millisecond):
		t.Fatal("slow subscriber not closed on overflow")
	}
	if b.OverflowCount() < 1 {
		t.Fatal("expected OverflowCount >= 1")
	}

	healthy := b.Subscribe()
	b.Publish(WSMessage{Kind: "task_update", Data: map[string]string{"id": "t1"}})
	select {
	case msg := <-healthy:
		if msg.Kind != "task_update" {
			t.Fatalf("kind=%q", msg.Kind)
		}
	case <-time.After(time.Second):
		t.Fatal("healthy subscriber missed publish")
	}
	b.Unsubscribe(healthy)
	b.Unsubscribe(fast)
	select {
	case <-fastDone:
	case <-time.After(time.Second):
		t.Fatal("fast drain did not exit")
	}

	b2 := NewBus()
	_ = b2.Subscribe()
	done := make(chan struct{})
	go func() {
		for i := 0; i < 1000; i++ {
			b2.Publish(WSMessage{Kind: "event", Data: i})
		}
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("Publish blocked on slow subscriber")
	}
}

func TestBusScopedDeliveryAndIsolation(t *testing.T) {
	// Resolver-less bus refuses scoped subscriptions while allowing unscoped firehose.
	b0 := NewBus()
	if b0.SubscribeFor(store.OwnedBy("user-a")) != nil || b0.SubscribeFor(store.TaskScope{}) != nil || b0.Subscribe() == nil {
		t.Fatal("unexpected resolver-less subscription behavior")
	}

	owners := map[string]string{"task-a": "user-a", "task-b": "user-b"}
	lookups := 0
	b := NewBus()
	b.SetOwnerResolver(func(id string) string { lookups++; return owners[id] })

	holder := b.Subscribe()
	member := b.SubscribeFor(store.OwnedBy("user-a"))
	if member == nil {
		t.Fatal("scoped subscription refused")
	}

	// Event filtering via resolver.
	b.PublishEvent(store.Event{TaskID: "task-b"})
	expectNothing(t, member, "member got other account event")
	expectOne(t, holder, "holder missed event")
	b.PublishEvent(store.Event{TaskID: "task-a"})
	if expectOne(t, holder, "holder missed").TaskID() != "task-a" || expectOne(t, member, "member missed").TaskID() != "task-a" {
		t.Fatal("unexpected event task_id")
	}
	b.PublishEvent(store.Event{TaskID: "task-orphan"})
	expectNothing(t, member, "unattributable event reached member")
	_ = expectOne(t, holder, "holder missed orphan event")

	// Task updates filter without calling resolver.
	lookupsBefore := lookups
	b.PublishTask(store.Task{ID: "task-b", OwnerUserID: "user-b"})
	expectNothing(t, member, "member got other task_update")
	if lookups != lookupsBefore {
		t.Fatalf("PublishTask triggered %d lookup(s)", lookups-lookupsBefore)
	}
	b.PublishTask(store.Task{ID: "task-a", OwnerUserID: "user-a"})
	if expectOne(t, member, "member missed task_update").TaskID() != "task-a" {
		t.Fatal("wrong task_update")
	}
	_ = expectOne(t, holder, "holder missed task_update")
	_ = expectOne(t, holder, "holder missed second task_update")

	// Deletion delivery: explicit owner vs orphan lookup.
	other := b.SubscribeFor(store.OwnedBy("user-b"))
	if other == nil {
		t.Fatal("scoped subscription refused")
	}
	b.PublishTaskDeleted("task-a", "user-a")
	if expectOne(t, member, "owner missed deletion").Kind != "task_deleted" || expectOne(t, holder, "holder missed deletion").Kind != "task_deleted" {
		t.Fatal("expected task_deleted")
	}
	expectNothing(t, other, "other got deletion")

	lookupsBefore = lookups
	b.PublishTaskDeleted("task-orphan", "")
	if lookups == lookupsBefore {
		t.Fatal("owner-less deletion skipped lookup")
	}
	expectNothing(t, member, "unattributable deletion reached member")
	if expectOne(t, holder, "holder missed orphan deletion").Kind != "task_deleted" {
		t.Fatal("expected task_deleted")
	}
}
