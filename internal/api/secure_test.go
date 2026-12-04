package api

import (
	"crypto/tls"
	"net/http"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/vuuihc/openkin/internal/remote"
)

func TestSecurityHeadersAndCSRFGuard(t *testing.T) {
	s, _ := newTestServer(t)
	h := s.Handler()

	rec := doHTTP(t, h, http.MethodGet, "/api/health", "", nil)
	for name, want := range map[string]string{
		"Content-Security-Policy": consoleCSP,
		"X-Content-Type-Options":  "nosniff",
		"Referrer-Policy":         "no-referrer",
		"X-Frame-Options":         "DENY",
	} {
		if got := rec.Header().Get(name); got != want {
			t.Errorf("%s = %q, want %q", name, got, want)
		}
	}
	if got := rec.Header().Get("Strict-Transport-Security"); got != "" {
		t.Errorf("HSTS over plaintext: %q", got)
	}

	tlsRec := doHTTP(t, h, http.MethodGet, "/api/health", "", nil, func(r *http.Request) {
		r.TLS = &tls.ConnectionState{}
	})
	if tlsRec.Header().Get("Strict-Transport-Security") == "" {
		t.Error("no HSTS over TLS")
	}

	for _, tc := range []struct {
		method, origin string
		wantForbid     bool
	}{
		{http.MethodPost, "https://evil.example.com", true},
		{http.MethodPost, "null", true},
		{http.MethodPost, "", false},
		{http.MethodPost, "http://example.com", false},
		{http.MethodGet, "https://evil.example.com", false},
	} {
		path := "/api/auth/login"
		if tc.method == http.MethodGet {
			path = "/api/health"
		}
		var opts []func(*http.Request)
		if tc.origin != "" {
			opts = append(opts, func(r *http.Request) { r.Header.Set("Origin", tc.origin) })
		}
		code := doHTTP(t, h, tc.method, path, "", nil, opts...).Code
		if (code == http.StatusForbidden) != tc.wantForbid {
			t.Errorf("%s origin=%q got %d, wantForbid=%v", tc.method, tc.origin, code, tc.wantForbid)
		}
	}
}

func TestTrustProxyHeaders(t *testing.T) {
	chain := func(trust bool) http.Handler {
		r := chi.NewRouter()
		r.Use(func(next http.Handler) http.Handler {
			return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
				ctx := remote.WithPeerAddr(req.Context(), req.RemoteAddr)
				if trust {
					ctx = remote.WithTrustedProxy(ctx)
				}
				next.ServeHTTP(w, req.WithContext(ctx))
			})
		})
		if trust {
			r.Use(middleware.RealIP)
		}
		r.Get("/", func(w http.ResponseWriter, req *http.Request) { _, _ = w.Write([]byte(remote.ClientIP(req))) })
		return r
	}
	for _, tc := range []struct {
		trust bool
		want  string
	}{{false, "192.0.2.1"}, {true, "203.0.113.9"}} {
		rec := doHTTP(t, chain(tc.trust), http.MethodGet, "/", "", nil, func(r *http.Request) {
			r.Header.Set("X-Forwarded-For", "203.0.113.9")
		})
		if rec.Body.String() != tc.want {
			t.Errorf("trust=%v got %q want %q", tc.trust, rec.Body.String(), tc.want)
		}
	}
}
