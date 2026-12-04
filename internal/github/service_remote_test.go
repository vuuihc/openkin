package github

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/remote/worker"
	"github.com/vuuihc/openkin/internal/store"
)

func TestRemoteMachineObserveAndErrors(t *testing.T) {
	ctx := context.Background()

	t.Run("observes via machine corrects branch and shows in snapshot", func(t *testing.T) {
		svc, st := newTestService(t, &fakeRunner{name: SourceAnonymous})
		remoteTask(t, st, "github.com/owner/app", "main")
		machines := &fakeMachines{
			runsElsewhere: true, dir: "/Users/x/work/app",
			answer: worker.PRObserveResult{
				Path: "/Users/x/work/app", Repo: "github.com/owner/app", Branch: "kin/task/7/g1",
				Observed: true, Source: "gh", Number: 42, URL: "https://github.com/owner/app/pull/42",
				Title: "Add", State: "open", BaseBranch: "main", HeadOID: "abc123",
				CIState: "success", CISummary: `{"state":"success","total":2,"passed":2}`,
			},
		}
		svc.SetMachines(machines)
		target, ok, err := svc.TargetForTask(ctx, "remote-task")
		if err != nil || !ok || target.Device != "node-1" || target.Dir != "/Users/x/work/app" {
			t.Fatalf("target=%+v ok=%v err=%v", target, ok, err)
		}
		obs, err := svc.Observe(ctx, target)
		if err != nil || len(machines.asked) != 1 || machines.asked[0].Path != "/Users/x/work/app" ||
			machines.devices[0] != "node-1" || *obs.Number != 42 || !strings.Contains(obs.CISummary, `"passed":2`) ||
			obs.HeadBranch != "kin/task/7/g1" || len(svc.anon.(*fakeRunner).calls) != 0 {
			t.Fatalf("obs=%+v asked=%+v err=%v", obs, machines.asked, err)
		}
		if row, _ := st.GetTask(ctx, "remote-task"); row.WorkspaceBranch != "kin/task/7/g1" {
			t.Fatalf("branch=%q", row.WorkspaceBranch)
		}
		if snap, err := svc.SnapshotForTask(ctx, "remote-task", false); err != nil || len(snap.Observations) != 1 || snap.Repo != "github.com/owner/app" {
			t.Fatalf("snap=%+v err=%v", snap, err)
		}
	})

	t.Run("unreachable or unobserving machine keeps cached answer and explains", func(t *testing.T) {
		svc, _ := newTestService(t, &fakeRunner{name: SourceAnonymous})
		remoteTask(t, stOrFail(t, svc), "github.com/owner/app", "feature/scratch")
		machines := &fakeMachines{
			runsElsewhere: true, dir: "/Users/x/work/app",
			answer: worker.PRObserveResult{Path: "/Users/x/work/app", Repo: "github.com/owner/app", Branch: "feature/scratch", Observed: true, Source: "gh", Number: 42, State: "open"},
		}
		svc.SetMachines(machines)
		target, _, _ := svc.TargetForTask(ctx, "remote-task")
		if _, err := svc.Observe(ctx, target); err != nil {
			t.Fatal(err)
		}

		machines.answerErr = errors.New("node-1 is not connected")
		cached, err := svc.Observe(ctx, target)
		if err == nil || *cached.Number != 42 || !strings.Contains(cached.LastError, "not connected") {
			t.Fatalf("unreachable=%+v err=%v", cached, err)
		}

		machines.answerErr = nil
		machines.answer = worker.PRObserveResult{Path: "/Users/x/work/app", Repo: "github.com/owner/app", Branch: "feature/scratch", Reason: "no GitHub CLI"}
		cached, err = svc.Observe(ctx, target)
		if err == nil || *cached.Number != 42 || !strings.Contains(cached.LastError, "no GitHub CLI") {
			t.Fatalf("unobserved=%+v err=%v", cached, err)
		}

		machines.answer = worker.PRObserveResult{Path: "/Users/x/work/app", Repo: "github.com/owner/app", Branch: "feature/scratch"}
		cached, err = svc.Observe(ctx, target)
		if err == nil || !strings.Contains(cached.LastError, "node-1") {
			t.Fatalf("empty reason=%+v err=%v", cached, err)
		}
	})

	t.Run("unusable repo or unplaceable workspace", func(t *testing.T) {
		svc, st := newTestService(t, &fakeRunner{name: SourceAnonymous})
		remoteTask(t, st, "github.com/owner/app", "feature/scratch")
		svc.SetMachines(&fakeMachines{
			runsElsewhere: true, dir: "/Users/x/work/app",
			answer: worker.PRObserveResult{Path: "/Users/x/work/app", Repo: "not-a-repository", Branch: "feature/scratch", Observed: true, Source: "gh", Number: 9},
		})
		target, _, _ := svc.TargetForTask(ctx, "remote-task")
		if _, err := svc.Observe(ctx, target); err == nil {
			t.Fatal("accepted invalid repo")
		}
		if _, ok, _ := st.GetPRObservation(ctx, "not-a-repository", "feature/scratch"); ok {
			t.Fatal("stored invalid repo observation")
		}

		const refusal = "cannot resolve workspace anchor"
		machines := &fakeMachines{runsElsewhere: true, dirErr: errors.New(refusal), answer: worker.PRObserveResult{Observed: true, Number: 42}}
		svc.SetMachines(machines)
		target, ok, err := svc.TargetForTask(ctx, "remote-task")
		if err != nil || !ok || target.Dir != "" || !strings.Contains(target.DirReason, refusal) {
			t.Fatalf("target=%+v ok=%v err=%v", target, ok, err)
		}
		if _, err := svc.Observe(ctx, target); err == nil || !strings.Contains(err.Error(), refusal) || len(machines.asked) != 0 {
			t.Fatalf("err=%v asked=%v", err, machines.asked)
		}
		if row, ok, _ := st.GetPRObservation(ctx, "github.com/owner/app", "feature/scratch"); !ok || !strings.Contains(row.LastError, refusal) {
			t.Fatalf("row=%+v ok=%v", row, ok)
		}
	})
}

func TestRemoteReconcileDiscoveryAndReviews(t *testing.T) {
	ctx := context.Background()

	t.Run("reconcile refreshes stale, skips fresh, stops chasing old branch", func(t *testing.T) {
		svcFresh, stFresh := newTestService(t, &fakeRunner{name: SourceAnonymous})
		remoteTask(t, stFresh, "github.com/owner/app", "feature/scratch")
		mf := &fakeMachines{runsElsewhere: true, dir: "/Users/x/work/app"}
		svcFresh.SetMachines(mf)
		now := time.Now().UnixMilli()
		_ = stFresh.RecordPRObservation(ctx, store.PRObservation{Repo: "github.com/owner/app", HeadBranch: "feature/scratch", TaskID: "remote-task", Number: number(42), State: "open", Source: SourceGH, ObservedAt: &now, AttemptedAt: now})
		if n, err := svcFresh.Reconcile(ctx, 10); err != nil || n != 0 || len(mf.asked) != 0 {
			t.Fatalf("fresh n=%d asked=%d err=%v", n, len(mf.asked), err)
		}

		svc, st := newTestService(t, &fakeRunner{name: SourceAnonymous})
		remoteTask(t, st, "github.com/owner/app", "feature/old")
		machines := &fakeMachines{
			runsElsewhere: true, dir: "/Users/x/work/app",
			answer: worker.PRObserveResult{Path: "/Users/x/work/app", Repo: "github.com/owner/app", Branch: "feature/new", Observed: true, Source: "gh", Number: 7, State: "open"},
		}
		svc.SetMachines(machines)
		old := time.Now().Add(-24 * time.Hour).UnixMilli()
		_ = st.RecordPRObservation(ctx, store.PRObservation{Repo: "github.com/owner/app", HeadBranch: "feature/old", TaskID: "remote-task", Number: number(42), State: "open", Source: SourceGH, ObservedAt: &old, AttemptedAt: old})
		for pass := 1; pass <= 3; pass++ {
			if _, err := svc.Reconcile(ctx, 25); err != nil {
				t.Fatal(err)
			}
		}
		if len(machines.asked) != 1 || len(svc.anon.(*fakeRunner).calls) != 0 {
			t.Fatalf("asked=%d anon=%d", len(machines.asked), len(svc.anon.(*fakeRunner).calls))
		}
		if row, _ := st.GetTask(ctx, "remote-task"); row.WorkspaceBranch != "feature/new" {
			t.Fatalf("branch=%q", row.WorkspaceBranch)
		}
	})

	t.Run("unrecorded remote task discovered on forced refresh", func(t *testing.T) {
		svc, st := newTestService(t, &fakeRunner{name: SourceAnonymous})
		remoteTask(t, st, "", "")
		svc.SetMachines(&fakeMachines{
			runsElsewhere: true, dir: "/Users/x/work/app",
			answer: worker.PRObserveResult{Path: "/Users/x/work/app", Repo: "github.com/owner/app", Branch: "main", Observed: true, Source: "anonymous", Number: 3, State: "open"},
		})
		if before, err := svc.SnapshotForTask(ctx, "remote-task", false); err != nil || before.Repo != "" || before.Branch != "" {
			t.Fatalf("before=%+v err=%v", before, err)
		}
		snap, err := svc.SnapshotForTask(ctx, "remote-task", true)
		if err != nil || len(snap.Observations) != 1 || snap.Repo != "github.com/owner/app" || snap.Branch != "main" {
			t.Fatalf("snap=%+v err=%v", snap, err)
		}
		if row, _ := st.GetTask(ctx, "remote-task"); row.WorkspaceRepo != "github.com/owner/app" || row.WorkspaceBranch != "main" {
			t.Fatalf("row=%+v", row)
		}
	})

	for _, tc := range []struct{ name, reviews, seed, want string }{
		{"empty", "[]", "", "[]"},
		{"never read", "", "", ""},
		{"failed preserves seed", "", `[{"author":"a","state":"APPROVED","body":"ok"}]`, `[{"author":"a","state":"APPROVED","body":"ok"}]`},
	} {
		t.Run("reviews/"+tc.name, func(t *testing.T) {
			svc, st := newTestService(t, &fakeRunner{name: SourceAnonymous})
			remoteTask(t, st, "github.com/owner/app", "feature/scratch")
			if tc.seed != "" {
				old := time.Now().Add(-time.Hour).UnixMilli()
				_ = st.RecordPRObservation(ctx, store.PRObservation{Repo: "github.com/owner/app", HeadBranch: "feature/scratch", TaskID: "remote-task", Number: number(42), State: "open", Reviews: tc.seed, Source: SourceGH, ObservedAt: &old, AttemptedAt: old})
			}
			svc.SetMachines(&fakeMachines{
				runsElsewhere: true, dir: "/Users/x/work/app",
				answer: worker.PRObserveResult{Path: "/Users/x/work/app", Repo: "github.com/owner/app", Branch: "feature/scratch", Observed: true, Source: "gh", Number: 42, State: "open", Reviews: tc.reviews},
			})
			target, _, _ := svc.TargetForTask(ctx, "remote-task")
			if _, err := svc.Observe(ctx, target); err != nil {
				t.Fatal(err)
			}
			if obs, _, _ := st.GetPRObservation(ctx, "github.com/owner/app", "feature/scratch"); obs.Reviews != tc.want {
				t.Fatalf("reviews=%q want %q", obs.Reviews, tc.want)
			}
		})
	}
}

func stOrFail(t *testing.T, svc *Service) *store.Store {
	t.Helper()
	return svc.store
}
