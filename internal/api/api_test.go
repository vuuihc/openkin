package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"slices"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/adapter"
	"github.com/vuuihc/openkin/internal/adapter/detect"
	"github.com/vuuihc/openkin/internal/agent"
	"github.com/vuuihc/openkin/internal/provider"
	"github.com/vuuihc/openkin/internal/remote"
	"github.com/vuuihc/openkin/internal/store"
	"github.com/vuuihc/openkin/internal/task"
)

func TestHealthVersionAndGzip(t *testing.T) {
	s, token := newTestServer(t)
	s.DesktopID, s.DesktopName = "desktop_1234abcd", "Work Mac"
	s.Auth.SetSessionLookup(func(_ context.Context, tok string) (remote.Principal, bool) {
		if tok != "session-value" {
			return remote.Principal{}, false
		}
		return remote.Principal{Kind: remote.PrincipalUser, UserID: "user-1", Label: "Owner"}, true
	})
	h := s.Handler()

	health := doJSON[map[string]any](t, h, http.MethodGet, "/api/health", "", nil, http.StatusOK)
	if n, ok := health["bus_overflow"].(float64); health["ok"] != true || !ok || n < 0 {
		t.Fatalf("health = %#v", health)
	}

	mustStatus(t, doHTTP(t, h, http.MethodGet, "/api/tasks", "", nil), http.StatusUnauthorized)
	if tasks := doJSON[[]any](t, h, http.MethodGet, "/api/tasks", token, nil, http.StatusOK); len(tasks) != 0 {
		t.Fatalf("tasks = %v", tasks)
	}
	gzipRec := doHTTP(t, h, http.MethodGet, "/api/tasks", token, nil, func(r *http.Request) {
		r.Header.Set("Accept-Encoding", "gzip")
	})
	mustStatus(t, gzipRec, http.StatusOK)
	if gzipRec.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("Content-Encoding = %q", gzipRec.Header().Get("Content-Encoding"))
	}

	for _, tc := range []struct {
		name   string
		token  string
		cookie string
		wantID string
	}{
		{"anonymous omits identity", "", "", ""},
		{"bearer includes identity", token, "", "desktop_1234abcd"},
		{"valid session includes identity", "", "session-value", "desktop_1234abcd"},
		{"unknown session omits identity", "", "guessed", ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var opts []func(*http.Request)
			if tc.cookie != "" {
				opts = append(opts, func(r *http.Request) {
					r.AddCookie(&http.Cookie{Name: remote.SessionCookieName, Value: tc.cookie})
				})
			}
			got := doJSON[map[string]string](t, h, http.MethodGet, "/api/version", tc.token, nil, http.StatusOK, opts...)
			if got["version"] != "test" || got["desktop_id"] != tc.wantID {
				t.Fatalf("version = %#v, want desktop_id=%q", got, tc.wantID)
			}
			if tc.wantID != "" && got["desktop_name"] != "Work Mac" {
				t.Fatalf("desktop_name = %q", got["desktop_name"])
			}
		})
	}
}

func TestTasksCRUDOrderingAndArchive(t *testing.T) {
	t.Run("create get events and delete", func(t *testing.T) {
		s, token := newTestServer(t)
		h := s.Handler()
		created := createTask(t, h, token, map[string]any{"agent": "claude-code", "cwd": "/tmp", "prompt": "hello world"})
		if created.ID == "" || created.Title != "hello world" {
			t.Fatalf("created = %+v", created)
		}
		got := awaitTaskStatus(t, s, created.ID, "succeeded")
		if got.CostUSD == nil || *got.CostUSD != 0.02 {
			t.Fatalf("cost = %v", got.CostUSD)
		}
		if evs := doJSON[[]store.Event](t, h, http.MethodGet, "/api/tasks/"+created.ID+"/events", token, nil, http.StatusOK); len(evs) < 3 {
			t.Fatalf("events = %d", len(evs))
		}
		mustStatus(t, doHTTP(t, h, http.MethodDelete, "/api/tasks/"+created.ID, token, nil), http.StatusNoContent)
		mustStatus(t, doHTTP(t, h, http.MethodGet, "/api/tasks/"+created.ID, token, nil), http.StatusNotFound)
		mustStatus(t, doHTTP(t, h, http.MethodDelete, "/api/tasks/"+created.ID, token, nil), http.StatusNotFound)
	})

	t.Run("activity ordering", func(t *testing.T) {
		s, token := newTestServer(t)
		for i := range 60 {
			seedTask(t, s.Store, fmt.Sprintf("z-api-task-%02d", i), func(tk *store.Task) {
				tk.CreatedAt = int64(1000 + i)
			})
		}
		startedAt := int64(9000)
		seedTask(t, s.Store, "a-api-old-resumed", func(tk *store.Task) {
			tk.Status = "running"
			tk.CreatedAt = 1
			tk.StartedAt = &startedAt
		})
		got := doJSON[[]store.Task](t, s.Handler(), http.MethodGet, "/api/tasks?limit=10&order=activity", token, nil, http.StatusOK)
		if len(got) != 10 || got[0].ID != "a-api-old-resumed" {
			t.Fatalf("got len=%d first=%v", len(got), got[0].ID)
		}
	})

	t.Run("archive unarchive permissions and validation", func(t *testing.T) {
		s, master := newTestServer(t)
		h := s.Handler()
		seedTask(t, s.Store, "01TASKA")
		seedTask(t, s.Store, "01TASKB")
		changes := s.Engine.Bus().Subscribe()
		defer s.Engine.Bus().Unsubscribe(changes)

		archived := doJSON[store.Task](t, h, http.MethodPost, "/api/tasks/01TASKB/archive", master, nil, http.StatusOK)
		if archived.ArchivedAt == 0 {
			t.Fatal("archive returned zero timestamp")
		}
		select {
		case msg := <-changes:
			if payload, ok := msg.Data.(store.Task); msg.Kind != "task_update" || !ok || payload.ID != "01TASKB" || payload.ArchivedAt == 0 {
				t.Fatalf("unexpected bus msg: %+v", msg)
			}
		case <-time.After(2 * time.Second):
			t.Fatal("archive published nothing")
		}

		ids := func(path string) []string {
			rows := doJSON[[]store.Task](t, h, http.MethodGet, path, master, nil, http.StatusOK)
			out := make([]string, len(rows))
			for i, r := range rows {
				out[i] = r.ID
			}
			return out
		}
		if live := ids("/api/tasks"); slices.Contains(live, "01TASKB") || !slices.Contains(live, "01TASKA") {
			t.Fatalf("live = %v", live)
		}
		if exp := ids("/api/tasks?archived=0"); slices.Contains(exp, "01TASKB") || !slices.Contains(exp, "01TASKA") {
			t.Fatalf("archived=0 = %v", exp)
		}
		if arch := ids("/api/tasks?archived=1"); !slices.Contains(arch, "01TASKB") || slices.Contains(arch, "01TASKA") {
			t.Fatalf("archived=1 = %v", arch)
		}

		mustStatus(t, doHTTP(t, h, http.MethodPost, "/api/tasks/01TASKB/unarchive", master, nil), http.StatusOK)
		if live := ids("/api/tasks"); !slices.Contains(live, "01TASKA") || !slices.Contains(live, "01TASKB") {
			t.Fatalf("after restore = %v", live)
		}
		if arch := ids("/api/tasks?archived=1"); len(arch) != 0 {
			t.Fatalf("archived=1 after restore = %v", arch)
		}

		mustStatus(t, doHTTP(t, h, http.MethodPost, "/api/tasks/01NOPE/archive", master, nil), http.StatusNotFound)
		mustStatus(t, doHTTP(t, h, http.MethodGet, "/api/tasks?archived=maybe", master, nil), http.StatusBadRequest)

		deviceToken, _ := pairDevice(t, h, master)
		mustStatus(t, doHTTP(t, h, http.MethodPost, "/api/tasks/01TASKA/archive", deviceToken, nil), http.StatusOK)
		mustStatus(t, doHTTP(t, h, http.MethodPost, "/api/tasks/01TASKA/unarchive", deviceToken, nil), http.StatusOK)
		mustStatus(t, doHTTP(t, h, http.MethodDelete, "/api/tasks/01TASKA", deviceToken, nil), http.StatusForbidden)
	})
}

func TestAgentsAndProvidersEndpoints(t *testing.T) {
	t.Run("list agents default and metadata", func(t *testing.T) {
		for _, tc := range []struct {
			name      string
			badConfig bool
			agents    []AgentInfo
		}{
			{
				name: "defaults_and_recommended",
				agents: []AgentInfo{
					{ID: "claude-code", Name: "Claude Code", Available: true, Installed: true, Default: true, Kind: "cli",
						Capabilities: []string{"run"}, Models: []AgentModelOption{{ID: "opus"}, {ID: "sonnet"}, {ID: "haiku"}},
						ModelListSource: "recommended", ModelListStatus: "available"},
					{ID: "codex", Name: "Codex", Available: true, Installed: true, Kind: "cli",
						Capabilities: []string{"run"}, ModelListSource: "none", ModelListStatus: "default_only"},
				},
			},
			{
				name:      "discovered_despite_malformed_provider_config",
				badConfig: true,
				agents: []AgentInfo{
					{ID: "claude-code", Name: "Claude Code", Binary: "/usr/bin/claude", Available: true, Installed: true, Default: true, Kind: "cli",
						Capabilities: []string{"run"}, Models: []AgentModelOption{{ID: "claude-opus-4-8", Tier: "smart"}, {ID: "claude-sonnet-4-6"}},
						ModelListSource: "discovered", ModelListStatus: "available"},
				},
			},
		} {
			t.Run(tc.name, func(t *testing.T) {
				s, token := newTestServer(t)
				if tc.badConfig {
					if err := s.Store.SetSetting(t.Context(), provider.KeyProviders, `{"entries":`); err != nil {
						t.Fatal(err)
					}
				}
				s.ListAgents = func() []AgentInfo { return tc.agents }
				list := doJSON[[]AgentInfo](t, s.Handler(), http.MethodGet, "/api/agents", token, nil, http.StatusOK)
				if len(list) != len(tc.agents) {
					t.Fatalf("len=%d want %d", len(list), len(tc.agents))
				}
				defaults := 0
				for i, a := range list {
					if a.Default {
						defaults++
					}
					if a.Kind == "" || a.ModelListSource != tc.agents[i].ModelListSource || a.ModelListStatus != tc.agents[i].ModelListStatus || len(a.Models) != len(tc.agents[i].Models) {
						t.Fatalf("agent[%d]=%+v want=%+v", i, a, tc.agents[i])
					}
				}
				if defaults != 1 {
					t.Fatalf("defaults=%d", defaults)
				}
			})
		}
	})

	t.Run("providers management and install url json", func(t *testing.T) {
		s, token := newTestServer(t)
		s.ListAgentProviders = func() []agent.ProviderInfo {
			return []agent.ProviderInfo{{
				ID: "trae", Name: "Trae", Kind: agent.KindCLI, State: agent.ProviderUnsupported, Installed: true,
				Capabilities: []agent.CapabilityEvidence{{Capability: agent.CapabilitySessionList, State: agent.ProviderUnsupported, Evidence: "presence-only manifest"}},
			}}
		}
		providers := doJSON[[]agent.ProviderInfo](t, s.Handler(), http.MethodGet, "/api/agent-providers", token, nil, http.StatusOK)
		if len(providers) != 1 || providers[0].State != agent.ProviderUnsupported || providers[0].Capabilities[0].Evidence == "" {
			t.Fatalf("providers=%+v", providers)
		}

		s.ListAgents = func() []AgentInfo {
			return []AgentInfo{
				{ID: "claude-code", Name: "Claude Code", Available: true, Installed: true, Binary: "/usr/bin/claude", Kind: "cli"},
				{ID: "cursor", Name: "Cursor", InstallURL: "https://cursor.com", Kind: "cli"},
			}
		}
		oldVer, oldHome := detect.RunVersion, detect.HomeDir
		detect.RunVersion = func(context.Context, string, string) (string, error) { return "claude 1.0.0", nil }
		home := t.TempDir()
		detect.HomeDir = func() (string, error) { return home, nil }
		t.Cleanup(func() { detect.RunVersion, detect.HomeDir = oldVer, oldHome })

		mgmt := doJSON[[]detect.ManagementInfo](t, s.Handler(), http.MethodGet, "/api/agents/management", token, nil, http.StatusOK)
		if len(mgmt) != 2 || mgmt[0].Version != "claude 1.0.0" || mgmt[0].InstallCmd == "" || mgmt[1].ID != "cursor" {
			t.Fatalf("mgmt=%+v", mgmt)
		}
		b, err := json.Marshal(AgentInfo{ID: "cursor", Name: "Cursor", InstallURL: "https://cursor.com"})
		if err != nil || string(b) == "" || !json.Valid(b) {
			t.Fatalf("marshal err=%v %s", err, b)
		}
	})
}

func TestApprovalsAndUserQuestionsAPI(t *testing.T) {
	loopback := func(r *http.Request) { r.RemoteAddr = "127.0.0.1:12345" }

	t.Run("approvals create list decide and queued follow-up", func(t *testing.T) {
		s, token := newTestServerWith(t, map[string]adapter.Adapter{"claude-code": &testAdapter{hold: true}}, nil)
		h := s.Handler()
		created := createTask(t, h, token, map[string]any{"agent": "claude-code", "cwd": "/tmp", "prompt": "hold"})
		awaitTaskStatus(t, s, created.ID, "running")

		appr := doJSON[store.Approval](t, h, http.MethodPost, "/internal/approvals", token,
			`{"task_id":"`+created.ID+`","kind":"tool_use","payload":{"tool_name":"Write","input":{"file_path":"a"}}}`,
			http.StatusCreated, loopback)
		list := doJSON[[]store.Approval](t, h, http.MethodGet, "/api/approvals?status=pending", token, nil, http.StatusOK)
		if len(list) != 1 || list[0].ID != appr.ID || list[0].TaskTitle == "" {
			t.Fatalf("list = %+v", list)
		}
		mustStatus(t, doHTTP(t, h, http.MethodPost, "/api/approvals/"+appr.ID+"/decision", token, `{"decision":"approved"}`), http.StatusOK)
		mustStatus(t, doHTTP(t, h, http.MethodPost, "/api/tasks/"+created.ID+"/prompt", token, `{"prompt":"more"}`), http.StatusOK)
		queued := doJSON[[]struct {
			Prompt string `json:"prompt"`
		}](t, h, http.MethodGet, "/api/tasks/"+created.ID+"/prompts", token, nil, http.StatusOK)
		if len(queued) != 1 || queued[0].Prompt != "more" {
			t.Fatalf("queued = %+v", queued)
		}
	})

	t.Run("user questions create wait answer and timeout", func(t *testing.T) {
		s, token := newTestServerWith(t, map[string]adapter.Adapter{"claude-code": &testAdapter{hold: true}}, nil)
		h := s.Handler()
		if list := doJSON[[]store.UserQuestion](t, h, http.MethodGet, "/api/user-questions?status=pending", token, nil, http.StatusOK); list == nil || len(list) != 0 {
			t.Fatalf("empty list = %#v", list)
		}
		created := createTask(t, h, token, map[string]any{"agent": "claude-code", "cwd": "/tmp", "prompt": "hold"})
		awaitTaskStatus(t, s, created.ID, "running")

		mustStatus(t, doHTTP(t, h, http.MethodPost, "/internal/user-questions", token,
			`{"task_id":"`+created.ID+`","question":"only one?","options":[{"label":"A"}]}`, loopback), http.StatusBadRequest)
		q := doJSON[store.UserQuestion](t, h, http.MethodPost, "/internal/user-questions", token,
			`{"task_id":"`+created.ID+`","question":"Which auth?","header":"Auth","options":[{"label":"JWT"},{"label":"Session"}]}`,
			http.StatusCreated, loopback)
		if q.Status != store.UQStatusPending {
			t.Fatalf("status=%s", q.Status)
		}
		list := doJSON[[]store.UserQuestion](t, h, http.MethodGet, "/api/user-questions?status=pending", token, nil, http.StatusOK)
		if len(list) != 1 || list[0].ID != q.ID || list[0].TaskTitle == "" {
			t.Fatalf("list=%+v", list)
		}

		waitDone := make(chan store.UserQuestion, 1)
		go func() {
			waitDone <- doJSON[store.UserQuestion](t, h, http.MethodGet, "/internal/user-questions/"+q.ID+"/wait?timeout=5", token, nil, http.StatusOK, loopback)
		}()
		time.Sleep(50 * time.Millisecond)
		mustStatus(t, doHTTP(t, h, http.MethodPost, "/api/user-questions/"+q.ID+"/answer", token, `{"selected":["JWT"]}`), http.StatusOK)
		select {
		case got := <-waitDone:
			if got.Status != store.UQStatusAnswered {
				t.Fatalf("wait status=%s", got.Status)
			}
		case <-time.After(3 * time.Second):
			t.Fatal("wait timed out")
		}
		mustStatus(t, doHTTP(t, h, http.MethodPost, "/api/user-questions/"+q.ID+"/answer", token, `{"selected":["Session"]}`), http.StatusConflict)

		q2, err := s.Engine.RequestUserQuestion(t.Context(), task.CreateUserQuestionRequest{
			TaskID: created.ID, Question: "Still?", Options: []task.UserQuestionOption{{Label: "Y"}, {Label: "N"}},
		})
		if err != nil {
			t.Fatal(err)
		}
		pending := doJSON[store.UserQuestion](t, h, http.MethodGet, "/internal/user-questions/"+q2.ID+"/wait?timeout=1", token, nil, http.StatusOK, loopback)
		if pending.Status != store.UQStatusPending {
			t.Fatalf("status=%s want pending", pending.Status)
		}
	})

	t.Run("ended task settles pending decisions", func(t *testing.T) {
		end := make(chan adapter.Event, 1)
		s, token := newTestServerWith(t, map[string]adapter.Adapter{"claude-code": &testAdapter{end: end}}, nil)
		h := s.Handler()
		created := createTask(t, h, token, map[string]any{"agent": "claude-code", "cwd": "/tmp", "prompt": "hold"})
		awaitTaskStatus(t, s, created.ID, "running")

		appr := doJSON[store.Approval](t, h, http.MethodPost, "/internal/approvals", token,
			`{"task_id":"`+created.ID+`","kind":"tool_use","payload":{"tool_name":"Write","input":{"file_path":"a"}}}`, http.StatusCreated, loopback)
		question := doJSON[store.UserQuestion](t, h, http.MethodPost, "/internal/user-questions", token,
			`{"task_id":"`+created.ID+`","question":"Which auth?","header":"Auth","options":[{"label":"JWT"},{"label":"Session"}]}`, http.StatusCreated, loopback)

		end <- adapter.Event{Type: "result", Payload: json.RawMessage(`{"is_error":true}`)}
		awaitTaskStatus(t, s, created.ID, "failed")

		for _, a := range doJSON[[]store.Approval](t, h, http.MethodGet, "/api/approvals?status=pending", token, nil, http.StatusOK) {
			if a.TaskID == created.ID {
				t.Fatalf("ended task still offers pending approval %s", a.ID)
			}
		}
		for _, q := range doJSON[[]store.UserQuestion](t, h, http.MethodGet, "/api/user-questions?status=pending", token, nil, http.StatusOK) {
			if q.TaskID == created.ID {
				t.Fatalf("ended task still offers pending question %s", q.ID)
			}
		}
		if got, err := s.Store.GetApproval(t.Context(), appr.ID); err != nil || got.Decision != store.DecisionExpired {
			t.Fatalf("approval = %+v, err=%v", got, err)
		}
		if got, err := s.Store.GetUserQuestion(t.Context(), question.ID); err != nil || got.Status != store.UQStatusAnswered {
			t.Fatalf("question = %+v, err=%v", got, err)
		}
	})
}
