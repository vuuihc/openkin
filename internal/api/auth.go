package api

import (
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"net/url"
	"strings"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"

	"github.com/vuuihc/openkin/internal/auth"
	"github.com/vuuihc/openkin/internal/remote"
	"github.com/vuuihc/openkin/internal/store"
)

type authStatus struct {
	NeedsBootstrap bool           `json:"needs_bootstrap"`
	Claimable      bool           `json:"claimable"`
	Authenticated  bool           `json:"authenticated"`
	Providers      []authProvider `json:"providers"`
	User           *authUser      `json:"user,omitempty"`
}

type authProvider struct {
	ID       string `json:"id"`
	Label    string `json:"label"`
	Kind     string `json:"kind"` // "password" | "oidc"
	StartURL string `json:"start_url,omitempty"`
}

type authUser struct {
	ID            string   `json:"id"`
	Email         string   `json:"email,omitempty"`
	EmailVerified bool     `json:"email_verified"`
	EmailSource   string   `json:"email_source,omitempty"`
	DisplayName   string   `json:"display_name,omitempty"`
	Identities    []string `json:"identities,omitempty"`
	// Linked is one entry per login credential, with the id the unbind route takes.
	Linked []linkedIdentity `json:"linked,omitempty"`
}

// linkedIdentity is one removable login credential of the signed-in account.
type linkedIdentity struct {
	ID       string `json:"id"`
	Provider string `json:"provider"`
}

// accountsEnabled reports whether this process has an account system at all.
// Standalone daemons keep the token-only behavior they have always had.
func (s *Server) accountsEnabled() bool {
	return s.Accounts != nil
}

func (s *Server) handleAuthStatus(w http.ResponseWriter, r *http.Request) {
	if !s.accountsEnabled() {
		// A standalone daemon has no accounts; the console keeps using its token.
		writeJSON(w, http.StatusOK, authStatus{Providers: []authProvider{}})
		return
	}
	out := authStatus{Providers: s.authProviders()}
	needs, err := s.Accounts.NeedsBootstrap(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "read account state")
		return
	}
	out.NeedsBootstrap = needs
	if needs {
		active, err := s.Accounts.BootstrapCodeActive(r.Context())
		if err != nil {
			writeError(w, http.StatusInternalServerError, "read account state")
			return
		}
		out.Claimable = active
	}
	if user, ok := s.currentUser(r); ok {
		out.Authenticated = true
		out.User = s.authUserView(r, user)
	}
	writeJSON(w, http.StatusOK, out)
}

func (s *Server) authProviders() []authProvider {
	out := []authProvider{{ID: store.ProviderPassword, Label: "password", Kind: "password"}}
	if s.OIDC != nil {
		cfg := s.OIDC.Config()
		out = append(out, authProvider{
			ID:       cfg.ProviderKey(),
			Label:    cfg.ProviderLabel(),
			Kind:     "oidc",
			StartURL: "/api/auth/oidc/start",
		})
	}
	return out
}

func (s *Server) authUserView(r *http.Request, user store.User) *authUser {
	view := &authUser{
		ID:            user.ID,
		Email:         user.Email,
		EmailVerified: user.EmailVerified,
		EmailSource:   user.EmailSource,
		DisplayName:   user.DisplayName,
	}
	if identities, err := s.Store.ListIdentities(r.Context(), user.ID); err == nil {
		seen := make(map[string]bool, len(identities))
		for _, identity := range identities {
			view.Linked = append(view.Linked, linkedIdentity{
				ID:       identity.ID,
				Provider: identity.Provider,
			})
			if seen[identity.Provider] {
				continue
			}
			seen[identity.Provider] = true
			view.Identities = append(view.Identities, identity.Provider)
		}
	}
	return view
}

func (s *Server) currentUser(r *http.Request) (store.User, bool) {
	if s.Accounts == nil {
		return store.User{}, false
	}
	cookie, err := r.Cookie(remote.SessionCookieName)
	if err != nil || cookie.Value == "" {
		return store.User{}, false
	}
	user, err := s.Accounts.Authenticate(r.Context(), cookie.Value)
	if err != nil {
		return store.User{}, false
	}
	return user, true
}

type bootstrapRequest struct {
	Code        string `json:"code"`
	Email       string `json:"email"`
	Password    string `json:"password"`
	DisplayName string `json:"display_name"`
}

func (s *Server) handleAuthBootstrap(w http.ResponseWriter, r *http.Request) {
	if !s.accountsEnabled() {
		writeError(w, http.StatusNotFound, "accounts are not enabled")
		return
	}
	if !s.Auth.AllowAttempt(r) {
		writeJSON(w, http.StatusTooManyRequests, authErrorBody("rate_limited", "too many attempts"))
		return
	}
	var req bootstrapRequest
	if !decodeJSONBody(w, r, &req) {
		return
	}
	session, err := s.Accounts.ClaimWithPassword(r.Context(), req.Code, req.Email, req.Password, req.DisplayName, sessionMeta(r))
	if err != nil {
		s.Auth.NoteFailure(r)
		writeJSON(w, http.StatusBadRequest, authError(err))
		return
	}
	s.setSessionCookie(w, r, session)
	writeJSON(w, http.StatusOK, map[string]any{
		"user":       s.authUserView(r, session.User),
		"expires_at": session.ExpiresAt.UnixMilli(),
	})
}

func (s *Server) handleAuthInvite(w http.ResponseWriter, r *http.Request) {
	if !s.accountsEnabled() {
		writeError(w, http.StatusNotFound, "accounts are not enabled")
		return
	}
	invite, err := s.Accounts.IssueInvite(r.Context())
	if err != nil {
		writeError(w, http.StatusInternalServerError, "could not create an invitation")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"code":       invite.Code,
		"expires_at": invite.ExpiresAt.UnixMilli(),
	})
}

type joinRequest struct {
	Code        string `json:"code"`
	Email       string `json:"email"`
	Password    string `json:"password"`
	DisplayName string `json:"display_name"`
}

func (s *Server) handleAuthJoin(w http.ResponseWriter, r *http.Request) {
	if !s.accountsEnabled() {
		writeError(w, http.StatusNotFound, "accounts are not enabled")
		return
	}
	if !s.Auth.AllowAttempt(r) {
		writeJSON(w, http.StatusTooManyRequests, authErrorBody("rate_limited", "too many attempts"))
		return
	}
	var req joinRequest
	if !decodeJSONBody(w, r, &req) {
		return
	}
	session, err := s.Accounts.RedeemInvite(r.Context(), req.Code, req.Email, req.Password, req.DisplayName, sessionMeta(r))
	if err != nil {
		s.Auth.NoteFailure(r)
		writeJSON(w, http.StatusBadRequest, authError(err))
		return
	}
	s.setSessionCookie(w, r, session)
	writeJSON(w, http.StatusOK, map[string]any{
		"user":       s.authUserView(r, session.User),
		"expires_at": session.ExpiresAt.UnixMilli(),
	})
}

type loginRequest struct {
	Email    string `json:"email"`
	Password string `json:"password"`
}

func (s *Server) handleAuthLogin(w http.ResponseWriter, r *http.Request) {
	if !s.accountsEnabled() {
		writeError(w, http.StatusNotFound, "accounts are not enabled")
		return
	}
	if !s.Auth.AllowAttempt(r) {
		writeJSON(w, http.StatusTooManyRequests, authErrorBody("rate_limited", "too many attempts"))
		return
	}
	var req loginRequest
	if !decodeJSONBody(w, r, &req) {
		return
	}
	session, err := s.Accounts.LoginPassword(r.Context(), req.Email, req.Password, sessionMeta(r))
	if err != nil {
		s.Auth.NoteFailure(r)
		writeJSON(w, http.StatusUnauthorized, authError(err))
		return
	}
	s.setSessionCookie(w, r, session)
	writeJSON(w, http.StatusOK, map[string]any{
		"user":       s.authUserView(r, session.User),
		"expires_at": session.ExpiresAt.UnixMilli(),
	})
}

type loginLinkRequest struct {
	Token string `json:"token"`
}

func (s *Server) handleAuthLoginLink(w http.ResponseWriter, r *http.Request) {
	if !s.accountsEnabled() {
		writeError(w, http.StatusNotFound, "accounts are not enabled")
		return
	}
	if !s.Auth.AllowAttempt(r) {
		writeJSON(w, http.StatusTooManyRequests, authErrorBody("rate_limited", "too many attempts"))
		return
	}
	var req loginLinkRequest
	if !decodeJSONBody(w, r, &req) {
		return
	}
	session, err := s.Accounts.ConsumeLoginLink(r.Context(), req.Token, sessionMeta(r))
	if err != nil {
		s.Auth.NoteFailure(r)
		writeJSON(w, http.StatusUnauthorized, authError(err))
		return
	}
	s.setSessionCookie(w, r, session)
	writeJSON(w, http.StatusOK, map[string]any{
		"user":       s.authUserView(r, session.User),
		"expires_at": session.ExpiresAt.UnixMilli(),
	})
}

type loginCodeRequest struct {
	Code      string `json:"code"`
	DeviceKey string `json:"device_key"`
}

func (s *Server) handleAuthLoginCodeExchange(w http.ResponseWriter, r *http.Request) {
	if !s.accountsEnabled() {
		writeError(w, http.StatusNotFound, "accounts are not enabled")
		return
	}
	if !s.Auth.AllowAttempt(r) {
		writeJSON(w, http.StatusTooManyRequests, authErrorBody("rate_limited", "too many attempts"))
		return
	}
	var req loginCodeRequest
	if !decodeJSONBody(w, r, &req) {
		return
	}
	link, err := s.Accounts.ExchangeLoginCode(r.Context(), req.Code, req.DeviceKey, sessionMeta(r))
	if err != nil {
		s.Auth.NoteFailure(r)
		writeJSON(w, http.StatusUnauthorized, authError(err))
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"login_token": link.Token,
		"expires_at":  link.ExpiresAt.UnixMilli(),
	})
}

func (s *Server) handleAuthLogout(w http.ResponseWriter, r *http.Request) {
	if s.accountsEnabled() {
		if cookie, err := r.Cookie(remote.SessionCookieName); err == nil {
			if err := s.Accounts.Logout(r.Context(), cookie.Value); err != nil {
				// The session and its push registrations are deleted in one transaction; a failure leaves both.
				log.Printf("auth: logout: %v", err)
				s.clearSessionCookie(w, r)
				writeError(w, http.StatusInternalServerError, "could not end the session")
				return
			}
		}
	}
	s.clearSessionCookie(w, r)
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleAuthMe(w http.ResponseWriter, r *http.Request) {
	user, ok := s.currentUser(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "not signed in")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"user": s.authUserView(r, user)})
}

func (s *Server) handleAuthUnlinkIdentity(w http.ResponseWriter, r *http.Request) {
	user, ok := s.currentUser(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "not signed in")
		return
	}
	// chi's {id} pattern cannot match an empty segment, so a missing id is
	// already 404 by routing — no 400 branch to write.
	id := chi.URLParam(r, "id")
	switch err := s.Accounts.UnlinkIdentity(r.Context(), user.ID, id); {
	case errors.Is(err, auth.ErrLastCredential):
		writeError(w, http.StatusConflict,
			"this is the account's only way to sign in; add another login before removing it")

	case errors.Is(err, store.ErrNotFound):
		writeError(w, http.StatusNotFound, "identity not found")
	case err != nil:
		writeError(w, http.StatusInternalServerError, "could not remove the sign-in method")
	default:
		w.WriteHeader(http.StatusNoContent)
	}
}

func (s *Server) handleOIDCStart(w http.ResponseWriter, r *http.Request) {
	if s.OIDC == nil {
		writeError(w, http.StatusNotFound, "no identity provider is configured")
		return
	}
	bindUserID := ""
	if user, ok := s.currentUser(r); ok {
		bindUserID = user.ID
	}
	deviceKey := loginCodeDeviceKey(r.URL.Query().Get("device_key"))
	returnTo := safeReturnTo(r.URL.Query().Get("return_to"))
	authURL, err := s.OIDC.Begin(bindUserID, returnTo, deviceKey)
	if err != nil {
		writeError(w, http.StatusInternalServerError, "start sign-in")
		return
	}
	http.Redirect(w, r, authURL, http.StatusFound)
}

func (s *Server) handleOIDCCallback(w http.ResponseWriter, r *http.Request) {
	if s.OIDC == nil {
		writeError(w, http.StatusNotFound, "no identity provider is configured")
		return
	}
	query := r.URL.Query()
	if providerErr := query.Get("error"); providerErr != "" {
		// The provider bounced before completing: take the flow out of play and
		// route the failure by where it started.
		req := s.OIDC.Abort(query.Get("state"))
		s.redirectAuthOutcome(w, r, req.DeviceKey(), "", "provider_error", providerErr)
		return
	}
	ident, req, err := s.OIDC.Complete(r.Context(), query.Get("state"), query.Get("code"))
	if err != nil {
		// Complete returns the flow's metadata even on failure (empty only for
		// an unknown or replayed state, which started on no surface at all).
		s.redirectAuthOutcome(w, r, req.DeviceKey(), "", "sign_in_failed", "sign-in could not be completed")
		return
	}
	deviceKey := loginCodeDeviceKey(req.DeviceKey())
	returnTo := safeReturnTo(req.ReturnTo())

	if req.BindUserID() != "" {
		user, ok := s.currentUser(r)
		if !ok || user.ID != req.BindUserID() {
			s.redirectAuthOutcome(w, r, deviceKey, returnTo, "session_expired", "sign in before linking another login")
			return
		}
		if err := s.Accounts.LinkIdentity(r.Context(), user.ID, ident); err != nil {
			s.redirectAuthOutcome(w, r, deviceKey, returnTo, authErrorCode(err), authErrorMessage(err))
			return
		}
		http.Redirect(w, r, withAuthNotice(returnTo, "linked"), http.StatusFound)
		return
	}

	session, err := s.Accounts.LoginIdentity(r.Context(), ident, sessionMeta(r))
	if err != nil {
		s.redirectAuthOutcome(w, r, deviceKey, returnTo, authErrorCode(err), authErrorMessage(err))
		return
	}
	if deviceKey != "" {
		code, cerr := s.Accounts.NewLoginCode(r.Context(), session.User.ID, deviceKey)
		if cerr != nil {
			log.Printf("api: mint login code: %v", cerr)
			redirectLoginCodeError(w, "sign_in_failed", deviceKey)
			return
		}
		redirectLoginCode(w, code.Token)
		return
	}
	s.setSessionCookie(w, r, session)
	http.Redirect(w, r, withAuthNotice(returnTo, "signed-in"), http.StatusFound)
}

func redirectLoginCode(w http.ResponseWriter, code string) {
	target := url.URL{Scheme: "kin", Host: "auth-callback"}
	q := url.Values{}
	q.Set("code", code)
	target.RawQuery = q.Encode()
	http.Redirect(w, dummyRequest(), target.String(), http.StatusFound)
}

func (s *Server) redirectAuthOutcome(w http.ResponseWriter, r *http.Request, deviceKey, returnTo, code, message string) {
	if deviceKey != "" {
		redirectLoginCodeError(w, code, deviceKey)
		return
	}
	s.redirectAuthError(w, r, returnTo, code, message)
}

func redirectLoginCodeError(w http.ResponseWriter, code, deviceKey string) {
	target := url.URL{Scheme: "kin", Host: "auth-callback"}
	q := url.Values{}
	q.Set("error", code)
	if deviceKey != "" {
		q.Set("device_key", deviceKey)
	}
	target.RawQuery = q.Encode()
	http.Redirect(w, dummyRequest(), target.String(), http.StatusFound)
}

// dummyRequest satisfies http.Redirect's referer logic; the scheme the app
// lands on is not derived from the request.
func dummyRequest() *http.Request {
	req, _ := http.NewRequest(http.MethodGet, "https://kin.example.com/api/auth/oidc/callback", nil)
	return req
}

func loginCodeDeviceKey(raw string) string {
	const maxLen = 128
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || len(trimmed) > maxLen {
		return ""
	}
	return trimmed
}

func (s *Server) redirectAuthError(w http.ResponseWriter, r *http.Request, returnTo, code, message string) {
	target := withAuthQuery(returnTo, "auth_error="+url.QueryEscape(message)+
		"&auth_error_code="+url.QueryEscape(code))
	http.Redirect(w, r, target, http.StatusFound)
}

func (s *Server) setSessionCookie(w http.ResponseWriter, r *http.Request, session auth.Session) {
	http.SetCookie(w, &http.Cookie{
		Name:     remote.SessionCookieName,
		Value:    session.Token,
		Path:     "/",
		Expires:  session.ExpiresAt,
		HttpOnly: true,
		// Secure is set from the request so a plain-HTTP standalone daemon on
		// loopback still works; a Hub behind TLS always gets it.
		Secure:   requestIsSecure(r),
		SameSite: http.SameSiteLaxMode,
	})
}

func (s *Server) clearSessionCookie(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, &http.Cookie{
		Name:     remote.SessionCookieName,
		Value:    "",
		Path:     "/",
		MaxAge:   -1,
		HttpOnly: true,
		Secure:   requestIsSecure(r),
		SameSite: http.SameSiteLaxMode,
	})
}

func requestIsSecure(r *http.Request) bool {
	return r.TLS != nil || strings.EqualFold(r.Header.Get("X-Forwarded-Proto"), "https")
}

func sessionMeta(r *http.Request) auth.SessionMeta {
	return auth.SessionMeta{
		UserAgent: r.UserAgent(),
		IP:        clientIPOf(r),
	}
}

func authErrorMessage(err error) string {
	switch {
	case errors.Is(err, auth.ErrInvalidCredentials):
		return "email or password is incorrect"
	case errors.Is(err, auth.ErrBootstrapUnavailable):
		return "that claim code is not valid or has expired"
	case errors.Is(err, auth.ErrInviteUnavailable):
		return "that invitation is not valid or has expired"
	case errors.Is(err, auth.ErrLoginLinkUnavailable):
		return "that sign-in link is not valid or has expired"
	case errors.Is(err, auth.ErrRegistrationClosed):
		return "this hub already has an owner; sign in instead"
	case errors.Is(err, auth.ErrIdentityNotLinked):
		return "this sign-in is not linked to an account here; sign in with your password, then link it under Settings"
	case errors.Is(err, auth.ErrWeakPassword):
		return err.Error()
	case errors.Is(err, auth.ErrIdentityTaken):
		return "that login is already linked to another account"
	case errors.Is(err, auth.ErrEmailTaken):
		return "that email already has an account here; sign in instead"
	default:
		return "sign-in failed"
	}
}

func authErrorCode(err error) string {
	switch {
	case errors.Is(err, auth.ErrInvalidCredentials):
		return "invalid_credentials"
	case errors.Is(err, auth.ErrBootstrapUnavailable):
		return "claim_code_invalid"
	case errors.Is(err, auth.ErrInviteUnavailable):
		return "invite_invalid"
	case errors.Is(err, auth.ErrLoginLinkUnavailable):
		return "login_link_invalid"
	case errors.Is(err, auth.ErrLoginCodeUnavailable):
		return "login_code_invalid"
	case errors.Is(err, auth.ErrRegistrationClosed):
		return "registration_closed"
	case errors.Is(err, auth.ErrIdentityNotLinked):
		return "identity_not_linked"
	case errors.Is(err, auth.ErrWeakPassword):
		return "weak_password"
	case errors.Is(err, auth.ErrIdentityTaken):
		return "identity_taken"
	case errors.Is(err, auth.ErrEmailTaken):
		return "email_taken"
	default:
		return "sign_in_failed"
	}
}

func authErrorBody(code, message string) map[string]string {
	return map[string]string{"error": message, "code": code}
}

func authError(err error) map[string]string {
	return authErrorBody(authErrorCode(err), authErrorMessage(err))
}

func safeReturnTo(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || !strings.HasPrefix(trimmed, "/") {
		return "/"
	}
	// "//host" and "/\host" are protocol-relative and leave the origin.
	if strings.HasPrefix(trimmed, "//") || strings.HasPrefix(trimmed, "/\\") {
		return "/"
	}
	// TrimSpace only drops the control characters at the ends; one in the
	// middle is not part of a path anybody typed.
	if strings.ContainsFunc(trimmed, isControlRune) {
		return "/"
	}
	// Only what precedes the first "?" or "#" decides the origin.
	origin := trimmed
	if i := strings.IndexAny(origin, "?#"); i >= 0 {
		origin = origin[:i]
	}
	if !originStaysLocal(origin) {
		return "/"
	}
	return trimmed
}

func isControlRune(r rune) bool {
	return r < 0x20 || r == 0x7f
}

func originStaysLocal(origin string) bool {
	current := origin
	for round := 0; round < 2; round++ {
		decoded, err := url.PathUnescape(current)
		if err != nil || !utf8.ValidString(decoded) {
			return false
		}
		if decoded == current {
			return true
		}
		if strings.Count(decoded, "/")+strings.Count(decoded, `\`) >
			strings.Count(current, "/")+strings.Count(current, `\`) {
			return false
		}
		if strings.ContainsFunc(decoded, isControlRune) {
			return false
		}
		current = decoded
	}
	return true
}

func authReturnTarget(returnTo string) (path, fragment string) {
	target := safeReturnTo(returnTo)
	if i := strings.IndexByte(target, '#'); i >= 0 {
		return target[:i], target[i:]
	}
	return target, ""
}

// withAuthQuery appends an already-encoded query (no leading "?" or "&") to a
// return path, before any fragment, and re-appends the fragment.
func withAuthQuery(returnTo, query string) string {
	path, fragment := authReturnTarget(returnTo)
	separator := "?"
	if strings.Contains(path, "?") {
		separator = "&"
	}
	return path + separator + query + fragment
}

func withAuthNotice(returnTo, notice string) string {
	if notice == "" {
		return withAuthQuery(returnTo, "")
	}
	return withAuthQuery(returnTo, "auth_notice="+url.QueryEscape(notice))
}

// decodeJSONBody reads a JSON request body with a size cap and reports whether
// decoding succeeded, writing the error response itself when it did not.
func decodeJSONBody(w http.ResponseWriter, r *http.Request, dst any) bool {
	// 64 KiB is far more than any auth payload needs and keeps a hostile caller
	// from making the daemon buffer something unbounded.
	body := http.MaxBytesReader(w, r.Body, 64<<10)
	decoder := json.NewDecoder(body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(dst); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body")
		return false
	}
	return true
}

func clientIPOf(r *http.Request) string {
	return remote.ClientIP(r)
}
