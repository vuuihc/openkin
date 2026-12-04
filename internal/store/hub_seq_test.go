package store

import (
	"context"
	"encoding/json"
	"fmt"
	"sync"
	"testing"
)

func TestHubSeqMonotonicCursors(t *testing.T) {
	ctx, s := context.Background(), openTestStore(t)
	seedTask(t, s, "task-a", func(tk *Task) { tk.Agent, tk.Status = "codex", "running" })
	seedTask(t, s, "task-b", func(tk *Task) { tk.Agent, tk.Status = "codex", "running" })
	base := *taskHubSeq(t, s, "task-b")

	for _, id := range []string{"task-a", "task-b", "task-a", "task-b", "task-b"} {
		if _, err := s.AppendEvent(ctx, id, "agent_message", json.RawMessage(`{"text":"hi"}`)); err != nil {
			t.Fatal(err)
		}
	}
	for id, want := range map[string][]int{"task-a": {1, 2}, "task-b": {1, 2, 3}} {
		if got := eventSeqs(t, s, id); fmt.Sprint(got) != fmt.Sprint(want) {
			t.Fatalf("%s event seqs = %v, want %v", id, got, want)
		}
	}
	a, b := taskHubSeq(t, s, "task-a"), taskHubSeq(t, s, "task-b")
	if a == nil || b == nil || *a != base+3 || *b != base+5 || *a >= *b {
		t.Fatalf("hub_seq = %v/%v, want %d/%d", a, b, base+3, base+5)
	}

	// Usage event and truncation both advance hub_seq.
	if _, _, err := s.AppendUsageEvent(ctx, "task-a", "usage", nil, UsageRecord{
		Agent: "codex", InputTokens: ptr(10),
		CostSource: CostSourceUnknown, CacheStatus: CacheStatusUnknown, InputSemantics: InputSemanticsTotalIncludesCache,
	}); err != nil {
		t.Fatal(err)
	}
	afterUsage := taskHubSeq(t, s, "task-a")
	if afterUsage == nil || *afterUsage <= *a {
		t.Fatalf("after usage hub_seq = %v, want > %d", afterUsage, *a)
	}
	if err := s.TruncateEventsFrom(ctx, "task-a", 2); err != nil {
		t.Fatal(err)
	}
	afterTrunc := taskHubSeq(t, s, "task-a")
	if afterTrunc == nil || *afterTrunc <= *afterUsage {
		t.Fatalf("after truncate hub_seq = %v, want > %d", afterTrunc, *afterUsage)
	}
	if got := eventSeqs(t, s, "task-a"); fmt.Sprint(got) != "[1]" {
		t.Fatalf("seqs after truncate = %v", got)
	}
	var epoch int64
	if err := s.db.QueryRow(`SELECT event_epoch FROM tasks WHERE id = 'task-a'`).Scan(&epoch); err != nil || epoch != 1 {
		t.Fatalf("event_epoch = %d, err=%v", epoch, err)
	}
}

func TestConcurrentAppendsAllocateDistinctCursors(t *testing.T) {
	ctx, s := context.Background(), openTestStore(t)
	const writers = 8
	for i := range writers {
		seedTask(t, s, fmt.Sprintf("task-%d", i), func(tk *Task) { tk.Agent, tk.Status = "codex", "running" })
	}
	base := *taskHubSeq(t, s, fmt.Sprintf("task-%d", writers-1))

	var wg sync.WaitGroup
	errs := make([]error, writers)
	for i := range writers {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			_, errs[i] = s.AppendEvent(ctx, fmt.Sprintf("task-%d", i), "agent_message", nil)
		}(i)
	}
	wg.Wait()

	seen := map[int64]string{}
	for i := range writers {
		if errs[i] != nil {
			t.Fatalf("writer %d: %v", i, errs[i])
		}
		seq := taskHubSeq(t, s, fmt.Sprintf("task-%d", i))
		if seq == nil {
			t.Fatalf("task-%d missing hub_seq", i)
		}
		if other, dup := seen[*seq]; dup {
			t.Fatalf("cursor %d handed to both %s and task-%d", *seq, other, i)
		}
		seen[*seq] = fmt.Sprintf("task-%d", i)
	}
	for want := base + 1; want <= base+writers; want++ {
		if _, ok := seen[want]; !ok {
			t.Errorf("cursor %d never allocated", want)
		}
	}
}
