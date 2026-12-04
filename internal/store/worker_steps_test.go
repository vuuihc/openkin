package store

import (
	"context"
	"errors"
	"testing"
)

func TestWorkerPlanPersistenceTerminalGuardAndCascade(t *testing.T) {
	ctx, st := context.Background(), openTestStore(t)
	now := NowMilli()
	seedTask(t, st, "worker-task", func(tk *Task) { tk.Agent, tk.Status, tk.CreatedAt = "kin", "queued", now })

	plan := []WorkerStep{
		{TaskID: "worker-task", ExecutionID: "exec-1", StepIndex: 0, Role: "plan", Agent: "claude-code", Access: "read", CreatedAt: now, UpdatedAt: now},
		{TaskID: "worker-task", ExecutionID: "exec-1", StepIndex: 1, Role: "execute", DependsOn: []int{0}, Agent: "codex", Access: "write", CreatedAt: now, UpdatedAt: now},
	}
	if err := st.InsertWorkerPlan(ctx, plan); err != nil {
		t.Fatal(err)
	}
	if err := st.InsertWorkerPlan(ctx, plan); err != nil {
		t.Fatalf("idempotent insert: %v", err)
	}
	if err := st.UpdateWorkerStep(ctx, "worker-task", "exec-1", 0, WorkerStepPatch{Status: ptr("running")}, now+1); err != nil {
		t.Fatal(err)
	}
	steps, err := st.ListWorkerSteps(ctx, "worker-task", "exec-1")
	if err != nil || len(steps) != 2 || steps[0].Status != "running" || steps[1].Access != "write" || len(steps[1].DependsOn) != 1 || steps[1].DependsOn[0] != 0 {
		t.Fatalf("steps = %+v, err=%v", steps, err)
	}

	// Terminal state (canceled) refuses late terminal updates.
	if err := st.UpdateWorkerStep(ctx, "worker-task", "exec-1", 0, WorkerStepPatch{Status: ptr("canceled")}, now+2); err != nil {
		t.Fatal(err)
	}
	if err := st.UpdateWorkerStep(ctx, "worker-task", "exec-1", 0, WorkerStepPatch{Status: ptr("succeeded")}, now+3); !errors.Is(err, ErrNotFound) {
		t.Fatalf("late update = %v, want ErrNotFound", err)
	}
	if steps, _ := st.ListWorkerSteps(ctx, "worker-task", "exec-1"); steps[0].Status != "canceled" {
		t.Fatalf("status after late update = %q", steps[0].Status)
	}

	// Deleting task cascades steps.
	if err := st.DeleteTask(ctx, "worker-task"); err != nil {
		t.Fatal(err)
	}
	if steps, err := st.ListWorkerSteps(ctx, "worker-task", ""); err != nil || len(steps) != 0 {
		t.Fatalf("steps survived delete = %+v, err=%v", steps, err)
	}
}
