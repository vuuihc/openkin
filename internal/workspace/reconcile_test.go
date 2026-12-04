package workspace

import (
	"context"
	"os"
	"testing"
)

func TestReconcileWorkspace(t *testing.T) {
	ctx := context.Background()
	for _, tc := range []struct {
		state       string
		prepare     func(*testing.T, *Manager, Metadata)
		wantOutcome ReconcileOutcome
		wantState   string
		wantGone    bool
	}{
		{
			state:       "active",
			prepare:     func(t *testing.T, _ *Manager, meta Metadata) { _ = os.RemoveAll(meta.Root) },
			wantOutcome: ReconcileOrphaned,
			wantState:   "orphaned",
		},
		{
			state:       "active",
			wantOutcome: ReconcileResumeRequest,
		},
		{
			state:       "ready",
			wantOutcome: ReconcileResumeRequest,
		},
		{
			state:       "finalizing",
			prepare:     func(t *testing.T, _ *Manager, meta Metadata) { commitFile(t, meta.Root, "f.txt", "ws\n") },
			wantOutcome: ReconcileCompleted,
		},
		{
			state: "finalizing",
			prepare: func(t *testing.T, m *Manager, meta Metadata) {
				commitFile(t, meta.Root, "f.txt", "ws\n")
				if _, err := m.FinalizeFastForward(ctx, meta, "main"); err != nil {
					t.Fatal(err)
				}
			},
			wantOutcome: ReconcileCompleted,
		},
		{
			state: "integrated",
			prepare: func(t *testing.T, m *Manager, meta Metadata) {
				commitFile(t, meta.Root, "f.txt", "ws\n")
				if _, err := m.FinalizeFastForward(ctx, meta, "main"); err != nil {
					t.Fatal(err)
				}
			},
			wantOutcome: ReconcileAlreadyRemoved,
			wantGone:    true,
		},
		{
			state: "released",
			prepare: func(t *testing.T, m *Manager, meta Metadata) {
				commitFile(t, meta.Root, "f.txt", "ws\n")
				if _, err := m.FinalizeFastForward(ctx, meta, "main"); err != nil {
					t.Fatal(err)
				}
				_ = m.Release(ctx, meta)
			},
			wantOutcome: ReconcileAlreadyRemoved,
			wantGone:    true,
		},
	} {
		t.Run(tc.state, func(t *testing.T) {
			m, _, meta := prepareWorktree(t)
			if tc.prepare != nil {
				tc.prepare(t, m, meta)
			}
			report, err := m.ReconcileWorkspace(ctx, meta, tc.state, "ws-1", testTaskID)
			if err != nil {
				t.Fatal(err)
			}
			if report.Outcome != tc.wantOutcome {
				t.Fatalf("outcome=%q want %q", report.Outcome, tc.wantOutcome)
			}
			if tc.wantState != "" && report.State != tc.wantState {
				t.Fatalf("state=%q want %q", report.State, tc.wantState)
			}
			if tc.wantGone {
				if _, err := os.Stat(meta.Root); !os.IsNotExist(err) {
					t.Fatal("worktree should be removed")
				}
			}
		})
	}
}
