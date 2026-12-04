package api

import (
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/auth"
	"github.com/vuuihc/openkin/internal/remote"
	"github.com/vuuihc/openkin/internal/store"
)

func visibleTaskIDs(t *testing.T, c *authClient) []string {
	t.Helper()
	tasks := mustJSON[[]store.Task](t, c.get("/api/tasks"))
	ids := make([]string, len(tasks))
	for i, tk := range tasks {
		ids[i] = tk.ID
	}
	return ids
}

func TestInviteAndJoinContracts(t *testing.T) {
	t.Run("planted invite cannot claim unowned hub", func(t *testing.T) {
		s, _, _ := newAuthTestServer(t)
		const planted = "AAAAA-BBBBB-CCCCC-DDDDD"
		if err := s.Store.IssueInviteToken(t.Context(),
			auth.HashToken(auth.NormalizeCode(planted)), store.NowMilli(), store.NowMilli()+60000); err != nil {
			t.Fatal(err)
		}
		anon := &authClient{t: t, h: s.Handler()}
		if rec := anon.post("/api/auth/join", `{"code":"`+planted+`","email":"joiner@example.com","password":"hunter2hunter2"}`); rec.Code == http.StatusOK {
			t.Fatalf("invite claimed unowned hub: %s", rec.Body.String())
		}
		if !mustJSON[authStatus](t, anon.get("/api/auth/status")).NeedsBootstrap {
			t.Fatal("hub stopped offering bootstrap")
		}
		fresh, err := s.Accounts.IssueBootstrapCode(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		claimOwner(t, anon, fresh)
	})

	s, master, code := newAuthTestServer(t)
	h := s.Handler()
	anon := &authClient{t: t, h: h}
	if rec := anon.post("/api/auth/invite", nil); rec.Code == http.StatusOK {
		t.Fatalf("anonymous invited: %s", rec.Body.String())
	}
	mustStatus(t, (&authClient{t: t, h: h, master: master}).post("/api/auth/invite", nil), http.StatusOK)

	owner := &authClient{t: t, h: h}
	claimOwner(t, owner, code)

	created := mustJSON[store.Task](t, owner.post("/api/tasks", `{"agent":"claude-code","cwd":"`+t.TempDir()+`","prompt":"owner work"}`))
	if len(visibleTaskIDs(t, owner)) == 0 {
		t.Fatal("owner cannot see own task")
	}

	inviteCode := invite(t, owner)
	member := joinedMember(t, s, inviteCode, "joiner@example.com")
	who := mustJSON[struct {
		User authUser `json:"user"`
	}](t, member.get("/api/auth/me")).User
	stored, err := s.Store.GetUser(t.Context(), who.ID)
	if err != nil || who.Email != "joiner@example.com" || stored.Role != store.RoleMember {
		t.Fatalf("joined user = %+v / %+v, err=%v", who, stored, err)
	}

	// Member sees no owner tasks and no operator routes.
	if seen := visibleTaskIDs(t, member); len(seen) != 0 {
		t.Fatalf("member saw owner tasks: %v", seen)
	}
	mustStatus(t, member.get("/api/tasks/"+created.ID), http.StatusNotFound)
	mustStatus(t, owner.get("/api/tasks/"+created.ID), http.StatusOK)
	mustStatus(t, owner.get("/api/devices"), http.StatusOK)
	for _, tc := range []struct{ method, path string }{
		{http.MethodGet, "/api/devices"},
		{http.MethodGet, "/api/settings"},
		{http.MethodGet, "/api/machines"},
		{http.MethodPost, "/api/auth/invite"},
	} {
		mustStatus(t, member.do(tc.method, tc.path, nil), http.StatusForbidden)
	}

	// Single-use invite, unknown code, anti-enumeration, and email_taken keeps invite.
	if rec := anon.post("/api/auth/join", `{"code":"`+inviteCode+`","email":"second@example.com","password":"hunter2hunter2"}`); rec.Code == http.StatusOK {
		t.Fatalf("reused invite: %s", rec.Body.String())
	}
	mustStatus(t, anon.post("/api/auth/login", `{"email":"joiner@example.com","password":"hunter2hunter2"}`), http.StatusOK)

	for _, email := range []string{"joiner@example.com", "nobody@example.com"} {
		rec := anon.post("/api/auth/join", `{"code":"AAAAA-BBBBB-CCCCC-DDDDD","email":"`+email+`","password":"hunter2hunter2"}`)
		if rec.Code == http.StatusOK || mustJSON[map[string]string](t, rec)["code"] != "invite_invalid" {
			t.Fatalf("unknown invite for %s: %d %s", email, rec.Code, rec.Body.String())
		}
	}
	mustStatus(t, anon.post("/api/auth/login", `{"email":"nobody@example.com","password":"hunter2hunter2"}`), http.StatusUnauthorized)

	liveInvite := invite(t, owner)
	dup := (&authClient{t: t, h: h}).post("/api/auth/join", `{"code":"`+liveInvite+`","email":"joiner@example.com","password":"hunter2hunter2"}`)
	if dup.Code == http.StatusOK || mustJSON[map[string]string](t, dup)["code"] != "email_taken" {
		t.Fatalf("existing email join = %d %s", dup.Code, dup.Body.String())
	}
	joinedMember(t, s, liveInvite, "somebody-else@example.com")
	if n, err := s.Store.CountUsers(t.Context()); err != nil || n != 3 {
		t.Fatalf("users = %d, err=%v, want 3", n, err)
	}
}

func TestJoinRateLimitAndPeerIP(t *testing.T) {
	t.Run("rate limit keys on peer, spares valid creds, and session records peer", func(t *testing.T) {
		s, master, code := newAuthTestServer(t)
		h := s.Handler()
		owner := &authClient{t: t, h: h}
		claimOwner(t, owner, code)

		// Session records peer, not X-Forwarded-For.
		rec := doHTTP(t, h, http.MethodPost, "/api/auth/join", "",
			`{"code":"`+invite(t, owner)+`","email":"peer@example.com","password":"hunter2hunter2"}`,
			func(r *http.Request) {
				r.RemoteAddr = "198.51.100.7:5000"
				r.Header.Set("X-Forwarded-For", "203.0.113.9")
			})
		mustStatus(t, rec, http.StatusOK)
		var tok string
		for _, c := range rec.Result().Cookies() {
			if c.Name == remote.SessionCookieName {
				tok = c.Value
			}
		}
		sess, _, err := s.Store.AuthenticateSession(t.Context(), remote.HashToken(tok),
			store.NowMilli(), int64(30*24*time.Hour/time.Millisecond))
		if err != nil || sess.IP != "198.51.100.7" {
			t.Fatalf("session = %+v, err=%v", sess, err)
		}

		// Forged X-Forwarded-For does not buy fresh budget; shared peer blocks anon but not owner/master.
		const shared = "198.51.100.8:5000"
		limited := false
		for i := range 40 {
			r := doHTTP(t, h, http.MethodPost, "/api/auth/join", "",
				`{"code":"AAAAA-BBBBB-CCCCC-DDDDD","email":"x@example.com","password":"hunter2hunter2"}`,
				func(req *http.Request) {
					req.RemoteAddr = shared
					req.Header.Set("X-Forwarded-For", fmt.Sprintf("203.0.113.%d", i))
				})
			if r.Code == http.StatusTooManyRequests {
				limited = true
				break
			}
			if r.Code != http.StatusBadRequest {
				t.Fatalf("unexpected join status %d: %s", r.Code, r.Body.String())
			}
		}
		if !limited {
			t.Fatal("failed joins were not rate limited")
		}
		mustStatus(t, owner.from(shared, http.MethodPost, "/api/auth/invite", nil), http.StatusOK)
		mustStatus(t, owner.from(shared, http.MethodGet, "/api/tasks", nil), http.StatusOK)
		mustStatus(t, (&authClient{t: t, h: h, master: master}).from(shared, http.MethodGet, "/api/tasks", nil), http.StatusOK)
		mustStatus(t, (&authClient{t: t, h: h}).from(shared, http.MethodGet, "/api/tasks", nil), http.StatusTooManyRequests)
	})
}

func TestMemberWorkspaceIsolation(t *testing.T) {
	const hubDevice = "desktop-hub-1"
	s, _, code := newAuthTestServer(t)
	s.DesktopID = hubDevice
	s.Engine.SetRemoteRunner(hubDevice, nil)
	owner := &authClient{t: t, h: s.Handler()}
	claimOwner(t, owner, code)
	member := joinedMember(t, s, invite(t, owner), "joiner@example.com")

	holderHome := t.TempDir()
	project := registerProject(t, s, "project-1")

	for _, body := range []map[string]any{
		{"agent": "claude-code", "cwd": holderHome, "prompt": "look around"},
		{"agent": "claude-code", "cwd": holderHome, "prompt": "via hub device", "executing_device_id": hubDevice},
	} {
		rec := member.post("/api/tasks", body)
		mustStatus(t, rec, http.StatusBadRequest)
		if !strings.Contains(mustJSON[map[string]string](t, rec)["error"], "project") {
			t.Fatalf("refusal missing project hint: %s", rec.Body.String())
		}
	}
	for _, body := range []map[string]any{
		{"agent": "claude-code", "cwd": project, "prompt": "in project"},
		{"agent": "claude-code", "cwd": project, "prompt": "via hub device", "executing_device_id": hubDevice},
	} {
		mustStatus(t, member.post("/api/tasks", body), http.StatusCreated)
	}
	mustStatus(t, owner.post("/api/tasks", map[string]any{
		"agent": "claude-code", "cwd": holderHome, "prompt": "owner dir",
	}), http.StatusCreated)
}
