package api

import (
	"context"
	"net/http"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/apns"
	"github.com/vuuihc/openkin/internal/remote"
	"github.com/vuuihc/openkin/internal/store"
)

type scriptedAPNs struct {
	mu      sync.Mutex
	result  apns.Result
	tokens  []string
	payload []apns.Notification
}

func (f *scriptedAPNs) Configured() bool { return true }
func (f *scriptedAPNs) Send(_ context.Context, token string, _ apns.Environment, n apns.Notification) apns.Result {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.tokens = append(f.tokens, token)
	f.payload = append(f.payload, n)
	return f.result
}
func (f *scriptedAPNs) sent() ([]string, []apns.Notification) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.tokens...), append([]apns.Notification(nil), f.payload...)
}

const testAPNsToken = "aabbccdd00112233445566778899aabbccddeeff00112233445566778899aabb"

func TestPushDeviceRegistrationAndValidation(t *testing.T) {
	t.Run("validation rejects bad payloads without echoing token", func(t *testing.T) {
		s, token := newTestServer(t)
		h := s.Handler()
		for _, tc := range []struct{ name, body string }{
			{"invalid json", `{`},
			{"short install", `{"install_id":"short","platform":"ios","token":"` + testAPNsToken + `","environment":"sandbox"}`},
			{"install punctuation", `{"install_id":"has space here","platform":"ios","token":"` + testAPNsToken + `","environment":"sandbox"}`},
			{"wrong platform", `{"install_id":"install-0001","platform":"android","token":"` + testAPNsToken + `","environment":"sandbox"}`},
			{"short token", `{"install_id":"install-0001","platform":"ios","token":"abcd","environment":"sandbox"}`},
			{"non-hex token", `{"install_id":"install-0001","platform":"ios","token":"` + strings.Repeat("zz", 32) + `","environment":"sandbox"}`},
			{"missing environment", `{"install_id":"install-0001","platform":"ios","token":"` + testAPNsToken + `"}`},
			{"wrong environment", `{"install_id":"install-0001","platform":"ios","token":"` + testAPNsToken + `","environment":"staging"}`},
			{"long name", `{"install_id":"install-0001","platform":"ios","token":"` + testAPNsToken + `","environment":"sandbox","name":"` + strings.Repeat("n", 101) + `"}`},
		} {
			t.Run(tc.name, func(t *testing.T) {
				rec := doHTTP(t, h, http.MethodPost, "/api/push/devices", token, tc.body)
				mustStatus(t, rec, http.StatusBadRequest)
				if strings.Contains(rec.Body.String(), testAPNsToken) {
					t.Fatal("echoed token")
				}
			})
		}
		if n, err := s.Store.CountPushDevices(t.Context()); err != nil || n != 0 {
			t.Fatalf("count=%d err=%v", n, err)
		}
	})

	t.Run("member principal without session refused", func(t *testing.T) {
		s, _ := newTestServer(t)
		s.Auth.SetSessionLookup(func(_ context.Context, tok string) (remote.Principal, bool) {
			if tok != "session-value" {
				return remote.Principal{}, false
			}
			return remote.Principal{Kind: remote.PrincipalUser, UserID: "user-1", Role: store.RoleMember}, true
		})
		rec := doHTTP(t, s.Handler(), http.MethodPost, "/api/push/devices", "",
			`{"install_id":"install-phone","platform":"ios","token":"`+testAPNsToken+`","environment":"sandbox"}`,
			func(r *http.Request) {
				r.AddCookie(&http.Cookie{Name: remote.SessionCookieName, Value: "session-value"})
			})
		mustStatus(t, rec, http.StatusInternalServerError)
		if n, _ := s.Store.CountPushDevices(t.Context()); n != 0 {
			t.Fatalf("count=%d", n)
		}
	})

	t.Run("register reregister list credentials and delete", func(t *testing.T) {
		s, token := newTestServer(t)
		h := s.Handler()

		created := doJSON[struct{ ID string }](t, h, http.MethodPost, "/api/push/devices", token,
			`{"install_id":"install-0001","platform":"ios","token":"`+testAPNsToken+`","environment":"sandbox","name":"iPhone"}`, http.StatusCreated)
		newTok := strings.Repeat("1a", 32)
		again := doJSON[struct{ ID string }](t, h, http.MethodPost, "/api/push/devices", token,
			`{"install_id":"install-0001","platform":"ios","token":"`+newTok+`","environment":"production","name":"iPhone"}`, http.StatusCreated)
		if created.ID == "" || again.ID != created.ID {
			t.Fatalf("ids %q -> %q", created.ID, again.ID)
		}
		if devs, err := s.Store.ListPushDevices(t.Context()); err != nil || len(devs) != 1 || devs[0].Token != newTok || devs[0].Environment != "production" {
			t.Fatalf("devs=%+v err=%v", devs, err)
		}

		// List omits token and reflects APNs credentials presence + dynamic APNsFor.
		for k, v := range map[string]string{apns.KeyKeyID: "KEY123", apns.KeyTeamID: "TEAM123", apns.KeyTopic: "dev.openkin.ios"} {
			if err := s.Store.SetSetting(t.Context(), k, v); err != nil {
				t.Fatal(err)
			}
		}
		rec := doHTTP(t, h, http.MethodGet, "/api/push/devices", token, nil)
		mustStatus(t, rec, http.StatusOK)
		if strings.Contains(rec.Body.String(), newTok) {
			t.Fatal("list leaked token")
		}
		out := mustJSON[pushDevicesResponse](t, rec)
		if !out.APNsConfigured || len(out.Devices) != 1 || out.Devices[0].Name != "iPhone" || out.Devices[0].Environment != "production" {
			t.Fatalf("out=%+v", out)
		}
		if err := s.Store.DeleteSettings(t.Context(), apns.KeyKeyID, apns.KeyTeamID, apns.KeyTopic); err != nil {
			t.Fatal(err)
		}
		if out2 := doJSON[pushDevicesResponse](t, h, http.MethodGet, "/api/push/devices", token, nil, http.StatusOK); out2.APNsConfigured {
			t.Fatal("apns_configured=true without credentials")
		}

		// APNsFor picks up credentials loaded after startup.
		fake := &scriptedAPNs{result: apns.Result{OK: true, Status: http.StatusOK}}
		s.APNsFor = func(context.Context) (APNsSender, error) { return fake, nil }
		testResp := doJSON[pushTestResponse](t, h, http.MethodPost, "/api/push/devices/test", token, `{"id":"`+created.ID+`"}`, http.StatusOK)
		if tokens, _ := fake.sent(); !testResp.OK || len(tokens) != 1 || tokens[0] != newTok {
			t.Fatalf("test=%+v tokens=%v", testResp, tokens)
		}

		mustStatus(t, doHTTP(t, h, http.MethodDelete, "/api/push/devices/missing", token, nil), http.StatusNotFound)
		mustStatus(t, doHTTP(t, h, http.MethodDelete, "/api/push/devices/"+created.ID, token, nil), http.StatusNoContent)
		mustStatus(t, doHTTP(t, h, http.MethodDelete, "/api/push/devices/"+created.ID, token, nil), http.StatusNotFound)
	})
}

func TestPushDeviceTestResultsAndStoreErrors(t *testing.T) {
	s, token := newTestServer(t)
	h := s.Handler()
	created := doJSON[struct{ ID string }](t, h, http.MethodPost, "/api/push/devices", token,
		`{"install_id":"install-0001","platform":"ios","token":"`+testAPNsToken+`","environment":"sandbox"}`, http.StatusCreated)
	testBody := `{"id":"` + created.ID + `"}`

	unconf := doJSON[pushTestResponse](t, h, http.MethodPost, "/api/push/devices/test", token, testBody, http.StatusOK)
	if unconf.Configured || unconf.OK || len(unconf.Results) != 0 {
		t.Fatalf("unconfigured=%+v", unconf)
	}

	fake := &scriptedAPNs{result: apns.Result{OK: true, Status: http.StatusOK}}
	s.APNs = fake
	ok := doJSON[pushTestResponse](t, h, http.MethodPost, "/api/push/devices/test", token, testBody, http.StatusOK)
	_, payloads := fake.sent()
	dev, err := s.Store.GetPushDevice(t.Context(), created.ID)
	if !ok.OK || !ok.Configured || payloads[0].Kind != "test" || payloads[0].URL != "/settings" || err != nil || dev.LastOKAt == 0 || dev.LastError != "" {
		t.Fatalf("ok=%+v payloads=%+v dev=%+v err=%v", ok, payloads, dev, err)
	}

	fake.mu.Lock()
	fake.result = apns.Result{Status: http.StatusServiceUnavailable, Reason: "ServiceUnavailable"}
	fake.mu.Unlock()
	mustStatus(t, doHTTP(t, h, http.MethodPost, "/api/push/devices/test", token, testBody), http.StatusOK)
	if dev, _ := s.Store.GetPushDevice(t.Context(), created.ID); dev.LastError != "ServiceUnavailable" || dev.LastAttemptAt == 0 {
		t.Fatalf("failure dev=%+v", dev)
	}

	fake.mu.Lock()
	fake.result = apns.Result{Status: http.StatusGone, Reason: "Unregistered", Expired: true}
	fake.mu.Unlock()
	expired := doJSON[pushTestResponse](t, h, http.MethodPost, "/api/push/devices/test", token, testBody, http.StatusOK)
	if expired.OK || expired.Results[0].Error != "Unregistered" || expired.Results[0].Status != "" {
		t.Fatalf("expired=%+v", expired)
	}
	if _, err := s.Store.GetPushDevice(t.Context(), created.ID); err == nil {
		t.Fatal("expired device still registered")
	}

	// Store failure returns 500 rather than 404.
	_ = s.Store.Close()
	for _, tc := range []struct{ method, path, body string }{
		{http.MethodGet, "/api/push/devices", ""},
		{http.MethodDelete, "/api/push/devices/" + created.ID, ""},
		{http.MethodPost, "/api/push/devices/test", testBody},
	} {
		mustStatus(t, doHTTP(t, h, tc.method, tc.path, token, tc.body), http.StatusInternalServerError)
	}
}

func TestPushDeviceAuthScopingSessionAndStaticRoutes(t *testing.T) {
	t.Run("auth required and static contract", func(t *testing.T) {
		s, token := newTestServer(t)
		s.Static = http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "text/html")
			_, _ = w.Write([]byte("<!doctype html>"))
		})
		h := s.Handler()
		for _, tc := range []struct{ method, path string }{
			{http.MethodGet, "/api/push/devices"}, {http.MethodPost, "/api/push/devices"},
			{http.MethodDelete, "/api/push/devices/x"}, {http.MethodPost, "/api/push/devices/test"},
		} {
			mustStatus(t, doHTTP(t, h, tc.method, tc.path, "", "{}"), http.StatusUnauthorized)
		}
		for _, tc := range []struct{ method, path string }{
			{http.MethodGet, "/api/push/config"}, {http.MethodPost, "/api/push/subscribe"},
			{http.MethodDelete, "/api/push/subscribe"}, {http.MethodPost, "/api/push/test"},
		} {
			rec := doHTTP(t, h, tc.method, tc.path, token, "{}")
			mustStatus(t, rec, http.StatusNotFound)
			if strings.Contains(rec.Body.String(), "<!doctype html>") {
				t.Fatalf("%s %s fell through to SPA", tc.method, tc.path)
			}
		}
		badMethod := doHTTP(t, h, http.MethodGet, "/api/push/devices/test", token, nil)
		mustStatus(t, badMethod, http.StatusMethodNotAllowed)
		if strings.Contains(badMethod.Body.String(), "<!doctype html>") {
			t.Fatal("405 fell through to SPA")
		}
		spa := doHTTP(t, h, http.MethodGet, "/inbox", token, nil)
		mustStatus(t, spa, http.StatusOK)
		if !strings.Contains(spa.Body.String(), "<!doctype html>") {
			t.Fatalf("inbox=%s", spa.Body.String())
		}
	})

	t.Run("member scoping, sign-out cleanup, and dead session 410", func(t *testing.T) {
		s, master, code := newAuthTestServer(t)
		fake := &scriptedAPNs{result: apns.Result{OK: true}}
		s.APNs = fake
		h := s.Handler()
		owner := &authClient{t: t, h: h, master: master}
		claimOwner(t, owner, code)

		member := joinMember(t, s, h, "member-account", "member@example.com")
		if _, err := s.Store.SavePushDevice(t.Context(), store.PushDevice{
			ID: "pd1", InstallID: "install-0001", Platform: "ios", Token: testAPNsToken,
			Environment: "sandbox", UpdatedAt: time.Now().UnixMilli(),
		}); err != nil {
			t.Fatal(err)
		}
		if rec := member.get("/api/push/devices"); rec.Code != http.StatusOK || strings.Contains(rec.Body.String(), `"pd1"`) {
			t.Fatalf("member list=%d %s", rec.Code, rec.Body.String())
		}
		mustStatus(t, member.del("/api/push/devices/pd1"), http.StatusForbidden)
		mustStatus(t, member.post("/api/push/devices/test", `{"id":"pd1"}`), http.StatusForbidden)
		memDev := mustJSON[struct{ ID string }](t, member.post("/api/push/devices",
			`{"install_id":"install-member","platform":"ios","token":"`+strings.Repeat("2b", 32)+`","environment":"sandbox"}`))
		if d, err := s.Store.GetPushDevice(t.Context(), memDev.ID); err != nil || d.OwnerUserID == "" {
			t.Fatalf("member device=%+v err=%v", d, err)
		}
		_ = member.del("/api/push/devices/" + memDev.ID)
		_, _ = s.Store.DB().ExecContext(t.Context(), `DELETE FROM push_devices WHERE id = 'pd1'`)

		// Phone login registration bound to session; logout deletes it.
		phone := &authClient{t: t, h: h}
		mustStatus(t, phone.post("/api/auth/login", `{"email":"owner@example.com","password":"hunter2hunter2"}`), http.StatusOK)
		phoneBody := `{"install_id":"install-phone","platform":"ios","token":"` + testAPNsToken + `","environment":"sandbox","name":"iPhone"}`
		mustStatus(t, phone.post("/api/push/devices", phoneBody), http.StatusCreated)
		devs, _ := s.Store.ListPushDevices(t.Context())
		if len(devs) != 1 || devs[0].OwnerUserID == "" || devs[0].OwnerSessionID == "" || !s.Store.AuthSessionLive(t.Context(), devs[0].OwnerSessionID) {
			t.Fatalf("phone devs=%+v", devs)
		}
		sessID := devs[0].OwnerSessionID
		mustStatus(t, phone.post("/api/auth/logout", nil), http.StatusOK)
		if rem, _ := s.Store.ListPushDevices(t.Context()); len(rem) != 0 || s.Store.AuthSessionLive(t.Context(), sessID) {
			t.Fatalf("after logout rem=%+v live=%v", rem, s.Store.AuthSessionLive(t.Context(), sessID))
		}

		// Re-register and delete auth_session directly -> test returns 410 Gone and prunes device.
		phone2 := &authClient{t: t, h: h}
		mustStatus(t, phone2.post("/api/auth/login", `{"email":"owner@example.com","password":"hunter2hunter2"}`), http.StatusOK)
		reg2 := mustJSON[struct{ ID string }](t, phone2.post("/api/push/devices", phoneBody))
		devs2, _ := s.Store.ListPushDevices(t.Context())
		if _, err := s.Store.DB().ExecContext(t.Context(), `DELETE FROM auth_sessions WHERE id = ?`, devs2[0].OwnerSessionID); err != nil {
			t.Fatal(err)
		}
		mustStatus(t, owner.post("/api/push/devices/test", `{"id":"`+reg2.ID+`"}`), http.StatusGone)
		if tokens, _ := fake.sent(); len(tokens) != 0 {
			t.Fatalf("sent to dead session: %v", tokens)
		}
		if n, _ := s.Store.CountPushDevices(t.Context()); n != 0 {
			t.Fatalf("dead registration remained: %d", n)
		}
	})
}
