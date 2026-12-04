package store

import (
	"context"
	"fmt"
	"strings"
	"testing"
)

func TestProjectCRUDAndRootOrder(t *testing.T) {
	ctx, s := context.Background(), openTestStore(t)
	now := NowMilli()

	p := Project{
		ID: "proj-1", Name: "Raft notes", Mode: ProjectModeLearn, Status: ProjectActive,
		OnePagerRel: "proj-1/ONE_PAGER.md", SoftProgress: SoftProgressFog,
		CreatedAt: now, UpdatedAt: now, LastActiveAt: now,
	}
	if err := s.InsertProject(ctx, p, []string{"/tmp/learn/raft"}); err != nil {
		t.Fatal(err)
	}
	if got, err := s.GetProject(ctx, "proj-1"); err != nil || got.Name != "Raft notes" || got.Mode != ProjectModeLearn ||
		len(got.Roots) != 1 || got.Roots[0] != "/tmp/learn/raft" {
		t.Fatalf("get = %+v, err=%v", got, err)
	}
	if byRoot, err := s.FindProjectByRoot(ctx, "/tmp/learn/raft"); err != nil || byRoot.ID != "proj-1" {
		t.Fatalf("byRoot = %+v, err=%v", byRoot, err)
	}
	if updated, err := s.UpdateProject(ctx, "proj-1", ProjectPatch{
		Name: ptr("Raft study"), Mode: ptr(ProjectModeShip), TouchLastActive: true,
	}); err != nil || updated.Name != "Raft study" || updated.Mode != ProjectModeShip {
		t.Fatalf("updated = %+v, err=%v", updated, err)
	}
	if list, err := s.ListProjects(ctx, ListProjectsOpts{Status: ProjectActive}); err != nil || len(list) != 1 {
		t.Fatalf("list = %+v, err=%v", list, err)
	}
	seedTask(t, s, "task-1", func(tk *Task) {
		tk.Agent, tk.Cwd, tk.Status, tk.ProjectID = "kin", "/tmp/learn/raft", "queued", "proj-1"
	})
	if tasks, err := s.ListTasks(ctx, ListTasksOpts{Scope: Unscoped(), ProjectID: "proj-1"}); err != nil || len(tasks) != 1 || tasks[0].ProjectID != "proj-1" {
		t.Fatalf("tasks = %+v, err=%v", tasks, err)
	}
	if _, err := s.GetProject(ctx, "missing"); err != ErrNotFound {
		t.Fatalf("missing err = %v, want ErrNotFound", err)
	}

	// Roots preserve submitted order across insert and SetProjectRoots.
	for _, tc := range []struct {
		id     string
		insert []string
		sets   [][]string
		want   []string
	}{
		{"proj-insert", []string{"/work/zeta", "/work/alpha", "/work/mid"}, nil, []string{"/work/zeta", "/work/alpha", "/work/mid"}},
		{"proj-set", []string{"/work/zeta", "/work/alpha", "/work/mid"}, [][]string{{"/work/alpha", "/work/zeta"}, {"/work/alpha", "/work/zeta", "/work/mid"}}, []string{"/work/alpha", "/work/zeta", "/work/mid"}},
		{"proj-default", []string{"/work/alpha", "/work/mid"}, [][]string{{"/work/mid", "/work/alpha"}}, []string{"/work/mid", "/work/alpha"}},
	} {
		if err := s.InsertProject(ctx, Project{
			ID: tc.id, Name: tc.id, Mode: ProjectModeShip, Status: ProjectActive,
			OnePagerRel: tc.id + "/ONE_PAGER.md", CreatedAt: now, UpdatedAt: now, LastActiveAt: now,
		}, tc.insert); err != nil {
			t.Fatal(err)
		}
		for _, set := range tc.sets {
			if err := s.SetProjectRoots(ctx, tc.id, set); err != nil {
				t.Fatal(err)
			}
		}
		if got, err := s.GetProject(ctx, tc.id); err != nil || fmt.Sprint(got.Roots) != fmt.Sprint(tc.want) {
			t.Fatalf("%s roots = %v, want %v (err=%v)", tc.id, got.Roots, tc.want, err)
		}
	}
}

func TestOnePagerTemplateAndDigest(t *testing.T) {
	md := DefaultOnePagerMarkdown("Demo", ProjectModeLearn)
	if !strings.Contains(md, "# Demo") || !strings.Contains(md, "## Teach-back") {
		t.Fatalf("template missing sections: %s", md)
	}
	filled := strings.Replace(md, "你为什么做这个项目（用户主权；刷新不会改这里）。", "Understand Raft votes", 1)
	filled = strings.Replace(filled, "当下唯一主线（越短越好）。", "Read election chapter", 1)
	filled = strings.Replace(filled, "这是什么、给谁用、边界在哪（3～8 行即可）。", "Consensus learning notes", 1)
	filled = strings.Replace(filled, "## 下一步（你写的）\n1. \n2. \n3. \n", "## 下一步（你写的）\n1. Skim paper\n2. Draw diagram\n3. \n", 1)
	d := OnePagerDigest(filled, 800)
	if !strings.Contains(d, "North Star") || !strings.Contains(d, "Current Focus") {
		t.Fatalf("digest = %q", d)
	}
	prompt := BuildContinuePrompt("Demo", ProjectModeLearn, filled, "Continue")
	if !strings.Contains(prompt, "Continue") || !strings.Contains(prompt, "Project: Demo") || !strings.Contains(prompt, "Mode focus:") {
		t.Fatalf("prompt = %q", prompt)
	}
}
