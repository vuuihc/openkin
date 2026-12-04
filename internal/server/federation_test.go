package server

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/vuuihc/openkin/internal/remote"
)

func TestFederationProxy(t *testing.T) {
	hub := testHub(t, "kin.example.com")

	if p, err := newFederationProxy(hub, "https://kin.example.com/dex", ""); err != nil || p != nil {
		t.Fatalf("empty backchannel: p=%v err=%v", p, err)
	}
	if p, err := newFederationProxy(hub, "https://accounts.google.com", "dex:5556"); err != nil || p != nil {
		t.Fatalf("foreign origin: p=%v err=%v", p, err)
	}
	if _, err := newFederationProxy(hub, "https://kin.example.com", "dex:5556"); err == nil {
		t.Fatal("accepted root path issuer")
	}
	if _, err := newFederationProxy(hub, "https://kin.example.com/dex", "http://dex:5556"); err == nil {
		t.Fatal("accepted scheme in backchannel")
	}
	if p, err := newFederationProxy(hub, "https://kin.example.com/dex", "dex:5556"); err != nil || p == nil || p.Prefix() != "/dex" {
		t.Fatalf("prefix p=%v err=%v", p, err)
	}

	var gotPath, gotHost, gotCookie, gotAuth string
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotPath, gotHost, gotCookie, gotAuth = r.URL.Path, r.Host, r.Header.Get("Cookie"), r.Header.Get("Authorization")
		http.SetCookie(w, &http.Cookie{Name: "dex_session", Value: "provider-state", Path: "/dex"})
		http.SetCookie(w, &http.Cookie{Name: remote.SessionCookieName, Value: "forged", Path: "/"})
		w.WriteHeader(http.StatusOK)
	}))
	defer upstream.Close()

	proxy, err := newFederationProxy(hub, "https://kin.example.com/dex", strings.TrimPrefix(upstream.URL, "http://"))
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodGet, "https://kin.example.com/dex/.well-known/openid-configuration", nil)
	req.Header.Set("Cookie", remote.SessionCookieName+"=super-secret-session")
	req.Header.Set("Authorization", "Bearer super-secret-token")
	rec := httptest.NewRecorder()
	proxy.ServeHTTP(rec, req)

	if rec.Code != http.StatusOK || gotPath != "/dex/.well-known/openid-configuration" || gotHost != "kin.example.com" || gotCookie != "" || gotAuth != "" {
		t.Fatalf("code=%d path=%q host=%q cookie=%q auth=%q", rec.Code, gotPath, gotHost, gotCookie, gotAuth)
	}
	var hasDex bool
	for _, c := range rec.Result().Cookies() {
		if c.Name == remote.SessionCookieName {
			t.Fatal("provider set Kin session cookie")
		}
		if c.Name == "dex_session" {
			hasDex = true
		}
	}
	if !hasDex {
		t.Fatal("provider dex_session cookie stripped")
	}

	badProxy, _ := newFederationProxy(hub, "https://kin.example.com/dex", "127.0.0.1:1")
	rec2 := httptest.NewRecorder()
	badProxy.ServeHTTP(rec2, httptest.NewRequest(http.MethodGet, "https://kin.example.com/dex/auth", nil))
	if rec2.Code != http.StatusBadGateway {
		t.Fatalf("unreachable status=%d want 502", rec2.Code)
	}
}
