package api

import (
	"bufio"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/remote"
	"github.com/vuuihc/openkin/internal/store"
	"github.com/vuuihc/openkin/internal/task"
)

func TestEventStream(t *testing.T) {
	t.Run("requires authentication", func(t *testing.T) {
		s, _ := newTestServer(t)
		mustStatus(t, doHTTP(t, s.Handler(), http.MethodGet, "/api/events", "", nil), http.StatusUnauthorized)
	})

	t.Run("delivers retry preamble and task_update frames while connected", func(t *testing.T) {
		s, token := newTestServer(t)
		srv := httptest.NewServer(s.Handler())
		t.Cleanup(srv.Close)

		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+"/api/events", nil)
		if err != nil {
			t.Fatal(err)
		}
		req.Header.Set("Authorization", "Bearer "+token)
		resp, err := srv.Client().Do(req)
		if err != nil {
			t.Fatalf("GET /api/events: %v", err)
		}
		defer resp.Body.Close()
		mustStatus(t, &httptest.ResponseRecorder{Code: resp.StatusCode}, http.StatusOK)
		if !strings.HasPrefix(resp.Header.Get("Content-Type"), "text/event-stream") {
			t.Fatalf("content-type = %q", resp.Header.Get("Content-Type"))
		}

		reader := bufio.NewReader(resp.Body)
		retryLine, err := reader.ReadString('\n')
		if err != nil || !strings.HasPrefix(retryLine, "retry:") {
			t.Fatalf("first line = %q, err=%v", retryLine, err)
		}

		s.Engine.Bus().PublishTask(store.Task{ID: "task-live", Title: "live", Status: "running"})

		var eventName, dataLine string
		for eventName == "" || dataLine == "" {
			line, err := reader.ReadString('\n')
			if err != nil {
				t.Fatalf("read SSE: %v", err)
			}
			line = strings.TrimRight(line, "\r\n")
			switch {
			case line == "" || strings.HasPrefix(line, ": "):
			case strings.HasPrefix(line, "event: "):
				eventName = strings.TrimPrefix(line, "event: ")
			case strings.HasPrefix(line, "data: "):
				dataLine = strings.TrimPrefix(line, "data: ")
			}
		}
		if eventName != "task_update" {
			t.Fatalf("event = %q, want task_update", eventName)
		}
		var msg task.WSMessage
		if err := json.Unmarshal([]byte(dataLine), &msg); err != nil {
			t.Fatalf("decode WSMessage: %v (%s)", err, dataLine)
		}
		if msg.Kind != "task_update" {
			t.Fatalf("msg = %+v", msg)
		}
	})
}

func TestCredentialRecheck(t *testing.T) {
	s, _ := newTestServer(t)
	accountsOn(s)
	h := s.Handler()
	seedDeviceCred(t, s, "dev-1", "dev-secret")
	seedDeviceCred(t, s, "dev-revoked", "revoked-secret")
	if err := s.Store.RevokeDeviceCredential(t.Context(), "dev-revoked", time.Now().UnixMilli()); err != nil {
		t.Fatalf("revoke device: %v", err)
	}
	owner := &authClient{t: t, h: h, master: testMasterToken}
	code, err := s.Accounts.IssueBootstrapCode(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	claimOwner(t, owner, code)
	client := joinedMember(t, s, invite(t, owner), "sse-user@example.com")

	cases := []struct {
		name      string
		principal remote.Principal
		token     string
		want      bool
	}{
		{"master spares empty token", remote.Principal{Kind: remote.PrincipalMaster}, "", true},
		{"master with token", remote.Principal{Kind: remote.PrincipalMaster}, testMasterToken, true},
		{"device empty token", remote.Principal{Kind: remote.PrincipalDevice, DeviceID: "dev-1"}, "", false},
		{"active device", remote.Principal{Kind: remote.PrincipalDevice, DeviceID: "dev-1"}, "dev-secret", true},
		{"revoked device", remote.Principal{Kind: remote.PrincipalDevice, DeviceID: "dev-revoked"}, "revoked-secret", false},
		{"valid user session", remote.Principal{Kind: remote.PrincipalUser}, client.cookie.Value, true},
		{"unknown user session", remote.Principal{Kind: remote.PrincipalUser}, "bogus-session", false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := s.credentialStillValid(t.Context(), tc.principal, tc.token); got != tc.want {
				t.Fatalf("credentialStillValid = %v, want %v", got, tc.want)
			}
		})
	}
}

func TestSessionsFeedWaitAndCursor(t *testing.T) {
	t.Run("requires auth and rejects bad cursors or limits", func(t *testing.T) {
		s, token := newTestServer(t)
		h := s.Handler()
		mustStatus(t, doHTTP(t, h, http.MethodGet, "/api/sessions", "", nil), http.StatusUnauthorized)
		for _, path := range []string{
			"/api/sessions?updated_since=-1",
			"/api/sessions?updated_since=abc",
			"/api/sessions?limit=-5",
			"/api/sessions?limit=many",
			"/api/sessions/wait?updated_since=-1",
			"/api/sessions/wait?updated_since=x",
			"/api/sessions/wait?timeout=-1",
			"/api/sessions/wait?timeout=soon",
		} {
			mustStatus(t, doHTTP(t, h, http.MethodGet, path, token, nil), http.StatusBadRequest)
		}
	})

	t.Run("feed tracks updates, deletes, pagination, and cursor", func(t *testing.T) {
		itoa := func(v int64) string { return strconv.FormatInt(v, 10) }
		s, token := newTestServer(t)
		h := s.Handler()
		seedTask(t, s.Store, "task-a")
		seedTask(t, s.Store, "task-b")

		page := doJSON[store.TaskChangePage](t, h, http.MethodGet, "/api/sessions", token, nil, http.StatusOK)
		if len(page.Tasks) != 2 || page.Deleted == nil || len(page.Deleted) != 0 {
			t.Fatalf("initial page = %+v", page)
		}
		idle := doJSON[store.TaskChangePage](t, h, http.MethodGet, "/api/sessions?updated_since="+itoa(page.NextCursor), token, nil, http.StatusOK)
		if len(idle.Tasks) != 0 || len(idle.Deleted) != 0 {
			t.Fatalf("expected idle page empty, got %+v", idle)
		}

		title := "updated"
		if err := s.Store.UpdateTask(t.Context(), "task-b", store.TaskPatch{Title: &title}); err != nil {
			t.Fatal(err)
		}
		if err := s.Store.DeleteTask(t.Context(), "task-a"); err != nil {
			t.Fatal(err)
		}
		delta := doJSON[store.TaskChangePage](t, h, http.MethodGet, "/api/sessions?updated_since="+itoa(page.NextCursor), token, nil, http.StatusOK)
		if len(delta.Tasks) != 1 || delta.Tasks[0].ID != "task-b" || len(delta.Deleted) != 1 || delta.Deleted[0] != "task-a" || delta.NextCursor <= page.NextCursor {
			t.Fatalf("delta = %+v", delta)
		}

		// Cursor at current tip returns empty page.
		cur := doJSON[struct {
			Cursor int64 `json:"cursor"`
		}](t, h, http.MethodGet, "/api/sessions/cursor", token, nil, http.StatusOK)
		atTip := doJSON[store.TaskChangePage](t, h, http.MethodGet, "/api/sessions?updated_since="+itoa(cur.Cursor), token, nil, http.StatusOK)
		if len(atTip.Tasks) != 0 || len(atTip.Deleted) != 0 {
			t.Fatalf("atTip = %+v", atTip)
		}

		// Pagination respects limit and HasMore.
		for _, id := range []string{"task-00", "task-01", "task-02", "task-03", "task-04"} {
			seedTask(t, s.Store, id)
		}
		p1 := doJSON[store.TaskChangePage](t, h, http.MethodGet, "/api/sessions?updated_since="+itoa(cur.Cursor)+"&limit=2", token, nil, http.StatusOK)
		if !p1.HasMore || len(p1.Tasks) != 2 {
			t.Fatalf("p1 = %+v", p1)
		}
		p2 := doJSON[store.TaskChangePage](t, h, http.MethodGet, "/api/sessions?updated_since="+itoa(p1.NextCursor)+"&limit=2", token, nil, http.StatusOK)
		if len(p2.Tasks) != 2 || p2.Tasks[0].ID != "task-02" {
			t.Fatalf("p2 = %+v", p2)
		}
	})

	t.Run("wait returns immediately on changes, times out cleanly, and wakes on bus publish", func(t *testing.T) {
		itoa := func(v int64) string { return strconv.FormatInt(v, 10) }
		s, token := newTestServer(t)
		h := s.Handler()
		seedTask(t, s.Store, "task-a")

		immediate := doJSON[store.TaskChangePage](t, h, http.MethodGet, "/api/sessions/wait?updated_since=0&timeout=5", token, nil, http.StatusOK)
		if len(immediate.Tasks) != 1 {
			t.Fatalf("immediate = %+v", immediate)
		}

		start := time.Now()
		timedOut := doJSON[store.TaskChangePage](t, h, http.MethodGet, "/api/sessions/wait?updated_since="+itoa(immediate.NextCursor)+"&timeout=1", token, nil, http.StatusOK)
		if time.Since(start) < 900*time.Millisecond || len(timedOut.Tasks) != 0 || len(timedOut.Deleted) != 0 || timedOut.NextCursor != immediate.NextCursor {
			t.Fatalf("timedOut (%v) = %+v", time.Since(start), timedOut)
		}

		time.AfterFunc(150*time.Millisecond, func() {
			title := "changed"
			_ = s.Store.UpdateTask(context.Background(), "task-a", store.TaskPatch{Title: &title})
			s.Engine.Bus().PublishTask(store.Task{ID: "task-a", Title: title, Status: "running"})
		})
		woken := doJSON[store.TaskChangePage](t, h, http.MethodGet, "/api/sessions/wait?updated_since="+itoa(immediate.NextCursor)+"&timeout=5", token, nil, http.StatusOK)
		if len(woken.Tasks) != 1 || woken.Tasks[0].Title != "changed" {
			t.Fatalf("woken = %+v", woken)
		}
	})
}
