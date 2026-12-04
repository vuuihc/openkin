package api

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/terminal"
	"nhooyr.io/websocket"
	"nhooyr.io/websocket/wsjson"
)

func newTerminalTestServer(t *testing.T, profiles []terminal.Profile) (*Server, http.Handler, string) {
	t.Helper()
	s, token := newTestServer(t)
	if profiles != nil {
		mgr := terminal.NewManager(profiles)
		t.Cleanup(func() { _ = mgr.Close() })
		s.Terminals = mgr
	}
	return s, s.Handler(), token
}

func defaultTestTermProfiles() []terminal.Profile {
	return []terminal.Profile{{ID: "sh", Name: "sh", Executable: "/bin/sh", Args: []string{"-l"}, Default: true}}
}

func TestTerminalLoopbackAndREST(t *testing.T) {
	t.Run("loopback boundary and auth enforcement across all terminal routes", func(t *testing.T) {
		_, h, token := newTerminalTestServer(t, defaultTestTermProfiles())
		routes := [][2]string{
			{http.MethodGet, "/api/terminal/profiles"},
			{http.MethodGet, "/api/terminal/sessions"},
			{http.MethodPost, "/api/terminal/sessions"},
			{http.MethodDelete, "/api/terminal/sessions/id"},
			{http.MethodGet, "/api/terminal/sessions/id/ws"},
		}
		for _, rt := range routes {
			// Unauthenticated from loopback -> 401.
			mustStatus(t, doHTTP(t, h, rt[0], rt[1], "", nil, func(r *http.Request) { r.RemoteAddr = "127.0.0.1:1234" }), http.StatusUnauthorized)
			// Remote peer -> 403 even with X-Forwarded-For spoofed.
			mustStatus(t, doHTTP(t, h, rt[0], rt[1], token, nil, func(r *http.Request) {
				r.RemoteAddr = "192.0.2.10:1234"
				r.Header.Set("X-Forwarded-For", "127.0.0.1")
			}), http.StatusForbidden)
		}
		// Loopback remains permitted even when X-Forwarded-For names a remote IP.
		mustStatus(t, doHTTP(t, h, http.MethodGet, "/api/terminal/profiles", token, nil, func(r *http.Request) {
			r.RemoteAddr = "127.0.0.1:1234"
			r.Header.Set("X-Forwarded-For", "192.0.2.10")
		}), http.StatusOK)
	})

	t.Run("profiles omit args, empty lists serialize [], create/list/delete lifecycle", func(t *testing.T) {
		_, h, token := newTerminalTestServer(t, defaultTestTermProfiles())
		loopback := func(r *http.Request) { r.RemoteAddr = "127.0.0.1:1234" }

		profRec := doHTTP(t, h, http.MethodGet, "/api/terminal/profiles", token, nil, loopback)
		mustStatus(t, profRec, http.StatusOK)
		if strings.Contains(profRec.Body.String(), `"args"`) {
			t.Fatalf("profiles leaked args: %s", profRec.Body.String())
		}
		profs := mustJSON[struct {
			DefaultProfileID string             `json:"default_profile_id"`
			Profiles         []terminal.Profile `json:"profiles"`
		}](t, profRec)
		if profs.DefaultProfileID != "sh" || len(profs.Profiles) != 1 {
			t.Fatalf("profs = %+v", profs)
		}

		sessRec := doHTTP(t, h, http.MethodGet, "/api/terminal/sessions", token, nil, loopback)
		mustStatus(t, sessRec, http.StatusOK)
		if strings.TrimSpace(sessRec.Body.String()) != "[]" {
			t.Fatalf("empty sessions = %s", sessRec.Body.String())
		}

		created := doJSON[terminal.SessionInfo](t, h, http.MethodPost, "/api/terminal/sessions", token,
			map[string]any{"profile_id": "sh", "cwd": t.TempDir(), "cols": 80, "rows": 24}, http.StatusCreated, loopback)
		listed := doJSON[[]terminal.SessionInfo](t, h, http.MethodGet, "/api/terminal/sessions", token, nil, http.StatusOK, loopback)
		if len(listed) != 1 || listed[0].ID != created.ID {
			t.Fatalf("listed = %+v", listed)
		}
		mustStatus(t, doHTTP(t, h, http.MethodDelete, "/api/terminal/sessions/"+created.ID, token, nil, loopback), http.StatusNoContent)
		mustStatus(t, doHTTP(t, h, http.MethodDelete, "/api/terminal/sessions/"+created.ID, token, nil, loopback), http.StatusNoContent)

		// Empty profile slice still serializes as [].
		_, hEmpty, tokEmpty := newTerminalTestServer(t, []terminal.Profile{})
		emptyProf := doHTTP(t, hEmpty, http.MethodGet, "/api/terminal/profiles", tokEmpty, nil, loopback)
		mustStatus(t, emptyProf, http.StatusOK)
		if !strings.Contains(emptyProf.Body.String(), `"profiles":[]`) {
			t.Fatalf("nil profiles = %s", emptyProf.Body.String())
		}
	})

	t.Run("error mappings: 400 validation, 429 max sessions, 500 start fail, 503 unavailable", func(t *testing.T) {
		loopback := func(r *http.Request) { r.RemoteAddr = "127.0.0.1:1234" }
		_, hNil, tokNil := newTerminalTestServer(t, nil)
		mustStatus(t, doHTTP(t, hNil, http.MethodGet, "/api/terminal/profiles", tokNil, nil, loopback), http.StatusServiceUnavailable)

		_, hBadExec, tokBadExec := newTerminalTestServer(t, []terminal.Profile{{ID: "bad", Name: "bad", Executable: "/nonexistent/kin-shell", Default: true}})
		mustStatus(t, doHTTP(t, hBadExec, http.MethodPost, "/api/terminal/sessions", tokBadExec,
			map[string]any{"profile_id": "bad", "cwd": t.TempDir(), "cols": 80, "rows": 24}, loopback), http.StatusInternalServerError)

		_, h, token := newTerminalTestServer(t, defaultTestTermProfiles())
		cwd := t.TempDir()
		for _, body := range []map[string]any{
			{"profile_id": "unknown", "cwd": cwd, "cols": 80, "rows": 24},
			{"profile_id": "sh", "cwd": cwd + "/missing", "cols": 80, "rows": 24},
			{"profile_id": "sh", "cwd": cwd, "cols": 0, "rows": 24},
		} {
			mustStatus(t, doHTTP(t, h, http.MethodPost, "/api/terminal/sessions", token, body, loopback), http.StatusBadRequest)
		}
		for i := 0; i < terminal.MaxSessions; i++ {
			mustStatus(t, doHTTP(t, h, http.MethodPost, "/api/terminal/sessions", token,
				map[string]any{"profile_id": "sh", "cwd": cwd, "cols": 80, "rows": 24}, loopback), http.StatusCreated)
		}
		mustStatus(t, doHTTP(t, h, http.MethodPost, "/api/terminal/sessions", token,
			map[string]any{"profile_id": "sh", "cwd": cwd, "cols": 80, "rows": 24}, loopback), http.StatusTooManyRequests)
	})
}

func TestTerminalWebSocketAndOrigins(t *testing.T) {
	t.Run("origin whitelist", func(t *testing.T) {
		for _, tc := range []struct {
			origin string
			want   bool
		}{
			{"", true},
			{"http://localhost:5173", true},
			{"https://127.0.0.1:8080", true},
			{"http://[::1]:3000", true},
			{"https://example.com", false},
			{"http://user@localhost", false},
			{"http://localhost/path", false},
		} {
			if got := terminalOriginAllowed(tc.origin); got != tc.want {
				t.Fatalf("terminalOriginAllowed(%q) = %v, want %v", tc.origin, got, tc.want)
			}
		}
	})

	t.Run("ready frame, busy conflict, echo, resize, replay buffer, and malformed resize close", func(t *testing.T) {
		_, h, token := newTerminalTestServer(t, []terminal.Profile{{ID: "sh", Name: "sh", Executable: "/bin/sh", Default: true}})
		srv := httptest.NewServer(h)
		t.Cleanup(srv.Close)

		created := doJSON[terminal.SessionInfo](t, h, http.MethodPost, "/api/terminal/sessions", token,
			map[string]any{"profile_id": "sh", "cwd": t.TempDir(), "cols": 80, "rows": 24}, http.StatusCreated,
			func(r *http.Request) { r.RemoteAddr = "127.0.0.1:1234" })

		wsURL := "ws" + strings.TrimPrefix(srv.URL, "http") + "/api/terminal/sessions/" + created.ID + "/ws"
		hdr := http.Header{"Authorization": {"Bearer " + token}}
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()

		conn, _, err := websocket.Dial(ctx, wsURL, &websocket.DialOptions{HTTPHeader: hdr})
		if err != nil {
			t.Fatalf("dial ws: %v", err)
		}
		var ready map[string]any
		if err := wsjson.Read(ctx, conn, &ready); err != nil || ready["type"] != "ready" {
			t.Fatalf("ready = %+v err=%v", ready, err)
		}

		// Concurrent second attachment conflicts (409).
		if _, resp, err := websocket.Dial(ctx, wsURL, &websocket.DialOptions{HTTPHeader: hdr}); err == nil || resp == nil || resp.StatusCode != http.StatusConflict {
			t.Fatalf("second dial = resp:%v err:%v", resp, err)
		}

		readUntil := func(c *websocket.Conn, needle string) string {
			var buf strings.Builder
			for !strings.Contains(buf.String(), needle) {
				typ, data, err := c.Read(ctx)
				if err != nil {
					t.Fatalf("read waiting for %q (got %q): %v", needle, buf.String(), err)
				}
				if typ == websocket.MessageBinary {
					buf.Write(data)
				}
			}
			return buf.String()
		}

		if err := conn.Write(ctx, websocket.MessageBinary, []byte("echo KIN_WS_OK\n")); err != nil {
			t.Fatal(err)
		}
		readUntil(conn, "KIN_WS_OK")

		if err := conn.Write(ctx, websocket.MessageText, []byte(`{"type":"resize","cols":103,"rows":39}`)); err != nil {
			t.Fatal(err)
		}
		if err := conn.Write(ctx, websocket.MessageBinary, []byte("stty size\n")); err != nil {
			t.Fatal(err)
		}
		readUntil(conn, "39 103")
		_ = conn.Close(websocket.StatusNormalClosure, "")

		// Reconnect gets replay containing prior output; malformed resize closes with policy/unsupported error.
		conn2, _, err := websocket.Dial(ctx, wsURL, &websocket.DialOptions{HTTPHeader: hdr})
		if err != nil {
			t.Fatalf("redial: %v", err)
		}
		defer conn2.CloseNow()
		_ = wsjson.Read(ctx, conn2, &ready)
		readUntil(conn2, "KIN_WS_OK")

		if err := conn2.Write(ctx, websocket.MessageText, []byte(`{"type":"resize","cols":0,"rows":24}`)); err != nil {
			t.Fatal(err)
		}
		for {
			_, _, err := conn2.Read(ctx)
			if err != nil {
				var ce websocket.CloseError
				if !errors.As(err, &ce) || (ce.Code != websocket.StatusUnsupportedData && ce.Code != websocket.StatusPolicyViolation) {
					t.Fatalf("unexpected close error: %v", err)
				}
				break
			}
		}
	})
}
