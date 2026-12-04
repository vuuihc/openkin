package api

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/auth"
	"github.com/vuuihc/openkin/internal/remote"
	"github.com/vuuihc/openkin/internal/store"
)

func decodeAuthStatus(t *testing.T, rec *httptest.ResponseRecorder) authStatus {
	t.Helper()
	return mustJSON[authStatus](t, rec)
}

func TestAuthBootstrapAndStatus(t *testing.T) {
	t.Run("status hides claimability before code issued", func(t *testing.T) {
		s, master := newTestServerWith(t, nil, accountsOn)
		c := &authClient{t: t, h: s.Handler(), master: master}
		st := decodeAuthStatus(t, c.get("/api/auth/status"))
		if !st.NeedsBootstrap || st.Claimable || st.Authenticated {
			t.Fatalf("unexpected status: %+v", st)
		}
	})

	t.Run("unclaimed status, wrong code rejected, valid claim, and second claim refused", func(t *testing.T) {
		s, master, code := newAuthTestServer(t)
		h := s.Handler()
		c := &authClient{t: t, h: h, master: master}

		st := decodeAuthStatus(t, c.get("/api/auth/status"))
		if !st.NeedsBootstrap || !st.Claimable || st.Authenticated || len(st.Providers) != 1 || st.Providers[0].ID != "password" {
			t.Fatalf("unclaimed status = %+v", st)
		}

		mustStatus(t, c.post("/api/auth/bootstrap", `{"code":"AAAAA-BBBBB","email":"owner@example.com","password":"hunter2hunter2"}`), http.StatusBadRequest)
		if c.cookie != nil || !decodeAuthStatus(t, c.get("/api/auth/status")).NeedsBootstrap {
			t.Fatal("failed claim mutated state or issued session")
		}

		mustStatus(t, c.post("/api/auth/bootstrap", `{"code":"`+code+`","email":"Owner@Example.com","password":"hunter2hunter2","display_name":"Owner"}`), http.StatusOK)
		if c.cookie == nil || !c.cookie.HttpOnly {
			t.Fatalf("expected HttpOnly session cookie, got %+v", c.cookie)
		}
		st = decodeAuthStatus(t, c.get("/api/auth/status"))
		if st.NeedsBootstrap || !st.Authenticated || st.User == nil || st.User.Email != "owner@example.com" || st.User.EmailVerified {
			t.Fatalf("claimed status = %+v", st)
		}

		var uid string
		if err := s.Store.DB().QueryRowContext(t.Context(), `SELECT id FROM users`).Scan(&uid); err != nil {
			t.Fatal(err)
		}
		user, err := s.Store.GetUser(t.Context(), uid)
		if err != nil || user.Role != store.RoleOwner || !user.IsOwner() {
			t.Fatalf("claimed user = %+v, err=%v", user, err)
		}

		other := &authClient{t: t, h: h, master: master}
		fresh, err := s.Accounts.IssueBootstrapCode(t.Context())
		if err != nil {
			t.Fatal(err)
		}
		mustStatus(t, other.post("/api/auth/bootstrap", `{"code":"`+fresh+`","email":"attacker@example.com","password":"hunter2hunter2"}`), http.StatusBadRequest)
		if other.cookie != nil {
			t.Fatal("second claim issued session")
		}
	})
}

func TestLoginLogoutRateLimitAndIdentities(t *testing.T) {
	s, master, code := newAuthTestServer(t)
	h := s.Handler()
	owner := &authClient{t: t, h: h, master: master}
	claimOwner(t, owner, code)

	t.Run("login and server-side logout", func(t *testing.T) {
		bad := &authClient{t: t, h: h, master: master}
		mustStatus(t, bad.post("/api/auth/login", `{"email":"owner@example.com","password":"nope"}`), http.StatusUnauthorized)
		if bad.cookie != nil {
			t.Fatal("failed login issued cookie")
		}

		client := &authClient{t: t, h: h, master: master}
		mustStatus(t, client.post("/api/auth/login", `{"email":"owner@example.com","password":"hunter2hunter2"}`), http.StatusOK)
		bare := &authClient{t: t, h: h, cookie: client.cookie}
		mustStatus(t, bare.get("/api/auth/me"), http.StatusOK)

		mustStatus(t, client.post("/api/auth/logout", nil), http.StatusOK)
		if client.cookie != nil {
			t.Fatal("logout did not clear cookie")
		}
		mustStatus(t, (&authClient{t: t, h: h, cookie: bare.cookie}).get("/api/auth/me"), http.StatusUnauthorized)
	})

	t.Run("anonymous me and unlink identities", func(t *testing.T) {
		mustStatus(t, (&authClient{t: t, h: h, master: master}).get("/api/auth/me"), http.StatusUnauthorized)
		me := mustJSON[struct {
			User authUser `json:"user"`
		}](t, owner.get("/api/auth/me")).User
		if err := s.Accounts.LinkIdentity(t.Context(), me.ID, auth.ExternalIdentity{Provider: "oidc:https://github.com", Subject: "12345"}); err != nil {
			t.Fatal(err)
		}
		me = mustJSON[struct {
			User authUser `json:"user"`
		}](t, owner.get("/api/auth/me")).User
		if len(me.Linked) != 2 {
			t.Fatalf("linked = %+v, want 2", me.Linked)
		}
		var extID, pwdID string
		for _, l := range me.Linked {
			if l.Provider == store.ProviderPassword {
				pwdID = l.ID
			} else {
				extID = l.ID
			}
		}
		mustStatus(t, owner.del("/api/auth/identities/"+extID), http.StatusNoContent)
		mustStatus(t, owner.del("/api/auth/identities/"+pwdID), http.StatusConflict)
		mustStatus(t, owner.del("/api/auth/identities/01NOPE000000000000000000"), http.StatusNotFound)
		mustStatus(t, (&authClient{t: t, h: h, master: master}).del("/api/auth/identities/"+pwdID), http.StatusUnauthorized)
	})

	t.Run("login attempts rate limited", func(t *testing.T) {
		c := &authClient{t: t, h: h, master: master}
		for range 40 {
			if c.post("/api/auth/login", `{"email":"owner@example.com","password":"wrong"}`).Code == http.StatusTooManyRequests {
				return
			}
		}
		t.Fatal("repeated failed logins were never rate limited")
	})
}

func TestLoginLinkAndDisabledAuth(t *testing.T) {
	t.Run("disabled without accounts", func(t *testing.T) {
		s, master := newTestServer(t)
		c := &authClient{t: t, h: s.Handler(), master: master}
		st := decodeAuthStatus(t, c.get("/api/auth/status"))
		if st.NeedsBootstrap || st.Authenticated || len(st.Providers) != 0 {
			t.Fatalf("standalone status = %+v", st)
		}
		for _, tc := range []struct{ method, path, body string }{
			{http.MethodPost, "/api/auth/login", `{"email":"a@b.c","password":"whatever"}`},
			{http.MethodGet, "/api/auth/oidc/start", ""},
			{http.MethodPost, "/api/auth/login-link", `{"token":"` + strings.Repeat("0", 64) + `"}`},
		} {
			mustStatus(t, c.do(tc.method, tc.path, tc.body), http.StatusNotFound)
			if c.cookie != nil {
				t.Fatal("accountless endpoint issued session")
			}
		}
	})

	s, master, code := newAuthTestServer(t)
	h := s.Handler()
	claimOwner(t, &authClient{t: t, h: h, master: master}, code)
	user, _, err := s.Store.UserByIdentity(t.Context(), store.ProviderPassword, "owner@example.com")
	if err != nil {
		t.Fatal(err)
	}
	link, err := s.Accounts.IssueLoginLink(t.Context(), user.ID)
	if err != nil {
		t.Fatal(err)
	}

	c := &authClient{t: t, h: h, master: master}
	mustStatus(t, c.post("/api/auth/login-link", `{"token":"`+link.Token+`"}`), http.StatusOK)
	if c.cookie == nil {
		t.Fatal("valid link issued no cookie")
	}
	mustStatus(t, c.get("/api/auth/me"), http.StatusOK)

	// Replay keeps existing session and answers login_link_invalid.
	reuse := c.post("/api/auth/login-link", `{"token":"`+link.Token+`"}`)
	mustStatus(t, reuse, http.StatusUnauthorized)
	if got := mustJSON[map[string]string](t, reuse)["code"]; got != "login_link_invalid" || c.cookie == nil {
		t.Fatalf("reuse code=%q cookie=%v", got, c.cookie)
	}

	anon := &authClient{t: t, h: h, master: master}
	mustStatus(t, anon.from("203.0.113.10:1234", http.MethodPost, "/api/auth/login-link", "{not json"), http.StatusBadRequest)
	unknown := `{"token":"` + strings.Repeat("0", 64) + `"}`
	for i := range 20 {
		rec := anon.from("203.0.113.11:1234", http.MethodPost, "/api/auth/login-link", unknown)
		mustStatus(t, rec, http.StatusUnauthorized)
		if i == 0 && mustJSON[map[string]string](t, rec)["code"] != "login_link_invalid" {
			t.Fatalf("unexpected code: %s", rec.Body.String())
		}
	}
	limited := anon.from("203.0.113.11:1234", http.MethodPost, "/api/auth/login-link", unknown)
	mustStatus(t, limited, http.StatusTooManyRequests)
	if mustJSON[map[string]string](t, limited)["code"] != "rate_limited" || anon.cookie != nil {
		t.Fatalf("rate limit = %s cookie=%v", limited.Body.String(), anon.cookie)
	}
}

func TestAuthRedirectSafetyAndErrorCodes(t *testing.T) {
	t.Run("safeReturnTo", func(t *testing.T) {
		cases := map[string]string{
			"": "/", "/sessions": "/sessions", "/sessions?tab=active": "/sessions?tab=active",
			"//evil.example.com": "/", "//evil.example.com/path": "/", "/\\evil.example.com": "/",
			"https://evil.example.com": "/", "javascript:alert(1)": "/", "  /settings  ": "/settings",
			"/%09/evil.example.com": "/", "/%0d%0a/evil.example.com": "/", "/%00evil.example.com": "/",
			"/%7fevil.example.com": "/", "/%2F/evil.example.com": "/", "/%2f%2fevil.example.com": "/",
			"/%5Cevil.example.com": "/", "/%2509/evil.example.com": "/", "/a%zz": "/",
			"/%80evil.example.com": "/", "/a%25b": "/", "/\t/evil.example.com": "/",
			"/caf%C3%A9": "/caf%C3%A9", "/tasks/a%20b": "/tasks/a%20b",
			"/tasks/t1?panel=files&file=a%20b.html#frag": "/tasks/t1?panel=files&file=a%20b.html#frag",
			"/tasks/t1?panel=files&file=src%2Fa%20b.ts":  "/tasks/t1?panel=files&file=src%2Fa%20b.ts",
			"/settings": "/settings",
		}
		for in, want := range cases {
			if got := safeReturnTo(in); got != want {
				t.Errorf("safeReturnTo(%q) = %q, want %q", in, got, want)
			}
		}
	})

	t.Run("params and error before fragment", func(t *testing.T) {
		for _, tc := range []struct{ in, want string }{
			{"/sessions", "/sessions?auth_notice=signed-in"},
			{"/sessions?tab=active", "/sessions?tab=active&auth_notice=signed-in"},
			{"/tasks/t1#frag", "/tasks/t1?auth_notice=signed-in#frag"},
			{"/tasks/t1?panel=files&file=a%20b.html#frag", "/tasks/t1?panel=files&file=a%20b.html&auth_notice=signed-in#frag"},
		} {
			if got := withAuthNotice(tc.in, "signed-in"); got != tc.want {
				t.Errorf("withAuthNotice(%q) = %q, want %q", tc.in, got, tc.want)
			}
		}
		rec := httptest.NewRecorder()
		(&Server{}).redirectAuthError(rec, httptest.NewRequest(http.MethodGet, "/api/auth/oidc/callback", nil),
			"/tasks/t1?panel=files&file=a%20b.html#frag", "provider_error", "try again")
		if got, want := rec.Header().Get("Location"), "/tasks/t1?panel=files&file=a%20b.html&auth_error=try+again&auth_error_code=provider_error#frag"; got != want {
			t.Fatalf("redirectAuthError = %q, want %q", got, want)
		}
	})

	t.Run("auth error codes and messages", func(t *testing.T) {
		cases := []struct {
			err  error
			code string
		}{
			{auth.ErrInvalidCredentials, "invalid_credentials"},
			{auth.ErrBootstrapUnavailable, "claim_code_invalid"},
			{auth.ErrInviteUnavailable, "invite_invalid"},
			{auth.ErrLoginLinkUnavailable, "login_link_invalid"},
			{auth.ErrRegistrationClosed, "registration_closed"},
			{auth.ErrIdentityNotLinked, "identity_not_linked"},
			{auth.ErrWeakPassword, "weak_password"},
			{auth.ErrIdentityTaken, "identity_taken"},
			{auth.ErrEmailTaken, "email_taken"},
		}
		generic := authErrorMessage(errors.New("something nothing maps"))
		seen := map[string]string{}
		for _, tc := range cases {
			if got := authErrorCode(tc.err); got != tc.code {
				t.Errorf("authErrorCode(%v) = %q, want %q", tc.err, got, tc.code)
			}
			msg := authErrorMessage(tc.err)
			if msg == "" || msg == generic {
				t.Errorf("missing specific message for %v: %q", tc.err, msg)
			}
			if prev, dup := seen[msg]; dup {
				t.Errorf("%v and %v share message %q", prev, tc.err, msg)
			}
			seen[msg] = tc.err.Error()
		}
		unknown := errors.New("internal detail")
		if got := authErrorCode(unknown); got != "sign_in_failed" {
			t.Errorf("unknown code = %q", got)
		}
		if body := authError(unknown); body["error"] != generic {
			t.Errorf("unknown msg = %q, want %q", body["error"], generic)
		}
	})
}

func TestRoleAccessAndMasterTokenBoundary(t *testing.T) {
	s, master, code := newAuthTestServer(t)
	s.Token = master
	h := s.Handler()

	owner := &authClient{t: t, h: h}
	claimOwner(t, owner, code)
	member := joinMember(t, s, h, "role-member", "member@example.com")
	const devTok = "0011223344556677889900112233445566778899001122334455667788990011"
	seedDeviceCred(t, s, "device-test", devTok)
	device := &authClient{t: t, h: h, master: devTok}
	masterClient := &authClient{t: t, h: h, master: master}
	anon := &authClient{t: t, h: h}

	mustStatus(t, anon.get("/api/settings"), http.StatusUnauthorized)
	mustStatus(t, owner.get("/api/settings"), http.StatusOK)
	mustStatus(t, owner.put("/api/settings", `{"ui.base_url":"http://example.test:7777"}`), http.StatusOK)
	mustStatus(t, masterClient.get("/api/settings"), http.StatusOK)

	// Owner session never sees master token; master itself does.
	ownerSettings := mustJSON[map[string]any](t, owner.get("/api/settings"))
	if tok, _ := ownerSettings["token"].(string); tok != "" {
		t.Fatal("owner session leaked master token")
	}
	if connect, _ := ownerSettings["connect_url"].(string); strings.Contains(connect, "token=") {
		t.Fatalf("connect_url leaked token: %q", connect)
	}
	if tok, _ := mustJSON[map[string]any](t, masterClient.get("/api/settings"))["token"].(string); tok != master {
		t.Fatalf("master token withheld from master: %q", tok)
	}

	// Device and member access checks.
	mustStatus(t, device.get("/api/tasks"), http.StatusOK)
	mustStatus(t, member.get("/api/tasks"), http.StatusOK)
	for _, path := range []string{"/api/settings", "/api/devices"} {
		mustStatus(t, device.get(path), http.StatusForbidden)
		mustStatus(t, member.get(path), http.StatusForbidden)
	}
	mustStatus(t, member.put("/api/settings", `{"ui.base_url":"http://example.test:7777"}`), http.StatusForbidden)

	// Holder-only & unowned-task routes forbidden to member, allowed to owner (and device for read routes).
	for _, tc := range []struct {
		method, path, body string
		deviceOK, ownerOK  bool
	}{
		{http.MethodGet, "/api/machines", "", false, true},
		{http.MethodGet, "/api/machines/self/dirs?path=/", "", false, true},
		{http.MethodGet, "/api/machines/self/repo/branches?url=https://github.com/owner/repo", "", false, true},
		{http.MethodPost, "/api/machines/self/repo/prepare", `{"url":"https://github.com/owner/repo"}`, false, true},
		{http.MethodPost, "/api/git/checkout", `{"cwd":"/tmp","branch":"main"}`, false, true},
		{http.MethodGet, "/api/projects", "", true, true},
		{http.MethodGet, "/api/routines", "", true, true},
		{http.MethodGet, "/api/routines/unread-count", "", false, true},
		{http.MethodGet, "/api/artifacts", "", true, true},
		{http.MethodGet, "/api/agent-sessions", "", true, true},
		{http.MethodGet, "/api/recent-cwds", "", false, true},
		{http.MethodGet, "/api/usage/summary", "", false, true},
		{http.MethodGet, "/api/git/branches?cwd=/tmp", "", false, true},
		{http.MethodGet, "/api/workers", "", false, true},
		{http.MethodGet, "/api/connectors", "", false, true},
		{http.MethodGet, "/api/agents/management", "", false, true},
		{http.MethodGet, "/api/agent-providers", "", false, true},
		{http.MethodPost, "/api/routines/preview", `{"recurrence":"{\"kind\":\"daily\",\"hour\":9,\"minute\":0}"}`, false, true},
		{http.MethodPost, "/api/routines", "", false, true},
		{http.MethodPatch, "/api/routines/routine-1", "", false, true},
		{http.MethodPost, "/api/routines/routine-1/run-now", "", false, true},
		{http.MethodPost, "/api/agent-sessions/import", "", false, true},
		{http.MethodPost, "/api/agent-sessions/session-1/attach", "", false, true},
		{http.MethodPost, "/api/projects", "", false, true},
	} {
		mustStatus(t, member.do(tc.method, tc.path, tc.body), http.StatusForbidden)
		if tc.ownerOK && owner.do(tc.method, tc.path, tc.body).Code == http.StatusForbidden {
			t.Fatalf("owner refused %s %s", tc.method, tc.path)
		}
		if tc.deviceOK && device.do(tc.method, tc.path, tc.body).Code == http.StatusForbidden {
			t.Fatalf("paired device refused %s %s", tc.method, tc.path)
		}
	}
}

func TestTaskAndApprovalOwnership(t *testing.T) {
	s, _, code := newAuthTestServer(t)
	h := s.Handler()
	owner := &authClient{t: t, h: h}
	claimOwner(t, owner, code)
	member := joinMember(t, s, h, "gate-member", "gate@example.com")
	other := joinMember(t, s, h, "gate-other", "other@example.com")

	// Owner sees unowned tasks and creates owned tasks; members are isolated.
	seedTask(t, s.Store, "task-unowned", func(tk *store.Task) { tk.Status = "queued" })
	mustStatus(t, owner.get("/api/tasks/task-unowned"), http.StatusOK)

	created := mustJSON[store.Task](t, owner.post("/api/tasks", `{"agent":"claude-code","cwd":"/tmp/project","prompt":"owner work"}`))
	if created.OwnerUserID == "" {
		t.Fatal("owner task missing OwnerUserID")
	}
	if got := mustJSON[[]store.Task](t, member.get("/api/tasks")); len(got) != 0 {
		t.Fatalf("member saw owner's tasks: %+v", got)
	}
	for _, tc := range []struct{ method, path string }{
		{http.MethodGet, "/api/tasks/" + created.ID},
		{http.MethodGet, "/api/tasks/" + created.ID + "/events"},
		{http.MethodPost, "/api/tasks/" + created.ID + "/cancel"},
	} {
		mustStatus(t, member.do(tc.method, tc.path, nil), http.StatusNotFound)
	}
	mustStatus(t, owner.get("/api/tasks/"+created.ID), http.StatusOK)

	memberDir := registerProject(t, s, "member-project")
	memberTask := mustJSON[store.Task](t, member.post("/api/tasks", `{"agent":"claude-code","cwd":"`+memberDir+`","prompt":"member work"}`))
	mustStatus(t, member.get("/api/tasks/"+memberTask.ID), http.StatusOK)
	mustStatus(t, other.get("/api/tasks/"+memberTask.ID), http.StatusNotFound)

	// Approval gate follows task ownership.
	seedTask(t, s.Store, "task-gate-member", func(tk *store.Task) { tk.Status = "running"; tk.OwnerUserID = "gate-member" })
	seedTask(t, s.Store, "task-gate-owner", func(tk *store.Task) { tk.Status = "running" })
	for _, pair := range [][2]string{{"approval-member", "task-gate-member"}, {"approval-owner", "task-gate-owner"}} {
		if err := s.Store.InsertApproval(t.Context(), store.Approval{
			ID: pair[0], TaskID: pair[1], Kind: "tool_use", Payload: []byte(`{"tool":"Bash"}`), CreatedAt: time.Now().UnixMilli(),
		}); err != nil {
			t.Fatal(err)
		}
	}
	list := mustJSON[[]store.Approval](t, member.get("/api/approvals"))
	if len(list) != 1 || list[0].ID != "approval-member" {
		t.Fatalf("member approvals = %+v", list)
	}
	mustStatus(t, member.post("/api/approvals/approval-owner/decision", `{"decision":"approved"}`), http.StatusNotFound)
	mustStatus(t, member.post("/api/approvals/approval-member/decision", `{"decision":"approved"}`), http.StatusOK)
	mustStatus(t, member.post("/api/user-questions/some-id/answer", `{"answer":"yes"}`), http.StatusNotFound)
	mustStatus(t, owner.get("/api/approvals"), http.StatusOK)

	const devTok = "0011223344556677889900112233445566778899001122334455667788990011"
	seedDeviceCred(t, s, "device-gate", devTok)
	mustStatus(t, (&authClient{t: t, h: h, master: devTok}).get("/api/approvals"), http.StatusOK)
}

func TestLoginCodeExchangeAndOIDCFlows(t *testing.T) {
	s, master, code := newAuthTestServer(t)
	h := s.Handler()
	claimOwner(t, &authClient{t: t, h: h, master: master}, code)
	user, _, err := s.Store.UserByIdentity(context.Background(), store.ProviderPassword, "owner@example.com")
	if err != nil {
		t.Fatal(err)
	}

	t.Run("login-code single use and device binding", func(t *testing.T) {
		lc, err := s.Accounts.NewLoginCode(context.Background(), user.ID, "device-key-1")
		if err != nil {
			t.Fatal(err)
		}
		wrong := (&authClient{t: t, h: h, master: master}).post("/api/auth/login-code/exchange", `{"code":"`+lc.Token+`","device_key":"device-key-2"}`)
		mustStatus(t, wrong, http.StatusUnauthorized)
		if mustJSON[map[string]string](t, wrong)["code"] != "login_code_invalid" {
			t.Fatalf("wrong device body = %s", wrong.Body.String())
		}

		app := &authClient{t: t, h: h, master: master}
		exch := mustJSON[struct {
			LoginToken string `json:"login_token"`
		}](t, app.post("/api/auth/login-code/exchange", `{"code":"`+lc.Token+`","device_key":"device-key-1"}`))
		if len(exch.LoginToken) != 64 {
			t.Fatalf("login_token = %q", exch.LoginToken)
		}
		mustStatus(t, app.post("/api/auth/login-link", `{"token":"`+exch.LoginToken+`"}`), http.StatusOK)

		replay := app.post("/api/auth/login-code/exchange", `{"code":"`+lc.Token+`","device_key":"device-key-1"}`)
		mustStatus(t, replay, http.StatusUnauthorized)
		if mustJSON[map[string]string](t, replay)["code"] != "login_code_invalid" {
			t.Fatalf("replay = %s", replay.Body.String())
		}
	})

	t.Run("OIDC app callback success and provider error", func(t *testing.T) {
		idp := newOIDCFakeIdP(t, "kin-client")
		idp.SetClaims(map[string]any{"email": "owner@example.com", "email_verified": true, "name": "The Owner"})
		provider, err := auth.NewOIDCProvider(context.Background(), auth.OIDCConfig{
			Issuer: idp.Issuer(), ClientID: "kin-client", ClientSecret: "secret",
			RedirectURL: "https://kin.example.com/api/auth/oidc/callback",
		})
		if err != nil {
			t.Fatal(err)
		}
		s.OIDC = provider
		if err := s.Accounts.LinkIdentity(context.Background(), user.ID, auth.ExternalIdentity{
			Provider: provider.Config().ProviderKey(), Subject: "subject-1",
			Email: "owner@example.com", EmailVerified: true, Label: "Test",
		}); err != nil {
			t.Fatal(err)
		}

		rec := (&authClient{t: t, h: h, master: master}).get("/api/auth/oidc/start?device_key=device-key-1")
		mustStatus(t, rec, http.StatusFound)
		loc := rec.Header().Get("Location")
		if pu, _ := url.Parse(loc); pu.Query().Get("device_key") != "" {
			t.Fatal("provider URL leaked device_key")
		}
		state, authCode := idp.complete(t, loc)
		cb := &authClient{t: t, h: h, master: master}
		cbRec := cb.get("/api/auth/oidc/callback?state=" + url.QueryEscape(state) + "&code=" + url.QueryEscape(authCode))
		mustStatus(t, cbRec, http.StatusFound)
		u, err := url.Parse(cbRec.Header().Get("Location"))
		if err != nil || u.Scheme != "kin" || u.Host != "auth-callback" || u.Query().Get("device_key") != "" || len(u.Query().Get("code")) != 64 || cb.cookie != nil {
			t.Fatalf("bad success callback redirect=%q cookie=%v err=%v", cbRec.Header().Get("Location"), cb.cookie, err)
		}
		exch := &authClient{t: t, h: h, master: master}
		tok := mustJSON[struct {
			LoginToken string `json:"login_token"`
		}](t, exch.post("/api/auth/login-code/exchange", `{"code":"`+u.Query().Get("code")+`","device_key":"device-key-1"}`))
		mustStatus(t, exch.post("/api/auth/login-link", `{"token":"`+tok.LoginToken+`"}`), http.StatusOK)
		if exch.cookie == nil {
			t.Fatal("spending exchanged link did not open session")
		}

		// Provider error routes back to app with device_key attribution; unknown state stays in browser.
		errStart := (&authClient{t: t, h: h, master: master}).get("/api/auth/oidc/start?device_key=device-key-2")
		mustStatus(t, errStart, http.StatusFound)
		eu, _ := url.Parse(errStart.Header().Get("Location"))
		errCB := &authClient{t: t, h: h, master: master}
		errRec := errCB.get("/api/auth/oidc/callback?state=" + url.QueryEscape(eu.Query().Get("state")) + "&error=access_denied")
		mustStatus(t, errRec, http.StatusFound)
		ru, _ := url.Parse(errRec.Header().Get("Location"))
		if ru.Scheme != "kin" || ru.Host != "auth-callback" || ru.Query().Get("error") != "provider_error" || ru.Query().Get("device_key") != "device-key-2" || errCB.cookie != nil {
			t.Fatalf("bad error redirect=%q cookie=%v", errRec.Header().Get("Location"), errCB.cookie)
		}
		unknownRec := (&authClient{t: t, h: h, master: master}).get("/api/auth/oidc/callback?state=not-a-state&error=access_denied")
		mustStatus(t, unknownRec, http.StatusFound)
		if target := unknownRec.Header().Get("Location"); strings.HasPrefix(target, "kin://") || !strings.Contains(target, "auth_error") {
			t.Fatalf("unknown state redirect = %q", target)
		}
	})
}

type steppedClock struct{ now time.Time }

func (c *steppedClock) Now() time.Time { return c.now }

func TestAUsedSessionReissuesTheBrowserCookie(t *testing.T) {
	s, master := newTestServer(t)
	clock := &steppedClock{now: time.Now()}
	s.Accounts = auth.New(s.Store, auth.Config{Now: clock.Now})
	code, err := s.Accounts.IssueBootstrapCode(t.Context())
	if err != nil {
		t.Fatal(err)
	}
	h := s.Handler()
	owner := &authClient{t: t, h: h, master: master}
	claimOwner(t, owner, code)
	bare := &authClient{t: t, h: h, cookie: owner.cookie}

	sessionCookieOn := func(rec *httptest.ResponseRecorder) *http.Cookie {
		for _, c := range rec.Result().Cookies() {
			if c.Name == remote.SessionCookieName {
				return c
			}
		}
		return nil
	}

	clock.now = clock.now.Add(2 * time.Hour)
	rec := bare.get("/api/tasks")
	mustStatus(t, rec, http.StatusOK)
	renewed := sessionCookieOn(rec)
	if renewed == nil || renewed.Value != owner.cookie.Value {
		t.Fatalf("renewed = %+v", renewed)
	}
	wantExp := (clock.now.UnixMilli() + auth.DefaultSessionTTL.Milliseconds()) / 1000
	if renewed.Expires.Unix() != wantExp {
		t.Fatalf("expires %d, want %d", renewed.Expires.Unix(), wantExp)
	}
	if got := sessionCookieOn(bare.get("/api/tasks")); got != nil {
		t.Fatalf("reissued inside touch window: %v", got)
	}
	clock.now = clock.now.Add(61 * time.Minute)
	again := sessionCookieOn(bare.get("/api/tasks"))
	wantExp = (clock.now.UnixMilli() + auth.DefaultSessionTTL.Milliseconds()) / 1000
	if again == nil || again.Expires.Unix() != wantExp {
		t.Fatalf("after touch window = %+v, want %d", again, wantExp)
	}
}
