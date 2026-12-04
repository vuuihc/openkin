package auth

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestOIDCConfigHelpers(t *testing.T) {
	if (OIDCConfig{Issuer: "https://idp.example/"}).ProviderKey() != (OIDCConfig{Issuer: "https://idp.example"}).ProviderKey() {
		t.Fatal("trailing slash should normalize")
	}
	if (OIDCConfig{Issuer: "https://a.example"}).ProviderKey() == (OIDCConfig{Issuer: "https://b.example"}).ProviderKey() {
		t.Fatal("distinct issuers collided")
	}
	if got := (OIDCConfig{Issuer: "https://accounts.example.com/"}).ProviderLabel(); got != "accounts.example.com" {
		t.Fatalf("label=%q", got)
	}
	if got := (OIDCConfig{Issuer: "https://accounts.example.com", DisplayName: "SSO"}).ProviderLabel(); got != "SSO" {
		t.Fatalf("custom label=%q", got)
	}

	for _, tc := range []struct {
		name string
		cfg  OIDCConfig
		ok   bool
	}{
		{"missing issuer", OIDCConfig{ClientID: "c", RedirectURL: "https://r"}, false},
		{"missing client", OIDCConfig{Issuer: "https://i", RedirectURL: "https://r"}, false},
		{"missing redirect", OIDCConfig{Issuer: "https://i", ClientID: "c"}, false},
		{"bad backchannel scheme", OIDCConfig{Issuer: "https://i", ClientID: "c", RedirectURL: "https://r", BackchannelAddr: "http://dex:5556"}, false},
		{"bad backchannel path", OIDCConfig{Issuer: "https://i", ClientID: "c", RedirectURL: "https://r", BackchannelAddr: "dex:5556/p"}, false},
		{"bad backchannel no port", OIDCConfig{Issuer: "https://i", ClientID: "c", RedirectURL: "https://r", BackchannelAddr: "dex"}, false},
		{"bad backchannel empty host", OIDCConfig{Issuer: "https://i", ClientID: "c", RedirectURL: "https://r", BackchannelAddr: ":5556"}, false},
		{"bad backchannel nonnum port", OIDCConfig{Issuer: "https://i", ClientID: "c", RedirectURL: "https://r", BackchannelAddr: "dex:abc"}, false},
		{"valid backchannel", OIDCConfig{Issuer: "https://i", ClientID: "c", RedirectURL: "https://r", BackchannelAddr: "dex:5556"}, true},
	} {
		if err := tc.cfg.validate(); (err == nil) != tc.ok {
			t.Fatalf("%s: err=%v wantOK=%v", tc.name, err, tc.ok)
		}
	}

	for _, c := range []struct {
		v    any
		want bool
	}{{true, true}, {"true", false}, {"TRUE", false}, {false, false}, {"false", false}, {nil, false}} {
		if isTrue(c.v) != c.want {
			t.Fatalf("isTrue(%v)=%v", c.v, !c.want)
		}
	}
}

func TestOIDCProviderFlowAndSafety(t *testing.T) {
	ctx := context.Background()
	idp := newFakeIdP(t)
	p, err := NewOIDCProvider(ctx, OIDCConfig{
		Issuer: idp.srv.URL, ClientID: "client-1", ClientSecret: "sec", RedirectURL: "http://hub.local/cb",
	})
	if err != nil {
		t.Fatal(err)
	}

	authURL, err := p.Begin("user-1", "/dash", "dev-1")
	if err != nil {
		t.Fatal(err)
	}
	u, _ := url.Parse(authURL)
	q := u.Query()
	if got := q.Get("scope"); got != "openid profile email" {
		t.Fatalf("scopes=%q", got)
	}
	state, nonce := q.Get("state"), q.Get("nonce")
	ident, meta, err := p.Complete(ctx, state, nonce)
	if err != nil || ident.Subject != "sub-123" || ident.Email != "alice@example.com" || !ident.EmailVerified || meta.ReturnTo() != "/dash" || meta.BindUserID() != "user-1" {
		t.Fatalf("complete ident=%+v meta=%+v err=%v", ident, meta, err)
	}
	if _, _, err := p.Complete(ctx, state, nonce); err == nil {
		t.Fatal("replayed state must fail")
	}
	if _, _, err := p.Complete(ctx, "unknown", "code"); err == nil {
		t.Fatal("unknown state must fail")
	}

	// Nonce mismatch and missing email_verified.
	badNonce := "wrong-nonce"
	idp.nonceOverride = &badNonce
	s2, _ := p.Begin("", "", "")
	if _, _, err := p.Complete(ctx, mustState(s2), "ignored"); err == nil {
		t.Fatal("mismatched nonce must fail")
	}
	idp.nonceOverride = nil
	idp.emailVerified = nil
	s3, _ := p.Begin("", "", "")
	u3, _ := url.Parse(s3)
	if ident, _, err := p.Complete(ctx, u3.Query().Get("state"), u3.Query().Get("nonce")); err != nil || ident.EmailVerified {
		t.Fatalf("missing email_verified=%+v err=%v", ident, err)
	}

	// Pending state expiry and cap enforcement.
	expURL, _ := p.Begin("", "", "")
	expState := mustState(expURL)
	p.mu.Lock()
	pa := p.pending[expState]
	pa.expiresAt = time.Now().Add(-time.Minute)
	p.pending[expState] = pa
	p.mu.Unlock()
	if _, _, err := p.Complete(ctx, expState, "c"); err == nil {
		t.Fatal("expired pending must fail")
	}

	p.mu.Lock()
	for i := len(p.pending); i < maxPendingAuthRequests; i++ {
		p.pending[strings.Repeat("x", 4)+string(rune(i+1))] = pendingAuth{expiresAt: time.Now().Add(time.Minute)}
	}
	p.mu.Unlock()
	if _, err := p.Begin("", "", ""); err == nil {
		t.Fatal("expected maxPendingAuthRequests error")
	}
}

func TestOIDCBackchannelRouting(t *testing.T) {
	var seenPath, seenHost string
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		seenPath = r.URL.Path
		seenHost = r.Host
		_, _ = w.Write([]byte("ok"))
	}))
	defer backend.Close()
	bu, _ := url.Parse(backend.URL)

	c := backchannelClient("https://auth.example.com/subpath", bu.Host)
	if _, err := c.Get("https://auth.example.com/subpath/token"); err != nil {
		t.Fatal(err)
	}
	if seenPath != "/subpath/token" || seenHost != "auth.example.com" {
		t.Fatalf("path=%q host=%q", seenPath, seenHost)
	}
}

func mustState(rawURL string) string {
	u, _ := url.Parse(rawURL)
	return u.Query().Get("state")
}
