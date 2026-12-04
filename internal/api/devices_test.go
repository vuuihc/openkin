package api

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestDevicePairingScopesRecoveryAndRevocation(t *testing.T) {
	s, master := newTestServer(t)
	s.DesktopID, s.DesktopName = "desktop_1234abcd", "Work Mac"
	h := s.Handler()

	pairing := doJSON[pairingSessionResponse](t, h, http.MethodPost, "/api/pairing/sessions", master, `{"label":"phone"}`, http.StatusCreated)
	if pairing.Secret == "" || pairing.ExpiresAt <= 0 {
		t.Fatalf("invalid pairing: %+v", pairing)
	}
	exchanged := doJSON[pairingExchangeResponse](t, h, http.MethodPost, "/api/pairing/exchange", "", `{"secret":"`+pairing.Secret+`"}`, http.StatusCreated)
	if exchanged.Token == "" || exchanged.DeviceID == "" || exchanged.DesktopID != "desktop_1234abcd" || exchanged.DesktopName != "Work Mac" {
		t.Fatalf("exchange = %+v", exchanged)
	}

	// Replay refused; recovery header returns same credential & desktop identity.
	mustStatus(t, doHTTP(t, h, http.MethodPost, "/api/pairing/exchange", "", `{"secret":"`+pairing.Secret+`"}`), http.StatusUnauthorized)
	recovered := doJSON[pairingExchangeResponse](t, h, http.MethodPost, "/api/pairing/exchange", "", `{"secret":"`+pairing.Secret+`"}`, http.StatusOK,
		func(r *http.Request) { r.Header.Set("X-Kin-Pairing-Recovery", "1") })
	if recovered != exchanged {
		t.Fatalf("recovered = %+v, want %+v", recovered, exchanged)
	}

	// Device scope: version & tasks 200; operator/management routes 403.
	ver := doJSON[map[string]string](t, h, http.MethodGet, "/api/version", exchanged.Token, nil, http.StatusOK)
	if ver["desktop_id"] != exchanged.DesktopID || ver["desktop_name"] != exchanged.DesktopName {
		t.Fatalf("version = %#v", ver)
	}
	mustStatus(t, doHTTP(t, h, http.MethodGet, "/api/tasks", exchanged.Token, nil), http.StatusOK)
	for _, tc := range []struct{ method, path string }{
		{http.MethodGet, "/api/settings"},
		{http.MethodDelete, "/api/tasks/does-not-exist"},
		{http.MethodGet, "/api/terminal/profiles"},
		{http.MethodGet, "/api/providers"},
		{http.MethodGet, "/api/devices"},
	} {
		mustStatus(t, doHTTP(t, h, tc.method, tc.path, exchanged.Token, nil), http.StatusForbidden)
	}

	// Push registration bound to device; revoking device revokes token & deletes push row.
	pushCreated := doJSON[struct {
		ID string `json:"id"`
	}](t, h, http.MethodPost, "/api/push/devices", exchanged.Token,
		`{"install_id":"install-phone-1","platform":"ios","token":"aabbccdd00112233445566778899aabbccddeeff00112233445566778899aabb","environment":"sandbox"}`,
		http.StatusCreated)
	devices, err := s.Store.ListPushDevices(t.Context())
	if err != nil || len(devices) != 1 || devices[0].OwnerDeviceID != exchanged.DeviceID {
		t.Fatalf("push devices = %+v err=%v", devices, err)
	}
	mustStatus(t, doHTTP(t, h, http.MethodPost, "/api/devices/"+exchanged.DeviceID+"/revoke", master, nil), http.StatusNoContent)
	mustStatus(t, doHTTP(t, h, http.MethodGet, "/api/tasks", exchanged.Token, nil), http.StatusUnauthorized)
	if _, err := s.Store.GetPushDevice(t.Context(), pushCreated.ID); err == nil {
		t.Fatal("revoked device push registration remained")
	}
}

func TestDeviceDiscoveryAndRename(t *testing.T) {
	s, master, conns := machinesServer(t)
	h := s.Handler()
	token, id := pairDevice(t, h, master)

	if m := doJSON[[]machineResponse](t, h, http.MethodGet, "/api/machines", token, nil, http.StatusOK); len(m) != 0 {
		t.Fatalf("before hello machines = %+v", m)
	}
	hub := httptest.NewServer(h)
	defer hub.Close()
	startResponder(t, hub.URL, token, t.TempDir())
	awaitConnected(t, conns, id)

	machines := doJSON[[]machineResponse](t, h, http.MethodGet, "/api/machines", token, nil, http.StatusOK)
	if len(machines) != 1 || machines[0].ID != id || machines[0].Reachability == "" {
		t.Fatalf("machines = %+v", machines)
	}
	mustStatus(t, doHTTP(t, h, http.MethodGet, "/api/devices", token, nil), http.StatusForbidden)
	mustStatus(t, doHTTP(t, h, http.MethodPost, "/api/devices/"+id+"/revoke", token, nil), http.StatusForbidden)

	// Rename & validation.
	mustStatus(t, doHTTP(t, h, http.MethodPost, "/api/devices/"+id+"/rename", master, `{"label":"Studio Mac"}`), http.StatusNoContent)
	mustStatus(t, doHTTP(t, h, http.MethodPost, "/api/devices/"+id+"/rename", master, `{"label":"  "}`), http.StatusBadRequest)
	mustStatus(t, doHTTP(t, h, http.MethodPost, "/api/devices/desktop-nope/rename", master, `{"label":"x"}`), http.StatusNotFound)
	mustStatus(t, doHTTP(t, h, http.MethodPost, "/api/devices/"+id+"/rename", token, `{"label":"root"}`), http.StatusForbidden)

	devs := doJSON[[]deviceResponse](t, h, http.MethodGet, "/api/devices", master, nil, http.StatusOK)
	if len(devs) != 1 || devs[0].ID != id || devs[0].Role != "node" || devs[0].Label != "Studio Mac" {
		t.Fatalf("devices = %+v", devs)
	}

	mustStatus(t, doHTTP(t, h, http.MethodPost, "/api/devices/"+id+"/revoke", master, nil), http.StatusNoContent)
	for _, m := range doJSON[[]machineResponse](t, h, http.MethodGet, "/api/machines", master, nil, http.StatusOK) {
		if m.ID == id {
			t.Fatalf("revoked machine still offered: %+v", m)
		}
	}
}

func TestPairingAuthorityAndInvalidCodes(t *testing.T) {
	s, _, code := newAuthTestServer(t)
	h := s.Handler()
	owner := &authClient{t: t, h: h}
	claimOwner(t, owner, code)
	member := joinMember(t, s, h, "pairing-member", "pairing@example.com")

	for _, path := range []string{"/api/pairing/sessions", "/api/relay/pairing"} {
		mustStatus(t, member.post(path, `{"label":"phone"}`), http.StatusForbidden)
	}
	if owner.post("/api/pairing/sessions", `{"label":"phone"}`).Code == http.StatusForbidden {
		t.Fatal("owner refused pairing session")
	}
	mustStatus(t, member.post("/api/workers/register", `{}`), http.StatusForbidden)
	mustStatus(t, owner.post("/api/workers/register", `{}`), http.StatusForbidden)

	anon := &authClient{t: t, h: h}
	for _, tc := range []struct {
		body string
		want int
	}{
		{`{}`, http.StatusBadRequest},
		{`{"secret":""}`, http.StatusBadRequest},
		{`{"secret":"` + strings.Repeat("0", 64) + `"}`, http.StatusUnauthorized},
	} {
		rec := anon.post("/api/pairing/exchange", tc.body)
		mustStatus(t, rec, tc.want)
		if strings.Contains(rec.Body.String(), `"token"`) {
			t.Fatalf("leaked token: %s", rec.Body.String())
		}
	}
}
