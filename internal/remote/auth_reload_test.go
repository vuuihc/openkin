package remote

import (
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func authStatus(h http.Handler, path, token string) int {
	rr := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, path, nil)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	h.ServeHTTP(rr, req)
	return rr.Code
}

func TestFileAuthFailsClosedWhenTokenUnavailable(t *testing.T) {
	for _, tc := range []struct {
		name  string
		setup func(*testing.T, string)
	}{
		{"missing", func(*testing.T, string) {}},
		{"empty", func(t *testing.T, p string) {
			if err := os.WriteFile(p, []byte(" \n\t"), 0o600); err != nil {
				t.Fatal(err)
			}
		}},
		{"unreadable", func(t *testing.T, p string) {
			if err := os.Mkdir(p, 0o700); err != nil {
				t.Fatal(err)
			}
		}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := TokenFile(t.TempDir())
			tc.setup(t, p)
			auth := NewFileAuth(p)
			if tok, err := auth.loadToken(); err == nil {
				t.Fatalf("loadToken = %q, want error", tok)
			}
			h := auth.Middleware(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusOK) }))
			if code := authStatus(h, "/api/health", ""); code != http.StatusUnauthorized {
				t.Fatalf("status = %d, want 401", code)
			}
		})
	}
}

func TestTokenRotateInvalidatesOld(t *testing.T) {
	dir := t.TempDir()
	old, err := EnsureToken(dir)
	if err != nil {
		t.Fatal(err)
	}
	h := NewFileAuth(TokenFile(dir)).Middleware(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	if code := authStatus(h, "/api/health", old); code != http.StatusOK {
		t.Fatalf("old before rotate: %d", code)
	}

	newTok, err := RotateToken(dir)
	if err != nil || newTok == old {
		t.Fatalf("rotate = (%q, %v)", newTok, err)
	}
	if got, err := ReadToken(dir); err != nil || got != newTok || filepath.Base(TokenFile(dir)) != "token" {
		t.Fatalf("ReadToken = (%q, %v) path=%s", got, err, TokenFile(dir))
	}
	if code := authStatus(h, "/api/tasks", old); code != http.StatusUnauthorized {
		t.Fatalf("old after rotate: %d, want 401", code)
	}
	if code := authStatus(h, "/api/tasks", newTok); code != http.StatusOK {
		t.Fatalf("new after rotate: %d, want 200", code)
	}
}
