package remote

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const tokenBytes = 32

// Principal identifies the authenticated client for audit and authorization.
type Principal struct {
	Kind     string
	DeviceID string
	Label    string
	// UserID is set for browser sessions authenticated by a login cookie.
	UserID string
	// Role is the account's role on this daemon and is set only for PrincipalUser.
	Role string
	// SessionID is the browser login this request came through, set only for PrincipalUser.
	SessionID string
	// SessionExpiresAt is the session's expiry in Unix milliseconds after this request's check, set only for PrincipalUser.
	SessionExpiresAt int64
	// SessionRenewed reports that this request slid the session's expiry.
	SessionRenewed bool
}

const (
	PrincipalMaster = "master"
	PrincipalDevice = "device"
	PrincipalUser   = "user"
)

// Identity is the stable key for whoever is behind this principal: the account for a browser session, the device for a paired client.
func (p Principal) Identity() string {
	if p.UserID != "" {
		return p.UserID
	}
	return p.DeviceID
}

// SessionCookieName is the browser login cookie.
const SessionCookieName = "kin_session"

type principalContextKey struct{}
type tokenContextKey struct{}

// PrincipalFromContext returns the authenticated principal, if any.
func PrincipalFromContext(ctx context.Context) (Principal, bool) {
	p, ok := ctx.Value(principalContextKey{}).(Principal)
	return p, ok
}

// TokenFromContext returns the credential used for an authenticated request.
func TokenFromContext(ctx context.Context) (string, bool) {
	token, ok := ctx.Value(tokenContextKey{}).(string)
	return token, ok && token != ""
}

// DeviceLookup authenticates a native-client token and returns its principal.
type DeviceLookup func(context.Context, string) (Principal, bool)

// SessionLookup authenticates a browser login cookie and returns its principal.
type SessionLookup func(context.Context, string) (Principal, bool)

// SessionRefresh reissues the browser's session cookie after a check slid the session's expiry.
type SessionRefresh func(w http.ResponseWriter, r *http.Request, credential string, expiresAt int64)

// StateDirEnv overrides the daemon state directory.
const StateDirEnv = "KIN_STATE_DIR"

// StateDir returns the daemon state directory: $KIN_STATE_DIR when set, otherwise ~/.kin.
func StateDir() (string, error) {
	if dir := strings.TrimSpace(os.Getenv(StateDirEnv)); dir != "" {
		return dir, nil
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", fmt.Errorf("home dir: %w", err)
	}
	return filepath.Join(home, ".kin"), nil
}

// TokenFile returns the path of the daemon auth token.
func TokenFile(stateDir string) string {
	return filepath.Join(stateDir, "token")
}

// EnsureToken loads ~/.kin/token or generates a new 32-byte hex token on first run.
func EnsureToken(stateDir string) (string, error) {
	if err := os.MkdirAll(stateDir, 0o700); err != nil {
		return "", fmt.Errorf("create state dir: %w", err)
	}
	path := TokenFile(stateDir)
	data, err := os.ReadFile(path)
	if err == nil {
		tok := strings.TrimSpace(string(data))
		if tok != "" {
			return tok, nil
		}
	} else if !os.IsNotExist(err) {
		return "", fmt.Errorf("read token: %w", err)
	}

	return writeNewToken(path)
}

// RotateToken regenerates ~/.kin/token (spec §7.3).
func RotateToken(stateDir string) (string, error) {
	if err := os.MkdirAll(stateDir, 0o700); err != nil {
		return "", fmt.Errorf("create state dir: %w", err)
	}
	return writeNewToken(TokenFile(stateDir))
}

// ReadToken reads the current token from stateDir (empty string if missing).
func ReadToken(stateDir string) (string, error) {
	data, err := os.ReadFile(TokenFile(stateDir))
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(data)), nil
}

func writeNewToken(path string) (string, error) {
	raw := make([]byte, tokenBytes)
	if _, err := rand.Read(raw); err != nil {
		return "", fmt.Errorf("generate token: %w", err)
	}
	tok := hex.EncodeToString(raw)
	if err := os.WriteFile(path, []byte(tok+"\n"), 0o600); err != nil {
		return "", fmt.Errorf("write token: %w", err)
	}
	return tok, nil
}

// Auth protects handlers with Bearer / ?token= auth (spec §6).
type Auth struct {
	// staticToken is used when tokenPath is empty (tests / fixed token).
	staticToken string
	// tokenPath, when non-empty, is read on each request.
	tokenPath string

	fail    *failLimiter
	device  DeviceLookup
	session SessionLookup
	refresh SessionRefresh
}

// NewAuth returns middleware-capable auth for a fixed token (tests).
func NewAuth(token string) *Auth {
	return &Auth{
		staticToken: token,
		fail:        newFailLimiter(20, time.Minute),
	}
}

// NewFileAuth returns auth that re-reads the token file per request.
func NewFileAuth(tokenPath string) *Auth {
	return &Auth{
		tokenPath: tokenPath,
		fail:      newFailLimiter(20, time.Minute),
	}
}

// SetDeviceLookup enables scoped device-token authentication in addition to the daemon master token.
func (a *Auth) SetDeviceLookup(lookup DeviceLookup) {
	a.device = lookup
}

// SetSessionLookup enables browser-cookie authentication.
func (a *Auth) SetSessionLookup(lookup SessionLookup) {
	a.session = lookup
}

// SetSessionRefresh enables reissuing the browser cookie when a session check slides its expiry.
func (a *Auth) SetSessionRefresh(refresh SessionRefresh) {
	a.refresh = refresh
}

func (a *Auth) loadToken() (string, error) {
	if a.tokenPath != "" {
		data, err := os.ReadFile(a.tokenPath)
		if err != nil {
			return "", fmt.Errorf("read auth token: %w", err)
		}
		tok := strings.TrimSpace(string(data))
		if tok == "" {
			return "", fmt.Errorf("read auth token: token is empty")
		}
		return tok, nil
	}
	return a.staticToken, nil
}

// Token returns the currently accepted token (from file or static).
func (a *Auth) Token() string {
	token, _ := a.loadToken()
	return token
}

// Middleware rejects unauthenticated requests with 401.
func (a *Auth) Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		principal, credential, ok := a.resolve(r)
		if ok {
			if principal.SessionRenewed && a.refresh != nil {
				a.refresh(w, r, credential, principal.SessionExpiresAt)
			}
			ctx := context.WithValue(r.Context(), principalContextKey{}, principal)
			ctx = context.WithValue(ctx, tokenContextKey{}, credential)
			next.ServeHTTP(w, r.WithContext(ctx))
			return
		}
		ip := ClientIP(r)
		if a.fail.blocked(ip) {
			http.Error(w, `{"error":"too many auth failures"}`, http.StatusTooManyRequests)
			return
		}
		a.fail.record(ip)
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("WWW-Authenticate", `Bearer realm="kin"`)
		http.Error(w, `{"error":"unauthorized"}`, http.StatusUnauthorized)
	})
}

// Identify resolves the caller's principal from the credentials the middleware accepts, without requiring one.
func (a *Auth) Identify(r *http.Request) (Principal, bool) {
	principal, _, ok := a.resolve(r)
	return principal, ok
}

func (a *Auth) resolve(r *http.Request) (Principal, string, bool) {
	got := extractToken(r)
	want, err := a.loadToken()
	if err == nil && want != "" && secureEqual(got, want) {
		return Principal{Kind: PrincipalMaster, DeviceID: "master", Label: "daemon master token"}, got, true
	}
	if a.device != nil && got != "" {
		if principal, ok := a.device(r.Context(), got); ok {
			return principal, got, true
		}
	}
	if a.session != nil {
		if cookie, err := r.Cookie(SessionCookieName); err == nil && cookie.Value != "" {
			if principal, ok := a.session(r.Context(), cookie.Value); ok {
				return principal, cookie.Value, true
			}
		}
	}
	return Principal{}, "", false
}

// AllowAttempt reports whether ip is still under the auth failure limit.
func (a *Auth) AllowAttempt(r *http.Request) bool {
	return !a.fail.blocked(ClientIP(r))
}

// NoteFailure records one failed attempt against the request's peer IP.
func (a *Auth) NoteFailure(r *http.Request) {
	a.fail.record(ClientIP(r))
}

func extractToken(r *http.Request) string {
	if h := r.Header.Get("Authorization"); h != "" {
		const p = "Bearer "
		if strings.HasPrefix(h, p) {
			return strings.TrimSpace(h[len(p):])
		}
		// Also accept raw "Bearer" case-insensitive prefix.
		if len(h) > 7 && strings.EqualFold(h[:7], "bearer ") {
			return strings.TrimSpace(h[7:])
		}
	}
	return r.URL.Query().Get("token")
}

func secureEqual(a, b string) bool {
	if len(a) != len(b) {
		// Still do a compare to reduce timing signal on length; use dummy.
		subtle.ConstantTimeCompare([]byte(a), []byte(a))
		return false
	}
	return subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1
}

// NewSecret returns a cryptographically random URL-safe secret.
func NewSecret() (string, error) {
	raw := make([]byte, tokenBytes)
	if _, err := rand.Read(raw); err != nil {
		return "", fmt.Errorf("generate secret: %w", err)
	}
	return hex.EncodeToString(raw), nil
}

// HashToken returns the fixed-size digest persisted for device credentials and pairing sessions.
func HashToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

// peerAddrKey stores the address of the connection a request actually arrived
// on, before any middleware has rewritten RemoteAddr from a forwarding header.
type peerAddrKey struct{}

// WithPeerAddr records the TCP peer: the connection's own address, which no header can change.
func WithPeerAddr(ctx context.Context, addr string) context.Context {
	return context.WithValue(ctx, peerAddrKey{}, addr)
}

// PeerAddr returns the recorded TCP peer, or "" when nothing recorded one.
func PeerAddr(ctx context.Context) string {
	addr, _ := ctx.Value(peerAddrKey{}).(string)
	return addr
}

// ClientIP is the address a per-caller decision is made about, and the one recorded as a session's origin.
func ClientIP(r *http.Request) string {
	addr := r.RemoteAddr
	if peer := PeerAddr(r.Context()); peer != "" && !trustedProxy(r.Context()) {
		addr = peer
	}
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		return addr
	}
	return host
}

type trustProxyKey struct{}

// WithTrustedProxy marks the request as arriving through a proxy whose forwarding headers may be believed.
func WithTrustedProxy(ctx context.Context) context.Context {
	return context.WithValue(ctx, trustProxyKey{}, true)
}

func trustedProxy(ctx context.Context) bool {
	v, _ := ctx.Value(trustProxyKey{}).(bool)
	return v
}

type failLimiter struct {
	mu       sync.Mutex
	limit    int
	window   time.Duration
	failures map[string][]time.Time
}

func newFailLimiter(limit int, window time.Duration) *failLimiter {
	return &failLimiter{
		limit:    limit,
		window:   window,
		failures: make(map[string][]time.Time),
	}
}

func (f *failLimiter) record(ip string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	now := time.Now()
	f.failures[ip] = append(prune(f.failures[ip], now, f.window), now)
}

func (f *failLimiter) blocked(ip string) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	now := time.Now()
	f.failures[ip] = prune(f.failures[ip], now, f.window)
	return len(f.failures[ip]) >= f.limit
}

func prune(ts []time.Time, now time.Time, window time.Duration) []time.Time {
	cut := now.Add(-window)
	i := 0
	for i < len(ts) && ts[i].Before(cut) {
		i++
	}
	if i == 0 {
		return ts
	}
	return append([]time.Time(nil), ts[i:]...)
}
