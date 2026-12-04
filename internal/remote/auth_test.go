package remote

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestEnsureTokenCreatesAndReuses(t *testing.T) {
	dir := t.TempDir()
	tok1, err := EnsureToken(dir)
	if err != nil || len(tok1) != 64 {
		t.Fatalf("EnsureToken = (%q, %v)", tok1, err)
	}
	if tok2, err := EnsureToken(dir); err != nil || tok2 != tok1 {
		t.Fatalf("reuse = (%q, %v), want %q", tok2, err, tok1)
	}
	data, err := os.ReadFile(filepath.Join(dir, "token"))
	if err != nil || string(data[:len(tok1)]) != tok1 {
		t.Fatalf("file = (%q, %v)", data, err)
	}
}

func TestAuthMiddleware(t *testing.T) {
	const masterTok = "aabbccdd00112233445566778899aabbccddeeff00112233445566778899aabb"
	const deviceTok = "device-token"
	a := NewAuth(masterTok)
	a.SetDeviceLookup(func(_ context.Context, token string) (Principal, bool) {
		if token != deviceTok {
			return Principal{}, false
		}
		return Principal{Kind: PrincipalDevice, DeviceID: "dev-1", Label: "Phone"}, true
	})

	h := a.Middleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		tok, ok := TokenFromContext(r.Context())
		if !ok {
			t.Fatal("missing token in context")
		}
		if tok == deviceTok {
			p, ok := PrincipalFromContext(r.Context())
			if !ok || p.Kind != PrincipalDevice || p.DeviceID != "dev-1" {
				t.Fatalf("principal = %+v (%v)", p, ok)
			}
		} else if tok != masterTok {
			t.Fatalf("unexpected token %q", tok)
		}
		w.WriteHeader(http.StatusOK)
	}))

	for _, tc := range []struct {
		name, path, bearer string
		wantCode           int
		wantChallenge      bool
	}{
		{"no token", "/api/tasks", "", http.StatusUnauthorized, true},
		{"bearer", "/api/tasks", masterTok, http.StatusOK, false},
		{"query", "/api/tasks?token=" + masterTok, "", http.StatusOK, false},
		{"wrong", "/api/tasks", "wrong", http.StatusUnauthorized, false},
		{"device", "/api/tasks", deviceTok, http.StatusOK, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			rr := httptest.NewRecorder()
			req := httptest.NewRequest(http.MethodGet, tc.path, nil)
			if tc.bearer != "" {
				req.Header.Set("Authorization", "Bearer "+tc.bearer)
			}
			h.ServeHTTP(rr, req)
			if rr.Code != tc.wantCode {
				t.Fatalf("status = %d, want %d", rr.Code, tc.wantCode)
			}
			if tc.wantChallenge && len(rr.Result().Header.Values("WWW-Authenticate")) != 1 {
				t.Fatalf("WWW-Authenticate = %v", rr.Result().Header.Values("WWW-Authenticate"))
			}
		})
	}
}

func TestPrincipalIdentityAndClientIP(t *testing.T) {
	alice := Principal{Kind: PrincipalUser, UserID: "user-alice"}
	bob := Principal{Kind: PrincipalUser, UserID: "user-bob"}
	phone := Principal{Kind: PrincipalDevice, DeviceID: "device-phone"}
	master := Principal{Kind: PrincipalMaster}
	if alice.Identity() != "user-alice" || phone.Identity() != "device-phone" || master.Identity() != "" ||
		alice.Identity() == bob.Identity() || phone.Identity() == alice.Identity() {
		t.Fatalf("identities collided: alice=%q bob=%q phone=%q master=%q",
			alice.Identity(), bob.Identity(), phone.Identity(), master.Identity())
	}

	if got := PeerAddr(context.Background()); got != "" {
		t.Fatalf("bare PeerAddr = %q", got)
	}
	if got := PeerAddr(WithPeerAddr(context.Background(), "198.51.100.7:41234")); got != "198.51.100.7:41234" {
		t.Fatalf("PeerAddr = %q", got)
	}

	for _, tc := range []struct {
		name, remote, peer, want string
	}{
		{"recorded peer preferred", "203.0.113.9:5000", "198.51.100.7:41234", "198.51.100.7"},
		{"remote fallback", "198.51.100.7:41234", "", "198.51.100.7"},
		{"no port unchanged", "unix-socket", "", "unix-socket"},
	} {
		req := httptest.NewRequest(http.MethodGet, "/api/agents", nil)
		req.RemoteAddr = tc.remote
		if tc.peer != "" || tc.name == "remote fallback" {
			req = req.WithContext(WithPeerAddr(req.Context(), tc.peer))
		}
		if got := ClientIP(req); got != tc.want {
			t.Fatalf("%s: ClientIP = %q, want %q", tc.name, got, tc.want)
		}
	}
}
