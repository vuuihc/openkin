package store

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"
)

func TestTaskLimitWaitLifecycleClaimRequeueAndMigration(t *testing.T) {
	ctx := context.Background()

	t.Run("upsert concurrent claim requeue and cascade", func(t *testing.T) {
		s := openTestStore(t)
		now := NowMilli()
		task := seedTask(t, s, "01LIMITW01", func(tk *Task) { tk.Status = "failed" })
		if err := s.UpsertTaskLimitWait(ctx, TaskLimitWait{
			TaskID: task.ID, EventEpoch: 2, UserSeq: 7, Agent: task.Agent, Provider: "claude",
			ResetAt: time.Now().Add(time.Hour).Unix(), State: "waiting",
			NextProbeAt: now - 1000, FirstWaitAt: now - 60_000,
		}); err != nil {
			t.Fatal(err)
		}
		if got, err := s.GetTaskLimitWait(ctx, task.ID); err != nil || got.EventEpoch != 2 || got.UserSeq != 7 || got.Provider != "claude" {
			t.Fatalf("get = %+v, err=%v", got, err)
		}

		var wg sync.WaitGroup
		results := make(chan error, 2)
		for range 2 {
			wg.Add(1)
			go func() {
				defer wg.Done()
				_, err := s.ClaimTaskLimitWait(ctx, task.ID, NowMilli())
				results <- err
			}()
		}
		wg.Wait()
		close(results)
		claimed := 0
		for err := range results {
			if err == nil {
				claimed++
			} else if !errors.Is(err, ErrConflict) {
				t.Fatalf("claim err = %v", err)
			}
		}
		if claimed != 1 {
			t.Fatalf("claimed = %d, want 1", claimed)
		}

		if err := s.RequeueTaskLimitWaitClaims(ctx); err != nil {
			t.Fatal(err)
		}
		if got, err := s.GetTaskLimitWait(ctx, task.ID); err != nil || got.State != "waiting" || got.ClaimedAt != 0 {
			t.Fatalf("requeued = %+v, err=%v", got, err)
		}
		if err := s.DeleteTask(ctx, task.ID); err != nil {
			t.Fatal(err)
		}
		if _, err := s.GetTaskLimitWait(ctx, task.ID); !errors.Is(err, ErrNotFound) {
			t.Fatalf("after cascade = %v", err)
		}
	})

	t.Run("migration 018", func(t *testing.T) {
		s, path := openTempStore(t)
		up := reopenAfterSQL(t, s, path, `DROP TABLE task_limit_waits; PRAGMA user_version = 17`)
		if schemaVersionOf(t, up) != schemaVersion || !tableExists(t, up, "task_limit_waits") {
			t.Fatalf("migration 018 failed")
		}
	})
}
