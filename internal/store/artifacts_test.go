package store

import (
	"context"
	"testing"
	"time"
)

func TestArtifactCRUDAndProjectFilter(t *testing.T) {
	ctx, s := context.Background(), openTestStore(t)
	now := NowMilli()

	if empty, err := s.ListArtifacts(ctx, ListArtifactsOpts{}); err != nil || empty == nil || len(empty) != 0 {
		t.Fatalf("empty list = %#v, err=%v", empty, err)
	}
	if err := s.InsertProject(ctx, Project{
		ID: "proj-a", Name: "A", Mode: ProjectModeShip, Status: ProjectActive,
		OnePagerRel: "proj-a/ONE_PAGER.md", CreatedAt: now, UpdatedAt: now, LastActiveAt: now,
	}, []string{"/tmp/a"}); err != nil {
		t.Fatal(err)
	}
	seedTask(t, s, "task-a", func(tk *Task) { tk.Title, tk.Agent, tk.Status, tk.ProjectID = "Source Task", "test", "done", "proj-a" })
	seedTask(t, s, "task-b", func(tk *Task) { tk.Title, tk.Agent, tk.Status = "Other Task", "test", "done" })

	if err := s.InsertArtifact(ctx, Artifact{
		ID: "art-a", Title: "Test Artifact", Kind: ArtifactKindMarkdown, RelPath: "2026/07/art-a.md", Size: 42,
		Status: ArtifactSaved, SourceTaskID: ptr("task-a"), CreatedAt: now, UpdatedAt: now,
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.InsertArtifact(ctx, Artifact{
		ID: "art-b", Title: "from B", Kind: ArtifactKindMarkdown, RelPath: "b.md", Size: 1,
		Status: ArtifactSaved, SourceTaskID: ptr("task-b"), CreatedAt: now, UpdatedAt: now,
	}); err != nil {
		t.Fatal(err)
	}

	if got, err := s.GetArtifact(ctx, "art-a"); err != nil || got.Title != "Test Artifact" || got.Kind != ArtifactKindMarkdown ||
		got.Size != 42 || got.SourceTaskID == nil || *got.SourceTaskID != "task-a" {
		t.Fatalf("get = %+v, err=%v", got, err)
	}
	if list, err := s.ListArtifacts(ctx, ListArtifactsOpts{Status: ArtifactSaved}); err != nil || len(list) != 2 {
		t.Fatalf("saved list = %+v, err=%v", list, err)
	}
	if byProj, err := s.ListArtifacts(ctx, ListArtifactsOpts{ProjectID: "proj-a"}); err != nil || len(byProj) != 1 ||
		byProj[0].ID != "art-a" || byProj[0].SourceTaskTitle != "Source Task" {
		t.Fatalf("byProj = %+v, err=%v", byProj, err)
	}

	time.Sleep(2 * time.Millisecond)
	if upd, err := s.UpdateArtifactStatus(ctx, "art-a", ArtifactArchived); err != nil || upd.Status != ArtifactArchived || upd.UpdatedAt < upd.CreatedAt {
		t.Fatalf("update status = %+v, err=%v", upd, err)
	}
	if archived, err := s.ListArtifacts(ctx, ListArtifactsOpts{Status: ArtifactArchived}); err != nil || len(archived) != 1 || archived[0].ID != "art-a" {
		t.Fatalf("archived = %+v, err=%v", archived, err)
	}
	if _, err := s.GetArtifact(ctx, "missing"); err != ErrNotFound {
		t.Fatalf("missing get = %v", err)
	}
	if _, err := s.UpdateArtifactStatus(ctx, "missing", ArtifactArchived); err != ErrNotFound {
		t.Fatalf("missing update = %v", err)
	}
}
