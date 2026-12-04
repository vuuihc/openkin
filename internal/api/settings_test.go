package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/apns"
	"github.com/vuuihc/openkin/internal/cloudflare"
	"github.com/vuuihc/openkin/internal/notify"
	"github.com/vuuihc/openkin/internal/provider"
	"github.com/vuuihc/openkin/internal/store"
)

type memorySecretStore struct {
	values  map[string]string
	gets    int
	failGet bool
}

func (s *memorySecretStore) Get(ref string) (string, error) {
	s.gets++
	if s.failGet {
		return "", errors.New("unexpected secret read")
	}
	v, ok := s.values[ref]
	if !ok {
		return "", errors.New("not found")
	}
	return v, nil
}
func (s *memorySecretStore) Put(ref, value string) error {
	if s.values == nil {
		s.values = map[string]string{}
	}
	s.values[ref] = value
	return nil
}
func (s *memorySecretStore) Delete(ref string) error { delete(s.values, ref); return nil }

type fakeAPNs struct {
	mu     sync.Mutex
	tokens []string
}

func (f *fakeAPNs) Configured() bool { return true }
func (f *fakeAPNs) Send(_ context.Context, token string, _ apns.Environment, _ apns.Notification) apns.Result {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.tokens = append(f.tokens, token)
	return apns.Result{OK: true, Status: http.StatusOK}
}
func (f *fakeAPNs) sent() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.tokens...)
}

func TestSettingsGetPutSecretsAndLegacyAutoImport(t *testing.T) {
	t.Run("settings and provider list do not read secrets", func(t *testing.T) {
		s, token := newTestServer(t)
		secrets := &memorySecretStore{values: map[string]string{"secret-provider-p1": "sk-private"}, failGet: true}
		provider.SetSecretStore(secrets)
		t.Cleanup(func() { provider.SetSecretStore(nil) })
		if err := s.Store.SetSettings(t.Context(), map[string]string{
			provider.KeyActiveProvider: "p1",
			provider.KeyProviders:      `{"active_id":"p1","entries":[{"id":"p1","name":"Primary","kind":"openai-compatible","base_url":"https://api.example.test/v1","api_key":"secret://secret-provider-p1","model":"gpt-test"}]}`,
		}); err != nil {
			t.Fatal(err)
		}
		h := s.Handler()
		settings := doJSON[map[string]any](t, h, http.MethodGet, "/api/settings", token, nil, http.StatusOK)
		if key, _ := settings["provider.api_key"].(string); key == "" || strings.Contains(key, "secret://") {
			t.Fatalf("masked key = %q", settings["provider.api_key"])
		}
		mustStatus(t, doHTTP(t, h, http.MethodGet, "/api/providers", token, nil), http.StatusOK)
		if secrets.gets != 0 {
			t.Fatalf("secret reads = %d", secrets.gets)
		}
	})

	t.Run("get put validation and auth", func(t *testing.T) {
		s, token := newTestServer(t)
		s.NetworkMode, s.BaseURL, s.Token = "lan", "http://192.168.1.10:7777", token
		h := s.Handler()

		mustStatus(t, doHTTP(t, h, http.MethodGet, "/api/settings", "", nil), http.StatusUnauthorized)
		got := doJSON[map[string]any](t, h, http.MethodGet, "/api/settings", token, nil, http.StatusOK)
		if got["network_mode"] != "lan" || got["token"] != token {
			t.Fatalf("get = %#v", got)
		}
		put := doJSON[map[string]any](t, h, http.MethodPut, "/api/settings", token, `{"ui.base_url":"http://override:7777"}`, http.StatusOK)
		if put["ui.base_url"] != "http://override:7777" {
			t.Fatalf("put = %#v", put)
		}
		for _, bad := range []string{`{"evil":"1"}`, `{"push.vapid_private":"AAAA"}`, `{"push.apns.private_key":"AAAA"}`} {
			mustStatus(t, doHTTP(t, h, http.MethodPut, "/api/settings", token, bad), http.StatusBadRequest)
		}
	})

	t.Run("legacy auto_import_mode accepted and keeps index", func(t *testing.T) {
		s, token := newTestServer(t)
		h := s.Handler()
		indexed, err := s.Store.UpsertAgentSession(t.Context(), store.AgentSession{
			AgentID: "codex", ExternalRef: "codex-keep-1", Title: "kept", Cwd: "/tmp/project", Status: "idle",
		})
		if err != nil {
			t.Fatal(err)
		}
		for _, mode := range []string{store.AutoImportEnabled, store.AutoImportPrompt, store.AutoImportDisabled} {
			put := doJSON[map[string]any](t, h, http.MethodPut, "/api/settings", token,
				fmt.Sprintf(`{"agent_sessions.auto_import_mode":%q}`, mode), http.StatusOK)
			if put["agent_sessions.auto_import_mode"] != store.AutoImportDisabled {
				t.Fatalf("put echoed %v", put["agent_sessions.auto_import_mode"])
			}
			if stored, err := s.Store.GetSetting(t.Context(), store.KeyAutoImportMode); err != nil || stored != mode {
				t.Fatalf("stored=%q err=%v", stored, err)
			}
			get := doJSON[map[string]any](t, h, http.MethodGet, "/api/settings", token, nil, http.StatusOK)
			if get["agent_sessions.auto_import_mode"] != store.AutoImportDisabled {
				t.Fatalf("get=%v", get["agent_sessions.auto_import_mode"])
			}
		}
		if rows, err := s.Store.ListAgentSessions(t.Context(), store.AgentSessionListOpts{Limit: 10}); err != nil || len(rows) != 1 || rows[0].ID != indexed.ID {
			t.Fatalf("rows=%+v err=%v", rows, err)
		}
	})
}

func TestRelayAndCloudflareDeploy(t *testing.T) {
	t.Run("relay configure and pairing refresh", func(t *testing.T) {
		s, token := newTestServer(t)
		var configured string
		var snap RelayStatus
		s.ConfigureRelay = func(_ context.Context, rawURL string) (RelayStatus, error) {
			configured = rawURL
			snap = RelayStatus{URL: rawURL, State: "connecting", ConnectURL: rawURL + "?room=test", PairingURL: rawURL + "?room=test&pairing=1"}
			return snap, nil
		}
		s.RelaySnapshot = func() RelayStatus { return snap }
		s.RefreshRelayPairing = func(context.Context) (RelayStatus, error) {
			snap = RelayStatus{URL: configured, State: "connected", PairingURL: "https://relay.example.test?pairing=refreshed"}
			return snap, nil
		}
		h := s.Handler()
		mustStatus(t, doHTTP(t, h, http.MethodPut, "/api/settings", token, `{"relay.url":"https://relay.example.test"}`), http.StatusOK)
		if configured != "https://relay.example.test" {
			t.Fatalf("configured=%q", configured)
		}
		got := doJSON[map[string]any](t, h, http.MethodPost, "/api/relay/pairing", token, nil, http.StatusOK)
		if got["relay.pairing_url"] != "https://relay.example.test?pairing=refreshed" {
			t.Fatalf("pairing=%#v", got)
		}
	})

	runCF := func(t *testing.T, handler func(w http.ResponseWriter, r *http.Request), configure func(context.Context, string) (RelayStatus, error)) (*Server, http.Handler, string, *url.URL) {
		t.Helper()
		s, token := newTestServer(t)
		cf := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch r.URL.Path {
			case "/oauth2/token":
				if err := r.ParseForm(); err != nil || r.Form.Get("code_verifier") == "" {
					t.Fatalf("bad token request: %v", err)
				}
				writeJSON(w, http.StatusOK, map[string]any{"access_token": "access-1", "refresh_token": "refresh-1", "expires_in": 3600})
			case "/client/v4/accounts":
				if r.Header.Get("Authorization") != "Bearer access-1" {
					t.Fatalf("auth=%q", r.Header.Get("Authorization"))
				}
				writeJSON(w, http.StatusOK, map[string]any{"success": true, "result": []map[string]string{{"id": "acc1", "name": "Primary"}}})
			default:
				handler(w, r)
			}
		}))
		t.Cleanup(cf.Close)
		s.Cloudflare = &cloudflare.Service{
			Store: s.Store, Secrets: &memorySecretStore{}, Client: cf.Client(),
			APIBase: cf.URL + "/client/v4", AuthURL: cf.URL + "/oauth2/auth", TokenURL: cf.URL + "/oauth2/token",
			RedirectURI: "http://127.0.0.1:9999/api/cloudflare/oauth/callback",
		}
		s.ConfigureRelay = configure
		h := s.Handler()
		started := doJSON[map[string]string](t, h, http.MethodPost, "/api/cloudflare/oauth/start", token, nil, http.StatusOK)
		authURL, err := url.Parse(started["auth_url"])
		if err != nil || authURL.Query().Get("code_challenge") == "" {
			t.Fatalf("auth_url=%q err=%v", started["auth_url"], err)
		}
		cb := doHTTP(t, h, http.MethodGet, "/api/cloudflare/oauth/callback?state="+url.QueryEscape(authURL.Query().Get("state"))+"&code=code-1", "", nil)
		mustStatus(t, cb, http.StatusOK)
		if !strings.Contains(cb.Body.String(), "kin://settings?cloudflare=connected") {
			t.Fatalf("callback=%s", cb.Body.String())
		}
		return s, h, token, authURL
	}

	t.Run("deploy configures relay and verifies multipart metadata", func(t *testing.T) {
		var sawUpload, sawEnable bool
		var configured string
		_, h, token, authURL := runCF(t, func(w http.ResponseWriter, r *http.Request) {
			switch {
			case r.URL.Path == "/client/v4/accounts/acc1/workers/scripts/kin-relay" && r.Method == http.MethodPut:
				sawUpload = true
				body, _ := io.ReadAll(r.Body)
				_, params, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
				if err != nil || !strings.Contains(string(body), `"main_module":"relay.js"`) || !strings.Contains(string(body), "class RelayRoom") {
					t.Fatalf("upload err=%v", err)
				}
				mr := multipart.NewReader(bytes.NewReader(body), params["boundary"])
				var meta map[string]any
				for p, err := mr.NextPart(); err == nil; p, err = mr.NextPart() {
					if p.FormName() == "metadata" {
						_ = json.NewDecoder(p).Decode(&meta)
					}
				}
				if _, ok := meta["migrations"].(map[string]any); !ok {
					t.Fatalf("migrations=%#v", meta["migrations"])
				}
				writeJSON(w, http.StatusOK, map[string]any{"success": true, "result": map[string]any{}})
			case r.URL.Path == "/client/v4/accounts/acc1/workers/scripts/kin-relay/subdomain" && r.Method == http.MethodPost:
				sawEnable = true
				writeJSON(w, http.StatusOK, map[string]any{"success": true, "result": map[string]bool{"enabled": true}})
			case r.URL.Path == "/client/v4/accounts/acc1/workers/subdomain":
				writeJSON(w, http.StatusOK, map[string]any{"success": true, "result": map[string]string{"subdomain": "example-user"}})
			default:
				t.Fatalf("unexpected %s %s", r.Method, r.URL.Path)
			}
		}, func(_ context.Context, u string) (RelayStatus, error) {
			configured = u
			return RelayStatus{URL: u, State: "connecting", PairingURL: u + "?pairing=1"}, nil
		})
		if authURL.Query().Get("scope") != "workers-scripts.read workers-scripts.write account-settings.read zone.read" ||
			authURL.Query().Get("redirect_uri") != "http://127.0.0.1:9999/api/cloudflare/oauth/callback" {
			t.Fatalf("auth query=%v", authURL.Query())
		}
		got := doJSON[map[string]any](t, h, http.MethodPost, "/api/cloudflare/relay/deploy", token, `{"account_id":"acc1","script_name":"kin-relay"}`, http.StatusOK)
		if !sawUpload || !sawEnable || configured != "https://kin-relay.example-user.workers.dev" ||
			got["relay.url"] != configured || got["cloudflare.relay_worker_url"] != configured {
			t.Fatalf("deploy=%#v upload=%v enable=%v configured=%q", got, sawUpload, sawEnable, configured)
		}
	})

	t.Run("custom domain configures and rolls back on failure", func(t *testing.T) {
		for _, failConfigure := range []bool{false, true} {
			var sawPut, sawDetach bool
			var calls []string
			s, h, token, _ := runCF(t, func(w http.ResponseWriter, r *http.Request) {
				switch {
				case r.URL.Path == "/client/v4/zones":
					writeJSON(w, http.StatusOK, map[string]any{"success": true, "result": []map[string]string{{"id": "zone1", "name": "example.com", "status": "active"}}})
				case r.URL.Path == "/client/v4/accounts/acc1/workers/domains" && r.Method == http.MethodPut:
					sawPut = true
					var b map[string]string
					_ = json.NewDecoder(r.Body).Decode(&b)
					if _, hasEnv := b["environment"]; hasEnv || b["hostname"] != "kin-relay.example.com" || b["service"] != "kin-relay" || b["zone_id"] != "zone1" {
						t.Fatalf("domain body=%#v", b)
					}
					writeJSON(w, http.StatusOK, map[string]any{"success": true, "result": map[string]string{"id": "domain1", "hostname": "kin-relay.example.com", "service": "kin-relay", "zone_id": "zone1", "zone_name": "example.com"}})
				case r.URL.Path == "/client/v4/accounts/acc1/workers/domains/domain1" && r.Method == http.MethodDelete:
					sawDetach = true
					writeJSON(w, http.StatusOK, map[string]any{"success": true, "result": map[string]any{}})
				default:
					t.Fatalf("unexpected %s %s", r.Method, r.URL.Path)
				}
			}, func(_ context.Context, u string) (RelayStatus, error) {
				calls = append(calls, u)
				if failConfigure && u == "https://kin-relay.example.com" {
					return RelayStatus{}, errors.New("relay refused custom domain")
				}
				return RelayStatus{URL: u, State: "connected"}, nil
			})
			s.RelaySnapshot = func() RelayStatus { return RelayStatus{URL: "https://old-relay.example.test", State: "connected"} }
			mustStatus(t, doHTTP(t, h, http.MethodGet, "/api/cloudflare/zones?account_id=acc1", token, nil), http.StatusOK)

			rec := doHTTP(t, h, http.MethodPost, "/api/cloudflare/relay/domain", token, `{"account_id":"acc1","zone_id":"zone1","script_name":"kin-relay"}`)
			if !failConfigure {
				mustStatus(t, rec, http.StatusOK)
				got := mustJSON[map[string]any](t, rec)
				if !sawPut || got["cloudflare.relay_custom_domain_url"] != "https://kin-relay.example.com" || got["cloudflare.relay_custom_domain"] != "kin-relay.example.com" {
					t.Fatalf("domain=%#v", got)
				}
				if u, _ := s.Store.GetSetting(t.Context(), "relay.url"); u != "https://kin-relay.example.com" {
					t.Fatalf("stored relay.url=%q", u)
				}
				continue
			}
			mustStatus(t, rec, http.StatusBadRequest)
			if !sawDetach || strings.Join(calls, ",") != "https://kin-relay.example.com,https://old-relay.example.test" {
				t.Fatalf("detach=%v calls=%v", sawDetach, calls)
			}
			if u, _ := s.Store.GetSetting(t.Context(), "relay.url"); u != "https://old-relay.example.test" {
				t.Fatalf("rolled back relay.url=%q", u)
			}
			if d, _ := s.Store.GetSetting(t.Context(), "cloudflare.relay_custom_domain"); d != "" {
				t.Fatalf("rolled back custom domain=%q", d)
			}
		}
	})

	t.Run("deploy rolls back relay url when configure fails", func(t *testing.T) {
		var calls []string
		s, h, token, _ := runCF(t, func(w http.ResponseWriter, r *http.Request) {
			switch r.URL.Path {
			case "/client/v4/accounts/acc1/workers/scripts/kin-relay", "/client/v4/accounts/acc1/workers/scripts/kin-relay/subdomain":
				writeJSON(w, http.StatusOK, map[string]any{"success": true, "result": map[string]any{"enabled": true}})
			case "/client/v4/accounts/acc1/workers/subdomain":
				writeJSON(w, http.StatusOK, map[string]any{"success": true, "result": map[string]string{"subdomain": "example-user"}})
			default:
				t.Fatalf("unexpected %s %s", r.Method, r.URL.Path)
			}
		}, func(_ context.Context, u string) (RelayStatus, error) {
			calls = append(calls, u)
			if u == "https://kin-relay.example-user.workers.dev" {
				return RelayStatus{}, errors.New("relay refused worker URL")
			}
			return RelayStatus{URL: u, State: "connected"}, nil
		})
		s.RelaySnapshot = func() RelayStatus { return RelayStatus{URL: "https://old-relay.example.test", State: "connected"} }
		mustStatus(t, doHTTP(t, h, http.MethodPost, "/api/cloudflare/relay/deploy", token, `{"account_id":"acc1","script_name":"kin-relay"}`), http.StatusBadRequest)
		if u, _ := s.Store.GetSetting(t.Context(), "relay.url"); u != "https://old-relay.example.test" ||
			strings.Join(calls, ",") != "https://kin-relay.example-user.workers.dev,https://old-relay.example.test" {
			t.Fatalf("url=%q calls=%v", u, calls)
		}
	})
}

func TestNotifyTestAndAgentDefault(t *testing.T) {
	t.Run("notify test endpoint", func(t *testing.T) {
		s, token := newTestServer(t)
		const devTok = "aabbccdd00112233445566778899aabbccddeeff00112233445566778899aabb"
		if _, err := s.Store.SavePushDevice(t.Context(), store.PushDevice{
			ID: "pd1", InstallID: "install-0001", Platform: "ios", Token: devTok,
			Environment: "production", Name: "iPhone", OwnerUserID: "user-owner", UpdatedAt: time.Now().UnixMilli(),
		}); err != nil {
			t.Fatal(err)
		}
		fake := &fakeAPNs{}
		s.Notify = &notify.Sender{Store: s.Store, Devices: s.Store, APNs: fake}
		h := s.Handler()

		mustStatus(t, doHTTP(t, h, http.MethodPost, "/api/notify/test", "", nil), http.StatusUnauthorized)
		body := doJSON[struct {
			OK      bool `json:"ok"`
			Results []struct {
				Channel, Device string
				OK              bool
			} `json:"results"`
		}](t, h, http.MethodPost, "/api/notify/test", token, nil, http.StatusOK)
		if !body.OK || len(body.Results) != 1 || body.Results[0].Channel != "apns" || !body.Results[0].OK || body.Results[0].Device != "pd1" {
			t.Fatalf("body=%+v", body)
		}
		if got := fake.sent(); len(got) != 1 || got[0] != devTok {
			t.Fatalf("sent=%v", got)
		}
	})

	t.Run("agent.default availability and hello refresh", func(t *testing.T) {
		s, token := newTestServer(t)
		refreshes := 0
		s.RefreshNodeHello = func() { refreshes++ }
		h := s.Handler()

		mustStatus(t, doHTTP(t, h, http.MethodPut, "/api/settings", token, `{"agent.default":"not-a-real-agent"}`), http.StatusBadRequest)
		for _, tc := range []struct {
			body string
			want int
		}{
			{`{"agent.default":""}`, 0},
			{`{"agent.default":"claude-code"}`, 1},
			{`{"agent.default":"claude-code"}`, 1},
			{`{"agent.default":""}`, 2},
			{`{"ui.base_url":"http://example.test:7777"}`, 2},
		} {
			mustStatus(t, doHTTP(t, h, http.MethodPut, "/api/settings", token, tc.body), http.StatusOK)
			if refreshes != tc.want {
				t.Fatalf("after %s: refreshes=%d want %d", tc.body, refreshes, tc.want)
			}
		}

		s.ConfigureRelay = func(context.Context, string) (RelayStatus, error) { return RelayStatus{}, errors.New("relay rejected") }
		mustStatus(t, doHTTP(t, h, http.MethodPut, "/api/settings", token, `{"agent.default":"claude-code","relay.url":"http://relay.test"}`), http.StatusBadRequest)
		if refreshes != 3 {
			t.Fatalf("after relay failure: refreshes=%d want 3", refreshes)
		}
	})
}
