package remote

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func newTestHub(t *testing.T, cfg HubConfig) *Hub {
	t.Helper()
	if cfg.StateDir == "" {
		cfg.StateDir = t.TempDir()
	}
	hub, err := NewHub(cfg)
	if err != nil {
		t.Fatalf("new hub: %v", err)
	}
	t.Cleanup(func() { _ = hub.Close() })
	return hub
}

func freePort(t *testing.T) int {
	t.Helper()
	ln, err := net.Listen("tcp", ":0")
	if err != nil {
		t.Fatalf("reserve port: %v", err)
	}
	port := ln.Addr().(*net.TCPAddr).Port
	_ = ln.Close()
	return port
}

func TestHubConfigURLsAndRedirects(t *testing.T) {
	for _, tc := range []struct {
		name    string
		cfg     HubConfig
		wantErr string
	}{
		{"missing domain", HubConfig{StateDir: "/tmp/x"}, "domain is required"},
		{"scheme", HubConfig{Domain: "https://kin.example.com", StateDir: "/tmp/x"}, "bare hostname"},
		{"port", HubConfig{Domain: "kin.example.com:443", StateDir: "/tmp/x"}, "bare hostname"},
		{"path", HubConfig{Domain: "kin.example.com/console", StateDir: "/tmp/x"}, "bare hostname"},
		{"missing state dir", HubConfig{Domain: "kin.example.com"}, "state dir is required"},
		{"colliding ports", HubConfig{Domain: "kin.example.com", StateDir: "/tmp/x", HTTPSPort: 443, HTTPPort: 443}, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, err := NewHub(tc.cfg)
			if err == nil || (tc.wantErr != "" && !strings.Contains(err.Error(), tc.wantErr)) {
				t.Fatalf("err = %v, want %q", err, tc.wantErr)
			}
		})
	}

	def := newTestHub(t, HubConfig{Domain: "  Kin.Example.COM  "})
	if def.Domain() != "kin.example.com" || def.URL() != "https://kin.example.com" ||
		def.cfg.HTTPSPort != DefaultHTTPSPort || def.cfg.HTTPPort != DefaultHTTPPort {
		t.Fatalf("defaults = domain:%q url:%q ports:%d/%d", def.Domain(), def.URL(), def.cfg.HTTPSPort, def.cfg.HTTPPort)
	}
	rec := httptest.NewRecorder()
	def.redirectToHTTPS().ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "http://kin.example.com/sessions?tab=active", nil))
	if rec.Code != http.StatusPermanentRedirect || rec.Header().Get("Location") != "https://kin.example.com/sessions?tab=active" {
		t.Fatalf("default redirect = %d %q", rec.Code, rec.Header().Get("Location"))
	}

	custom := newTestHub(t, HubConfig{Domain: "kin.example.com", HTTPSPort: 8443, HTTPPort: 8080})
	if custom.URL() != "https://kin.example.com:8443" {
		t.Fatalf("custom url = %q", custom.URL())
	}
	recCustom := httptest.NewRecorder()
	custom.redirectToHTTPS().ServeHTTP(recCustom, httptest.NewRequest(http.MethodGet, "http://kin.example.com/", nil))
	if recCustom.Header().Get("Location") != "https://kin.example.com:8443/" {
		t.Fatalf("custom redirect = %q", recCustom.Header().Get("Location"))
	}
}

func TestHubHostPolicyACMETLSAndListen(t *testing.T) {
	hub := newTestHub(t, HubConfig{Domain: "kin.example.com", HTTPPort: freePort(t)})
	if hub.manager.HostPolicy == nil ||
		hub.manager.HostPolicy(context.Background(), "kin.example.com") != nil ||
		hub.manager.HostPolicy(context.Background(), "attacker.example.com") == nil {
		t.Fatal("host policy did not pin configured domain")
	}

	if err := hub.StartChallengeServer(); err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	hub.manager.HTTPHandler(hub.redirectToHTTPS()).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "http://kin.example.com/.well-known/acme-challenge/token", nil))
	if rec.Code != http.StatusNotFound {
		t.Fatalf("ACME challenge status = %d, want 404", rec.Code)
	}

	if cfg := hub.TLSConfig(); cfg.GetCertificate == nil || cfg.MinVersion < 0x0303 {
		t.Fatalf("TLSConfig = %+v", cfg)
	}

	var busy int
	for attempt := 1; ; attempt++ {
		busy = freePort(t)
		if _, err := (&Hub{cfg: HubConfig{Domain: "kin.example.com", HTTPSPort: busy, HTTPPort: 1}}).Listen(context.Background(), Config{}); err == nil {
			break
		} else if attempt == 5 {
			t.Fatalf("listen failed after %d attempts: %v", attempt, err)
		}
	}
	if _, err := (&Hub{cfg: HubConfig{Domain: "kin.example.com", HTTPSPort: busy, HTTPPort: 1}}).Listen(context.Background(), Config{}); err == nil {
		t.Fatal("binding occupied port succeeded")
	}
}
