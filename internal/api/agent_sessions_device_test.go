package api

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/vuuihc/openkin/internal/adapter"
	"github.com/vuuihc/openkin/internal/agent"
	"github.com/vuuihc/openkin/internal/node"
	"github.com/vuuihc/openkin/internal/remote/worker"
	"github.com/vuuihc/openkin/internal/store"
	"github.com/vuuihc/openkin/internal/task"
)

type nodeCatalog struct {
	sessions     map[string][]agent.SessionInfo
	page         agent.HistoryPage
	historyQuery agent.HistoryQuery
}

func (c *nodeCatalog) IDs() []string {
	ids := make([]string, 0, len(c.sessions))
	for id := range c.sessions {
		ids = append(ids, id)
	}
	return ids
}

func (c *nodeCatalog) ListSessions(_ context.Context, agentID string, _ agent.SessionQuery) ([]agent.SessionInfo, error) {
	sessions, ok := c.sessions[agentID]
	if !ok {
		return nil, agent.ErrSessionCatalogUnavailable
	}
	return sessions, nil
}

func (c *nodeCatalog) ReadSessionHistory(_ context.Context, _, _ string, q agent.HistoryQuery) (agent.HistoryPage, error) {
	c.historyQuery = q
	return c.page, nil
}

type hubCatalog struct {
	sessions     []agent.SessionInfo
	page         agent.HistoryPage
	historyQuery agent.HistoryQuery
}

func (c *hubCatalog) List(context.Context, agent.SessionQuery) ([]agent.SessionInfo, error) {
	return c.sessions, nil
}
func (c *hubCatalog) Inspect(_ context.Context, ref string) (agent.SessionInfo, error) {
	for _, s := range c.sessions {
		if s.ExternalRef == ref {
			return s, nil
		}
	}
	return agent.SessionInfo{}, agent.ErrSessionCatalogUnavailable
}
func (c *hubCatalog) ReadHistory(_ context.Context, _ string, q agent.HistoryQuery) (agent.HistoryPage, error) {
	c.historyQuery = q
	return c.page, nil
}

type countingCatalog struct {
	node.SessionCatalog
	mu    sync.Mutex
	asked []string
}

func (c *countingCatalog) ListSessions(ctx context.Context, agentID string, q agent.SessionQuery) ([]agent.SessionInfo, error) {
	c.mu.Lock()
	c.asked = append(c.asked, agentID)
	c.mu.Unlock()
	return c.SessionCatalog.ListSessions(ctx, agentID, q)
}

func sessionsServer(t *testing.T, catalog node.SessionCatalog) (*Server, string, *node.Connections, *node.Responder) {
	t.Helper()
	s, master, conns := machinesServer(t)
	s.Agents = agent.MustRegistry(agent.Entry{
		ID: "claude-code", Name: "Claude Code", Kind: agent.KindCLI,
		Caps:   []agent.Capability{agent.CapabilityRun, agent.CapabilityResume},
		Runner: defaultTestAdapter(),
	})
	return s, master, conns, &node.Responder{Sessions: catalog}
}

func localSessionsServer(t *testing.T, catalog *hubCatalog) (*Server, string) {
	t.Helper()
	s, master, _ := machinesServer(t)
	s.DesktopID = "desktop-hub"
	s.Agents = agent.MustRegistry(agent.Entry{
		ID: "claude-code", Name: "Claude Code", Kind: agent.KindCLI,
		Caps:    []agent.Capability{agent.CapabilityRun, agent.CapabilitySessionList, agent.CapabilitySessionHistoryRead},
		Runner:  &testAdapter{},
		Catalog: catalog,
	})
	return s, master
}

func connectCatalogNode(t *testing.T, s *Server, master string, conns *node.Connections, responder *node.Responder) string {
	t.Helper()
	hub := httptest.NewServer(s.Handler())
	t.Cleanup(hub.Close)
	deviceToken, deviceID := pairDevice(t, s.Handler(), master)
	runResponder(t, hub.URL, deviceToken, responder)
	awaitConnected(t, conns, deviceID)
	return deviceID
}

func dialFrames(t *testing.T, hubURL, deviceToken string, answer func(node.WriteFunc, worker.Query)) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	var mu sync.Mutex
	var send node.WriteFunc
	go func() {
		_ = node.Run(ctx, node.ClientConfig{
			HubURL: hubURL, Token: deviceToken, Hello: helloFunc(testHello()),
			OnFrame: func(_ context.Context, frame worker.Frame) error {
				if frame.Kind != "query" {
					return nil
				}
				query, err := node.Decode[worker.Query](frame)
				if err != nil {
					return err
				}
				mu.Lock()
				w := send
				mu.Unlock()
				answer(w, query)
				return nil
			},
			OnReady: func(w node.WriteFunc) {
				mu.Lock()
				send = w
				mu.Unlock()
			},
		})
	}()
}

func fileSession(t *testing.T, s *Server, device string, now time.Time) store.AgentSession {
	t.Helper()
	row, err := s.Store.UpsertAgentSession(t.Context(), fromAgentSession(agent.SessionInfo{
		AgentID: "claude-code", ExternalRef: "node-session-1", Title: "on the node",
		Cwd: "/tmp/project", Status: "idle", CreatedAt: now, UpdatedAt: now,
	}, device))
	if err != nil {
		t.Fatal(err)
	}
	return row
}

func TestAgentSessionsRemoteImportAndHistory(t *testing.T) {
	now := time.Now()
	longSource := "file:///Users/someone/.claude/projects/" + strings.Repeat("p", 560) + "/session.jsonl"

	t.Run("import and read history with source hint and long path", func(t *testing.T) {
		catalog := &nodeCatalog{
			sessions: map[string][]agent.SessionInfo{"claude-code": {{
				AgentID: "claude-code", ExternalRef: "node-session-1", Title: "on the node",
				Cwd: "/Users/someone/project", Status: "idle", SourceURI: longSource,
				Capabilities: []agent.Capability{agent.CapabilitySessionList, agent.CapabilitySessionAttach},
				CreatedAt:    now, UpdatedAt: now,
			}}},
			page: agent.HistoryPage{
				Items:     []agent.HistoryItem{{AgentID: "claude-code", ExternalRef: "node-session-1", MessageID: "m1", Role: "user", Text: "what the node recorded", OccurredAt: now}},
				SourceRev: "rev-1",
			},
		}
		s, master, conns, responder := sessionsServer(t, catalog)
		deviceID := connectCatalogNode(t, s, master, conns, responder)
		h := s.Handler()

		imported := doJSON[agentSessionImportResponse](t, h, http.MethodPost, "/api/agent-sessions/import", master, map[string]any{"device_id": deviceID}, http.StatusOK)
		if imported.Imported != 1 || imported.Providers["claude-code"] != 1 || len(imported.Errors) != 0 {
			t.Fatalf("imported = %+v", imported)
		}
		listed := doJSON[[]agentSessionResponse](t, h, http.MethodGet, "/api/agent-sessions", master, nil, http.StatusOK)
		if len(listed) != 1 || listed[0].DeviceID != deviceID || listed[0].ExternalRef != "node-session-1" || listed[0].Title != "on the node" {
			t.Fatalf("listed = %+v", listed)
		}
		page := doJSON[agentSessionHistoryResponse](t, h, http.MethodGet, "/api/agent-sessions/"+listed[0].ID+"/history", master, nil, http.StatusOK)
		if len(page.Items) != 1 || page.Items[0].Text != "what the node recorded" || page.SourceRev != "rev-1" || catalog.historyQuery.SourceURI != longSource {
			t.Fatalf("page = %+v sourceQuery=%q", page, catalog.historyQuery.SourceURI)
		}
	})

	t.Run("caps sessions and cuts oversized history page", func(t *testing.T) {
		sessions := make([]agent.SessionInfo, worker.MaxAgentSessions+1)
		for i := range sessions {
			sessions[i] = agent.SessionInfo{
				AgentID: "claude-code", ExternalRef: fmt.Sprintf("node-session-%d", i),
				Title: "on the node", Cwd: "/tmp/project", Status: "idle", CreatedAt: now, UpdatedAt: now,
			}
		}
		items := make([]agent.HistoryItem, 20)
		for i := range items {
			items[i] = agent.HistoryItem{
				AgentID: "claude-code", ExternalRef: "node-session-0", MessageID: fmt.Sprintf("m%d", i),
				Role: "assistant", Text: fmt.Sprintf("%d:%s", i, strings.Repeat("x", 70<<10)), OccurredAt: now,
			}
		}
		catalog := &countingCatalog{SessionCatalog: &nodeCatalog{
			sessions: map[string][]agent.SessionInfo{"claude-code": sessions},
			page:     agent.HistoryPage{Items: items, NextCursor: "cursor-2", SourceRev: "rev-1"},
		}}
		s, master, conns, responder := sessionsServer(t, catalog)
		deviceID := connectCatalogNode(t, s, master, conns, responder)
		h := s.Handler()

		// Oversized provider name rejected locally without asking the machine.
		tooLong := strings.Repeat("a", worker.MaxAgentID+1)
		badProv := doJSON[agentSessionImportResponse](t, h, http.MethodPost, "/api/agent-sessions/import", master,
			map[string]any{"device_id": deviceID, "agents": []string{tooLong}}, http.StatusOK)
		if badProv.Imported != 0 || !strings.Contains(badProv.Errors[tooLong], fmt.Sprintf("exceeds %d bytes", worker.MaxAgentID)) {
			t.Fatalf("bad provider = %+v", badProv)
		}
		catalog.mu.Lock()
		askedLen := len(catalog.asked)
		catalog.mu.Unlock()
		if askedLen != 0 {
			t.Fatalf("asked machine %d times", askedLen)
		}

		// Capped session import.
		imported := doJSON[agentSessionImportResponse](t, h, http.MethodPost, "/api/agent-sessions/import", master,
			map[string]any{"device_id": deviceID}, http.StatusOK)
		if imported.Imported != worker.MaxAgentSessions || !imported.Truncated || len(imported.Errors) != 0 {
			t.Fatalf("capped import = %+v", imported)
		}

		// Cut history page.
		rows := doJSON[[]agentSessionResponse](t, h, http.MethodGet, "/api/agent-sessions", master, nil, http.StatusOK)
		page := doJSON[agentSessionHistoryResponse](t, h, http.MethodGet, "/api/agent-sessions/"+rows[0].ID+"/history", master, nil, http.StatusOK)
		if len(page.Items) == 0 || len(page.Items) >= len(items) || !page.Truncated || page.NextCursor != "" || !page.Items[0].Truncated {
			t.Fatalf("cut page = %+v", page)
		}
		if got := utf8.RuneCountInString(page.Items[0].Text); got != worker.MaxAgentHistoryText {
			t.Fatalf("cut item runes = %d, want %d", got, worker.MaxAgentHistoryText)
		}
	})
}

func TestAgentSessionsFailuresPermissionsAndHistoryContract(t *testing.T) {
	now := time.Now()
	baseCatalog := &nodeCatalog{
		sessions: map[string][]agent.SessionInfo{"claude-code": {{
			AgentID: "claude-code", ExternalRef: "node-session-1", Title: "on the node", Cwd: "/tmp/project", Status: "idle", CreatedAt: now, UpdatedAt: now,
		}}},
	}

	t.Run("machine import failure statuses", func(t *testing.T) {
		for _, tc := range []struct {
			name string
			pair func(t *testing.T, s *Server, hubURL, master string, conns *node.Connections) string
			want int
			says string
		}{
			{"unknown device", func(*testing.T, *Server, string, string, *node.Connections) string { return "device-nobody" }, http.StatusBadRequest, "unknown device"},
			{"revoked", func(t *testing.T, s *Server, _, master string, _ *node.Connections) string {
				_, id := pairDevice(t, s.Handler(), master)
				if err := s.Store.RevokeDeviceCredential(t.Context(), id, now.UnixMilli()); err != nil {
					t.Fatal(err)
				}
				return id
			}, http.StatusBadRequest, "has been revoked"},
			{"offline", func(t *testing.T, s *Server, _, master string, _ *node.Connections) string {
				_, id := pairDevice(t, s.Handler(), master)
				return id
			}, http.StatusConflict, "not connected"},
			{"timeout", func(t *testing.T, s *Server, hubURL, master string, conns *node.Connections) string {
				tok, id := pairDevice(t, s.Handler(), master)
				dialFrames(t, hubURL, tok, func(node.WriteFunc, worker.Query) {})
				awaitConnected(t, conns, id)
				s.Queries.Timeout = func(string) time.Duration { return 50 * time.Millisecond }
				return id
			}, http.StatusGatewayTimeout, "did not answer"},
			{"bad response json", func(t *testing.T, s *Server, hubURL, master string, conns *node.Connections) string {
				tok, id := pairDevice(t, s.Handler(), master)
				dialFrames(t, hubURL, tok, func(send node.WriteFunc, q worker.Query) {
					f, _ := worker.NewFrame("query.result", worker.QueryResult{ID: q.ID, Result: json.RawMessage(`{"sessions":42}`)})
					_ = send(t.Context(), f)
				})
				awaitConnected(t, conns, id)
				return id
			}, http.StatusInternalServerError, "could not be read"},
			{"declined", func(t *testing.T, s *Server, hubURL, master string, conns *node.Connections) string {
				tok, id := pairDevice(t, s.Handler(), master)
				runResponder(t, hubURL, tok, &node.Responder{})
				awaitConnected(t, conns, id)
				return id
			}, http.StatusNotImplemented, "declined to answer"},
		} {
			t.Run(tc.name, func(t *testing.T) {
				s, master, conns, _ := sessionsServer(t, baseCatalog)
				hub := httptest.NewServer(s.Handler())
				defer hub.Close()
				deviceID := tc.pair(t, s, hub.URL, master, conns)
				rec := postJSON(t, s.Handler(), "/api/agent-sessions/import", master, map[string]any{"device_id": deviceID})
				mustStatus(t, rec, tc.want)
				if !strings.Contains(rec.Body.String(), tc.says) {
					t.Fatalf("missing %q in %s", tc.says, rec.Body.String())
				}
				if rows := doJSON[[]agentSessionResponse](t, s.Handler(), http.MethodGet, "/api/agent-sessions", master, nil, http.StatusOK); len(rows) != 0 {
					t.Fatalf("left %d sessions", len(rows))
				}
			})
		}
	})

	t.Run("machine transcript failure statuses", func(t *testing.T) {
		for _, tc := range []struct {
			name string
			live bool
			want int
			says string
		}{
			{"offline", false, http.StatusConflict, "not connected"},
			{"declined", true, http.StatusNotImplemented, "declined to answer"},
		} {
			t.Run(tc.name, func(t *testing.T) {
				s, master, conns, _ := sessionsServer(t, baseCatalog)
				hub := httptest.NewServer(s.Handler())
				defer hub.Close()
				tok, id := pairDevice(t, s.Handler(), master)
				if tc.live {
					runResponder(t, hub.URL, tok, &node.Responder{})
					awaitConnected(t, conns, id)
				}
				row := fileSession(t, s, id, now)
				rec := getJSON(t, s.Handler(), master, "/api/agent-sessions/"+row.ID+"/history")
				mustStatus(t, rec, tc.want)
				if !strings.Contains(rec.Body.String(), tc.says) {
					t.Fatalf("missing %q in %s", tc.says, rec.Body.String())
				}
			})
		}
	})

	t.Run("member cannot import another machine", func(t *testing.T) {
		s, master, conns, responder := sessionsServer(t, baseCatalog)
		accountsOn(s)
		code, err := s.Accounts.IssueBootstrapCode(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		claimOwner(t, &authClient{t: t, h: s.Handler()}, code)
		deviceID := connectCatalogNode(t, s, master, conns, responder)

		member := joinMember(t, s, s.Handler(), "session-member", "session-member@example.com")
		mustStatus(t, member.post("/api/agent-sessions/import", map[string]any{"device_id": deviceID}), http.StatusForbidden)
		if rows := doJSON[[]agentSessionResponse](t, s.Handler(), http.MethodGet, "/api/agent-sessions", master, nil, http.StatusOK); len(rows) != 0 {
			t.Fatalf("refused import left %+v", rows)
		}
		mustStatus(t, postJSON(t, s.Handler(), "/api/agent-sessions/import", master, map[string]any{"device_id": deviceID}), http.StatusOK)
	})

	t.Run("local import spellings, cursor bounds, tail/backward, zero time", func(t *testing.T) {
		for _, device := range []string{"", "self", "desktop-hub"} {
			s, master := localSessionsServer(t, &hubCatalog{sessions: []agent.SessionInfo{{
				AgentID: "claude-code", ExternalRef: "hub-session-1", Title: "on this machine",
				Cwd: "/tmp/project", Status: "idle", Capabilities: []agent.Capability{agent.CapabilitySessionList},
				CreatedAt: now, UpdatedAt: now,
			}}})
			body := map[string]any{}
			if device != "" {
				body["device_id"] = device
			}
			imported := doJSON[agentSessionImportResponse](t, s.Handler(), http.MethodPost, "/api/agent-sessions/import", master, body, http.StatusOK)
			rows := doJSON[[]agentSessionResponse](t, s.Handler(), http.MethodGet, "/api/agent-sessions", master, nil, http.StatusOK)
			if imported.Imported != 1 || len(rows) != 1 || rows[0].DeviceID != "desktop-hub" {
				t.Fatalf("device=%q imported=%+v rows=%+v", device, imported, rows)
			}
		}

		// History cursor, tail, before, and zero-time parity.
		catalog := &hubCatalog{
			sessions: []agent.SessionInfo{{
				AgentID: "claude-code", ExternalRef: "hub-session-1", Title: "on this machine",
				Cwd: "/tmp/project", Status: "idle", SourceURI: "file:///Users/someone/.claude/projects/p/hub-session-1.jsonl",
				CreatedAt: now, UpdatedAt: now,
			}},
			page: agent.HistoryPage{
				Items:      []agent.HistoryItem{{AgentID: "claude-code", ExternalRef: "hub-session-1", MessageID: "m1", Role: "user", Text: "no time"}},
				PrevCursor: "rev|3",
			},
		}
		s, master := localSessionsServer(t, catalog)
		h := s.Handler()
		mustStatus(t, postJSON(t, h, "/api/agent-sessions/import", master, map[string]any{}), http.StatusOK)
		rows := doJSON[[]agentSessionResponse](t, h, http.MethodGet, "/api/agent-sessions", master, nil, http.StatusOK)
		histPath := "/api/agent-sessions/" + rows[0].ID + "/history"

		over := getJSON(t, h, master, histPath+"?cursor="+strings.Repeat("c", worker.MaxAgentHistoryCursor+1))
		mustStatus(t, over, http.StatusBadRequest)
		if !strings.Contains(over.Body.String(), "at most") {
			t.Fatalf("missing bound in %s", over.Body.String())
		}
		mustStatus(t, getJSON(t, h, master, histPath+"?cursor="+strings.Repeat("c", worker.MaxAgentHistoryCursor)), http.StatusOK)

		tail := doJSON[agentSessionHistoryResponse](t, h, http.MethodGet, histPath+"?tail=true&limit=100", master, nil, http.StatusOK)
		if !catalog.historyQuery.Tail || catalog.historyQuery.Limit != 100 || tail.PrevCursor != "rev|3" || tail.Items[0].OccurredAt != 0 {
			t.Fatalf("tail=%+v query=%+v", tail, catalog.historyQuery)
		}
		mustStatus(t, getJSON(t, h, master, histPath+"?before=rev%7C2&limit=50"), http.StatusOK)
		if catalog.historyQuery.Before != "rev|2" || catalog.historyQuery.Cursor != "" {
			t.Fatalf("before query=%+v", catalog.historyQuery)
		}
		for _, q := range []string{"?tail=true&cursor=rev%7C1", "?tail=true&before=rev%7C1", "?cursor=rev%7C1&before=rev%7C2"} {
			mustStatus(t, getJSON(t, h, master, histPath+q), http.StatusBadRequest)
		}

		// Remote zero-time parity.
		rs, rm, rconns, rresp := sessionsServer(t, &nodeCatalog{
			sessions: map[string][]agent.SessionInfo{"claude-code": {{AgentID: "claude-code", ExternalRef: "s1", Cwd: "/tmp/project", Status: "idle"}}},
			page:     agent.HistoryPage{Items: []agent.HistoryItem{{AgentID: "claude-code", ExternalRef: "s1", MessageID: "m1", Role: "user", Text: "no time"}}},
		})
		rdev := connectCatalogNode(t, rs, rm, rconns, rresp)
		mustStatus(t, postJSON(t, rs.Handler(), "/api/agent-sessions/import", rm, map[string]any{"device_id": rdev}), http.StatusOK)
		rrows := doJSON[[]agentSessionResponse](t, rs.Handler(), http.MethodGet, "/api/agent-sessions", rm, nil, http.StatusOK)
		rpage := doJSON[agentSessionHistoryResponse](t, rs.Handler(), http.MethodGet, "/api/agent-sessions/"+rrows[0].ID+"/history", rm, nil, http.StatusOK)
		if len(rpage.Items) != 1 || rpage.Items[0].OccurredAt != 0 {
			t.Fatalf("remote zero-time=%+v", rpage.Items)
		}
	})
}

func TestAgentSessionAttachProvenanceAndNotice(t *testing.T) {
	t.Run("attaching remote session announces device label and ref", func(t *testing.T) {
		now := time.Now()
		catalog := &nodeCatalog{sessions: map[string][]agent.SessionInfo{"claude-code": {{
			AgentID: "claude-code", ExternalRef: "node-session-1", Title: "on the node",
			Cwd: t.TempDir(), Status: "idle",
			Capabilities: []agent.Capability{agent.CapabilitySessionList, agent.CapabilitySessionAttach},
			CreatedAt:    now, UpdatedAt: now,
		}}}}
		s, master, conns, responder := sessionsServer(t, catalog)
		deviceID := connectCatalogNode(t, s, master, conns, responder)
		h := s.Handler()

		mustStatus(t, postJSON(t, h, "/api/agent-sessions/import", master, map[string]any{"device_id": deviceID}), http.StatusOK)
		row := doJSON[[]agentSessionResponse](t, h, http.MethodGet, "/api/agent-sessions", master, nil, http.StatusOK)[0]
		attached := doJSON[agentSessionAttachResponse](t, h, http.MethodPost, "/api/agent-sessions/"+row.ID+"/attach", master,
			map[string]any{"prompt": "carry on", "cwd": row.Cwd}, http.StatusCreated)
		if attached.Task.SessionRef == nil || *attached.Task.SessionRef != "node-session-1" ||
			attached.Task.SessionRefDeviceID == nil || *attached.Task.SessionRefDeviceID != deviceID {
			t.Fatalf("attached = %+v", attached.Task)
		}
		awaitUntil(t, 10*time.Second, "task settled", func() bool {
			tk, err := s.Store.GetTask(t.Context(), attached.Task.ID)
			return err == nil && tk.Status != "queued" && tk.Status != "running"
		})
		events, err := s.Store.ListEvents(t.Context(), attached.Task.ID, 0)
		if err != nil {
			t.Fatal(err)
		}
		var notices []map[string]any
		for _, ev := range events {
			if ev.Type == "notice" {
				var p map[string]any
				if err := json.Unmarshal(ev.Payload, &p); err != nil {
					t.Fatal(err)
				}
				notices = append(notices, p)
			}
		}
		if len(notices) != 1 || notices[0]["session_ref_device_id"] != deviceID || !strings.Contains(fmt.Sprint(notices[0]["message"]), "studio") {
			t.Fatalf("notices = %+v", notices)
		}
	})

	t.Run("foreign session provenance preserved on new and existing tasks", func(t *testing.T) {
		const foreignDevice, foreignRef = "other-machine", "sess-from-elsewhere"
		runner := &testAdapter{silent: true}
		s, token := newTestServerWith(t, map[string]adapter.Adapter{"claude-code": runner}, func(s *Server) {
			s.Agents = agent.MustRegistry(agent.Entry{
				ID: "claude-code", Name: "Claude Code", Priority: 20,
				Caps: []agent.Capability{agent.CapabilityRun, agent.CapabilityResume}, Runner: runner,
			})
		})
		cwd := t.TempDir()
		now := store.NowMilli()
		row, err := s.Store.UpsertAgentSession(t.Context(), store.AgentSession{
			ID: "01FOREIGNSESSION00000000000", DeviceID: foreignDevice, AgentID: "claude-code",
			ExternalRef: foreignRef, Title: "started elsewhere", Cwd: cwd, Status: "idle",
			Capabilities: []string{string(agent.CapabilitySessionAttach)}, FirstSeenAt: now, LastSeenAt: now, UpdatedAt: now,
		})
		if err != nil {
			t.Fatal(err)
		}
		h := s.Handler()

		created := doJSON[agentSessionAttachResponse](t, h, http.MethodPost, "/api/agent-sessions/"+row.ID+"/attach", token,
			`{"prompt":"carry on"}`, http.StatusCreated)
		gotNew, err := s.Store.GetTask(t.Context(), created.Task.ID)
		if err != nil || gotNew.SessionRefDeviceID == nil || *gotNew.SessionRefDeviceID != foreignDevice || gotNew.SessionRef == nil || *gotNew.SessionRef != foreignRef {
			t.Fatalf("new task provenance = %+v, err=%v", gotNew, err)
		}

		existingID := "01FOREIGNATTACHTASK0000000000"
		seedTask(t, s.Store, existingID, func(tk *store.Task) { tk.Cwd = cwd; tk.Status = task.StatusSucceeded })
		row2, err := s.Store.UpsertAgentSession(t.Context(), store.AgentSession{
			ID: "01FOREIGNSESSION00000000001", DeviceID: foreignDevice, AgentID: "claude-code",
			ExternalRef: foreignRef + "-2", Title: "started elsewhere 2", Cwd: cwd, Status: "idle",
			Capabilities: []string{string(agent.CapabilitySessionAttach)}, FirstSeenAt: now, LastSeenAt: now, UpdatedAt: now,
		})
		if err != nil {
			t.Fatal(err)
		}
		mustStatus(t, postJSON(t, h, "/api/agent-sessions/"+row2.ID+"/attach", token, `{"task_id":"`+existingID+`"}`), http.StatusOK)
		gotOld, err := s.Store.GetTask(t.Context(), existingID)
		if err != nil || gotOld.SessionRefDeviceID == nil || *gotOld.SessionRefDeviceID != foreignDevice || gotOld.SessionRef == nil || *gotOld.SessionRef != foreignRef+"-2" {
			t.Fatalf("existing task provenance = %+v, err=%v", gotOld, err)
		}
	})
}
