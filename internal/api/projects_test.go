package api

import (
	"net/http"
	"os"
	"strings"
	"testing"

	"github.com/vuuihc/openkin/internal/projectpulse"
	"github.com/vuuihc/openkin/internal/store"
	"github.com/vuuihc/openkin/internal/task"
)

func TestProjectsCRUDOnePagerPulseAndByRoot(t *testing.T) {
	s, token := newTestServer(t)
	s.ProjectsDir = t.TempDir()
	h := s.Handler()
	repoDir := t.TempDir()

	// Create project, inspect one-pager, verify optimistic lock + update, list tasks & artifacts.
	created := doJSON[projectJSON](t, h, http.MethodPost, "/api/projects", token,
		map[string]any{"name": "Demo", "mode": "ship", "roots": []string{repoDir}}, http.StatusCreated)
	if created.ID == "" || created.OnePagerPath == "" {
		t.Fatalf("created = %+v", created)
	}
	if data, err := os.ReadFile(created.OnePagerPath); err != nil || len(data) == 0 {
		t.Fatalf("one pager missing on disk: %v", err)
	}

	op := doJSON[struct {
		Markdown  string `json:"markdown"`
		UpdatedAt int64  `json:"updated_at"`
	}](t, h, http.MethodGet, "/api/projects/"+created.ID+"/one-pager", token, nil, http.StatusOK)
	if !strings.Contains(op.Markdown, "# Demo") {
		t.Fatalf("one pager = %q", op.Markdown)
	}

	customMD := "# Demo\n\n## North Star\nBuild fast\n\n## Current Focus\nShip tests\n\n## 工作方式\nRun go test first.\n"
	mustStatus(t, doHTTP(t, h, http.MethodPut, "/api/projects/"+created.ID+"/one-pager", token,
		map[string]any{"markdown": customMD, "updated_at": op.UpdatedAt - 9999}), http.StatusConflict)
	mustStatus(t, doHTTP(t, h, http.MethodPut, "/api/projects/"+created.ID+"/one-pager", token,
		map[string]any{"markdown": customMD, "updated_at": op.UpdatedAt}), http.StatusOK)

	// Linked task creation & project tasks / artifacts listing.
	createdTask := createTask(t, h, token, map[string]any{"cwd": t.TempDir(), "prompt": "do work", "project_id": created.ID})
	if !strings.Contains(createdTask.Prompt, "Project: Demo") {
		t.Fatalf("prompt = %q", createdTask.Prompt)
	}
	tasks := doJSON[[]store.Task](t, h, http.MethodGet, "/api/projects/"+created.ID+"/tasks", token, nil, http.StatusOK)
	if len(tasks) != 1 || tasks[0].ID != createdTask.ID {
		t.Fatalf("project tasks = %+v", tasks)
	}
	artifacts := doJSON[[]store.Artifact](t, h, http.MethodGet, "/api/projects/"+created.ID+"/artifacts", token, nil, http.StatusOK)
	if len(artifacts) != 0 {
		t.Fatalf("expected empty artifacts, got %+v", artifacts)
	}

	// Ensure is idempotent for same path.
	dir2 := t.TempDir()
	e1 := doJSON[projectJSON](t, h, http.MethodPost, "/api/projects/ensure", token, map[string]string{"path": dir2}, http.StatusCreated)
	e2 := doJSON[projectJSON](t, h, http.MethodPost, "/api/projects/ensure", token, map[string]string{"path": dir2}, http.StatusOK)
	if e1.ID != e2.ID {
		t.Fatalf("ensure not idempotent: %s vs %s", e1.ID, e2.ID)
	}

	// Pulse build & refresh inject auto markers.
	pulse := doJSON[projectpulse.Pulse](t, h, http.MethodGet, "/api/projects/"+created.ID+"/pulse?window_days=30", token, nil, http.StatusOK)
	if pulse.ProjectID != created.ID || pulse.WindowDays != 30 {
		t.Fatalf("pulse = %+v", pulse)
	}
	refreshed := doJSON[struct {
		Markdown string `json:"markdown"`
	}](t, h, http.MethodPost, "/api/projects/"+created.ID+"/pulse/refresh", token, nil, http.StatusOK)
	if !strings.Contains(refreshed.Markdown, "kin:auto:start") {
		t.Fatalf("refreshed markdown missing auto markers: %q", refreshed.Markdown)
	}

	// by-root exposes parsed one_pager_summary.
	byRoot := doJSON[struct {
		ID      string                `json:"id"`
		Summary store.OnePagerSummary `json:"one_pager_summary"`
	}](t, h, http.MethodGet, "/api/projects/by-root?path="+repoDir, token, nil, http.StatusOK)
	if byRoot.ID != created.ID || byRoot.Summary.NorthStar != "Build fast" || byRoot.Summary.Focus != "Ship tests" {
		t.Fatalf("by-root = %+v", byRoot)
	}
}

func TestProjectContextInjectionRules(t *testing.T) {
	s, token := newTestServer(t)
	s.ProjectsDir = t.TempDir()
	accountsOn(s)
	h := s.Handler()
	repoDir := t.TempDir()

	p := doJSON[projectJSON](t, h, http.MethodPost, "/api/projects", token,
		map[string]any{"name": "Guide", "mode": "ship", "roots": []string{repoDir}}, http.StatusCreated)
	mustWriteFile(t, p.OnePagerPath, "# Guide\n\n## 工作方式\nCheck interfaces first.\n")

	// Holder receives project context + How to work here digest.
	tkHolder := createTask(t, h, token, map[string]any{"cwd": repoDir, "prompt": "implement feature"})
	if !strings.Contains(tkHolder.Prompt, "How to work here:\nCheck interfaces first.") {
		t.Fatalf("holder prompt = %q", tkHolder.Prompt)
	}

	// Pre-injected prompt is not wrapped twice.
	already := "[Project context — living cover digest]\nExisting"
	req := &task.CreateRequest{ProjectID: p.ID, Prompt: already}
	PrepareTaskCreate(t.Context(), s.Store, s.ProjectsDir, req)
	if req.Prompt != already {
		t.Fatalf("double injected: %q", req.Prompt)
	}

	// Non-holder member account does not inject the holder's one-pager.
	owner := &authClient{t: t, h: h, master: token}
	code, err := s.Accounts.IssueBootstrapCode(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	claimOwner(t, owner, code)
	member := joinedMember(t, s, invite(t, owner), "proj-member@example.com")
	tkMember := doJSON[store.Task](t, h, http.MethodPost, "/api/tasks", "", map[string]any{"cwd": repoDir, "prompt": "member work"},
		http.StatusCreated, func(r *http.Request) { r.AddCookie(member.cookie) })
	if strings.Contains(tkMember.Prompt, "[Project context") {
		t.Fatalf("member prompt leaked holder context: %q", tkMember.Prompt)
	}
}
