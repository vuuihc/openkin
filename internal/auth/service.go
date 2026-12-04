package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/oklog/ulid/v2"

	"github.com/vuuihc/openkin/internal/store"
)

// Defaults for the Hub's account system.
const (
	DefaultSessionTTL   = 30 * 24 * time.Hour
	DefaultBootstrapTTL = 24 * time.Hour

	// DefaultInviteTTL is longer than a claim code's day.
	DefaultInviteTTL = 7 * 24 * time.Hour

	// DefaultLoginLinkTTL is minutes, not days, because of how the link travels: an agent prints it into a chat transcript and a terminal scrollback, both of which keep it long after it is spent.
	DefaultLoginLinkTTL = 30 * time.Minute

	// DefaultLoginCodeTTL bounds the system-browser callback hop (T6): the app is in the foreground holding an ASWebAuthenticationSession result, and the exchange happens immediately.
	DefaultLoginCodeTTL = 5 * time.Minute

	// minPasswordLen is a floor, not a policy.
	minPasswordLen = 8

	// bootstrapAlphabet omits 0/O/1/I/L so a code read off `docker compose logs` cannot be mistyped into a different valid code.
	bootstrapAlphabet = "ABCDEFGHJKMNPQRSTVWXYZ23456789"
	bootstrapGroups   = 2
	bootstrapGroupLen = 5

	// inviteGroups is twice the claim code's length on purpose.
	inviteGroups   = 4
	inviteGroupLen = 5
)

// ErrRegistrationClosed is returned when a bootstrap path is used on a Hub that already has an owner.
var ErrRegistrationClosed = errors.New("auth: this hub already has an owner")

// ErrIdentityNotLinked means the provider authenticated somebody, but that identity is not attached to any account here.
var ErrIdentityNotLinked = errors.New("auth: this sign-in is not linked to an account on this hub")

// ErrBootstrapUnavailable means the supplied claim code is unknown, expired, or already spent.
var ErrBootstrapUnavailable = errors.New("auth: claim code is not valid")

// ErrInviteUnavailable means the supplied invitation is unknown, expired, already spent, or offered to a Hub that still has no owner.
var ErrInviteUnavailable = errors.New("auth: invitation is not valid")

// ErrWeakPassword means the password failed the length floor.
var ErrWeakPassword = fmt.Errorf("auth: password must be at least %d characters", minPasswordLen)

// ErrIdentityTaken means the federated identity is already linked to an account.
var ErrIdentityTaken = errors.New("auth: that login is already linked to another account")

// ErrEmailTaken means the address already has a password account on this Hub.
var ErrEmailTaken = errors.New("auth: that email already has an account here")

// ErrAccountNotFound means no password credential exists for the address.
var ErrAccountNotFound = errors.New("auth: no password account with that email")

// ErrLoginLinkUnavailable means the supplied sign-in link is unknown, expired, already spent, or belongs to a disabled account.
var ErrLoginLinkUnavailable = errors.New("auth: this sign-in link is not valid")

// ErrLoginCodeUnavailable means the supplied device-bound login code is unknown, expired, already spent, bound to a different device, or its account has since been disabled.
var ErrLoginCodeUnavailable = errors.New("auth: this sign-in code is not valid")

// ErrAccountDisabled means a link was requested for an account that has been switched off.
var ErrAccountDisabled = errors.New("auth: that account is disabled")

// ExternalIdentity is a verified assertion from an OIDC provider.
type ExternalIdentity struct {
	Provider      string
	Subject       string
	Email         string
	EmailVerified bool
	DisplayName   string
	Label         string
}

// SessionMeta is request context recorded on a new session for the device list.
type SessionMeta struct {
	UserAgent string
	IP        string
}

// Session is a freshly issued browser session.
type Session struct {
	Token     string
	ExpiresAt time.Time
	User      store.User
}

// Config tunes lifetimes. Zero values fall back to the defaults.
type Config struct {
	SessionTTL   time.Duration
	BootstrapTTL time.Duration
	InviteTTL    time.Duration
	LoginLinkTTL time.Duration
	LoginCodeTTL time.Duration
	Now          func() time.Time
	// OnMergedByEmail is called when a federated sign-in merged into an existing account by matching its verified email (D3).
	OnMergedByEmail func(userID, provider, label string)
}

// Service owns account creation, login, and session lifecycle.
type Service struct {
	store *store.Store
	cfg   Config
}

// New returns a Service backed by st.
func New(st *store.Store, cfg Config) *Service {
	if cfg.SessionTTL <= 0 {
		cfg.SessionTTL = DefaultSessionTTL
	}
	if cfg.BootstrapTTL <= 0 {
		cfg.BootstrapTTL = DefaultBootstrapTTL
	}
	if cfg.InviteTTL <= 0 {
		cfg.InviteTTL = DefaultInviteTTL
	}
	if cfg.LoginLinkTTL <= 0 {
		cfg.LoginLinkTTL = DefaultLoginLinkTTL
	}
	if cfg.LoginCodeTTL <= 0 {
		cfg.LoginCodeTTL = DefaultLoginCodeTTL
	}
	if cfg.Now == nil {
		cfg.Now = time.Now
	}
	return &Service{store: st, cfg: cfg}
}

func (s *Service) now() time.Time { return s.cfg.Now() }

// NeedsBootstrap reports whether the Hub is still unclaimed.
func (s *Service) NeedsBootstrap(ctx context.Context) (bool, error) {
	n, err := s.store.CountUsers(ctx)
	if err != nil {
		return false, err
	}
	return n == 0, nil
}

// IssueBootstrapCode mints a one-time owner-claim code and returns it in plaintext.
func (s *Service) IssueBootstrapCode(ctx context.Context) (string, error) {
	code, err := newBootstrapCode()
	if err != nil {
		return "", err
	}
	now := s.now()
	if err := s.store.IssueBootstrapToken(ctx, HashToken(NormalizeCode(code)),
		now.UnixMilli(), now.Add(s.cfg.BootstrapTTL).UnixMilli()); err != nil {
		return "", err
	}
	return code, nil
}

// BootstrapCodeActive reports whether an unspent claim code exists, which the login surface uses to decide between "claim this hub" and "sign...
func (s *Service) BootstrapCodeActive(ctx context.Context) (bool, error) {
	return s.store.HasActiveBootstrapToken(ctx, s.now().UnixMilli())
}

// ClaimWithPassword establishes the first owner using an email and password.
func (s *Service) ClaimWithPassword(ctx context.Context, code, email, password, displayName string, meta SessionMeta) (Session, error) {
	if err := validatePassword(password); err != nil {
		return Session{}, err
	}
	email = NormalizeEmail(email)
	if email == "" {
		return Session{}, fmt.Errorf("auth: email is required")
	}
	if strings.TrimSpace(displayName) == "" {
		displayName = email
	}
	return s.claim(ctx, code, store.User{
		Email:         email,
		EmailVerified: false,
		EmailSource:   store.ProviderPassword,
		DisplayName:   displayName,
	}, func(userID string, now time.Time) (store.UserIdentity, error) {
		hash, err := HashPassword(password)
		if err != nil {
			return store.UserIdentity{}, err
		}
		return store.UserIdentity{
			ID:         ulid.Make().String(),
			UserID:     userID,
			Provider:   store.ProviderPassword,
			Subject:    email,
			SecretHash: hash,
			Label:      "password",
			CreatedAt:  now.UnixMilli(),
		}, nil
	}, meta)
}

// ClaimWithIdentity establishes the first owner from a federated login.
func (s *Service) ClaimWithIdentity(ctx context.Context, code string, ident ExternalIdentity, meta SessionMeta) (Session, error) {
	if err := validateExternalIdentity(ident); err != nil {
		return Session{}, err
	}
	displayName := ident.DisplayName
	if strings.TrimSpace(displayName) == "" {
		displayName = ident.Email
	}
	if strings.TrimSpace(displayName) == "" {
		displayName = ident.Subject
	}
	return s.claim(ctx, code, store.User{
		Email:         NormalizeEmail(ident.Email),
		EmailVerified: ident.EmailVerified,
		EmailSource:   ident.Provider,
		DisplayName:   displayName,
	}, func(userID string, now time.Time) (store.UserIdentity, error) {
		return identityFromExternal(userID, ident, now), nil
	}, meta)
}

// claim is the shared body of the two bootstrap paths: it checks the Hub is
// still unowned, spends the code, and creates the account that now owns it.
func (s *Service) claim(
	ctx context.Context,
	code string,
	user store.User,
	buildIdentity func(userID string, now time.Time) (store.UserIdentity, error),
	meta SessionMeta,
) (Session, error) {
	needs, err := s.NeedsBootstrap(ctx)
	if err != nil {
		return Session{}, err
	}
	if !needs {
		return Session{}, ErrRegistrationClosed
	}
	if err := s.store.ConsumeBootstrapToken(ctx, HashToken(NormalizeCode(code)), s.now().UnixMilli()); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return Session{}, ErrBootstrapUnavailable
		}
		return Session{}, err
	}
	// Claiming the Hub is what makes an account its owner, so the role is set
	// here rather than by either caller: both bootstrap paths mean the same thing.
	return s.createAccount(ctx, user, store.RoleOwner, buildIdentity, meta)
}

// Invitation is a freshly minted invitation.
type Invitation struct {
	Code      string
	ExpiresAt time.Time
}

// IssueInvite mints a one-time invitation.
func (s *Service) IssueInvite(ctx context.Context) (Invitation, error) {
	code, err := newInviteCode()
	if err != nil {
		return Invitation{}, err
	}
	now := s.now()
	expiresAt := now.Add(s.cfg.InviteTTL)
	if err := s.store.IssueInviteToken(ctx, HashToken(NormalizeCode(code)),
		now.UnixMilli(), expiresAt.UnixMilli()); err != nil {
		return Invitation{}, err
	}
	return Invitation{Code: code, ExpiresAt: expiresAt}, nil
}

// RedeemInvite creates a member account from an owner-issued invitation.
func (s *Service) RedeemInvite(
	ctx context.Context,
	code, email, password, displayName string,
	meta SessionMeta,
) (Session, error) {
	if err := validatePassword(password); err != nil {
		return Session{}, err
	}
	email = NormalizeEmail(email)
	if email == "" {
		return Session{}, fmt.Errorf("auth: email is required")
	}
	if strings.TrimSpace(displayName) == "" {
		displayName = email
	}
	needs, err := s.NeedsBootstrap(ctx)
	if err != nil {
		return Session{}, err
	}
	if needs {
		return Session{}, ErrInviteUnavailable
	}
	tokenHash := HashToken(NormalizeCode(code))
	active, err := s.store.InviteTokenActive(ctx, tokenHash, s.now().UnixMilli())
	if err != nil {
		return Session{}, err
	}
	if !active {
		return Session{}, ErrInviteUnavailable
	}
	if _, _, err := s.store.UserByIdentity(ctx, store.ProviderPassword, email); err == nil {
		return Session{}, ErrEmailTaken
	} else if !errors.Is(err, store.ErrNotFound) {
		return Session{}, err
	}
	if err := s.store.ConsumeInviteToken(ctx, tokenHash, s.now().UnixMilli()); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return Session{}, ErrInviteUnavailable
		}
		return Session{}, err
	}
	ownID := ulid.Make().String()
	session, err := s.createAccount(ctx, store.User{
		ID:            ownID,
		Email:         email,
		EmailVerified: false,
		EmailSource:   store.ProviderPassword,
		DisplayName:   displayName,
	}, store.RoleMember, func(userID string, now time.Time) (store.UserIdentity, error) {
		hash, err := HashPassword(password)
		if err != nil {
			return store.UserIdentity{}, err
		}
		return store.UserIdentity{
			ID:         ulid.Make().String(),
			UserID:     userID,
			Provider:   store.ProviderPassword,
			Subject:    email,
			SecretHash: hash,
			Label:      "password",
			CreatedAt:  now.UnixMilli(),
		}, nil
	}, meta)
	if err != nil {
		// The check above is not atomic with this insert, so two joins racing on one address can both pass it and one can lose at the unique index.
		if found, _, lookupErr := s.store.UserByIdentity(ctx, store.ProviderPassword, email); lookupErr == nil {
			if found.ID != ownID {
				return Session{}, ErrEmailTaken
			}
		}
		return Session{}, err
	}
	return session, nil
}

func (s *Service) createAccount(
	ctx context.Context,
	user store.User,
	role string,
	buildIdentity func(userID string, now time.Time) (store.UserIdentity, error),
	meta SessionMeta,
) (Session, error) {
	now := s.now()
	if user.ID == "" {
		user.ID = ulid.Make().String()
	}
	user.CreatedAt = now.UnixMilli()
	user.Role = role
	identity, err := buildIdentity(user.ID, now)
	if err != nil {
		return Session{}, err
	}
	if err := s.store.CreateUserWithIdentity(ctx, user, identity); err != nil {
		return Session{}, err
	}
	return s.openSession(ctx, user, meta)
}

// LoginPassword authenticates an email/password pair.
func (s *Service) LoginPassword(ctx context.Context, email, password string, meta SessionMeta) (Session, error) {
	email = NormalizeEmail(email)
	user, identity, err := s.store.UserByIdentity(ctx, store.ProviderPassword, email)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			burnPasswordTime(password)
			return Session{}, ErrInvalidCredentials
		}
		return Session{}, err
	}
	if identity.SecretHash == "" {
		burnPasswordTime(password)
		return Session{}, ErrInvalidCredentials
	}
	if err := VerifyPassword(identity.SecretHash, password); err != nil {
		if errors.Is(err, ErrInvalidHash) {
			return Session{}, fmt.Errorf("auth: stored hash for identity %s is malformed: %w", identity.ID, err)
		}
		return Session{}, ErrInvalidCredentials
	}
	_ = s.store.TouchIdentity(ctx, identity.ID, s.now().UnixMilli())
	return s.openSession(ctx, user, meta)
}

// ResetPassword replaces the password credential of an existing account and ends every browser session and unspent sign-in link that account...
func (s *Service) ResetPassword(ctx context.Context, email, password string) (store.User, error) {
	if err := validatePassword(password); err != nil {
		return store.User{}, err
	}
	user, identity, err := s.store.UserByIdentity(ctx, store.ProviderPassword, NormalizeEmail(email))
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return store.User{}, ErrAccountNotFound
		}
		return store.User{}, err
	}
	hash, err := HashPassword(password)
	if err != nil {
		return store.User{}, err
	}
	// One transaction: the new hash, the end of the old sessions, and the retirement of unspent sign-in links land together, so the password the...
	if err := s.store.ReplacePasswordAndEndSessions(ctx, identity.ID, user.ID, hash, s.now().UnixMilli()); err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return store.User{}, ErrAccountNotFound
		}
		return store.User{}, err
	}
	return user, nil
}

// LoginLink is a freshly minted one-time sign-in link.
type LoginLink struct {
	Token     string
	ExpiresAt time.Time
}

// IssueLoginLink mints a one-time sign-in link for an account.
func (s *Service) IssueLoginLink(ctx context.Context, userID string) (LoginLink, error) {
	user, err := s.store.GetUser(ctx, userID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return LoginLink{}, ErrAccountNotFound
		}
		return LoginLink{}, err
	}
	if user.DisabledAt != nil {
		return LoginLink{}, ErrAccountDisabled
	}
	token, err := NewToken()
	if err != nil {
		return LoginLink{}, err
	}
	now := s.now()
	expiresAt := now.Add(s.cfg.LoginLinkTTL)
	if err := s.store.IssueLoginToken(ctx, HashToken(token), userID,
		now.UnixMilli(), expiresAt.UnixMilli()); err != nil {
		return LoginLink{}, err
	}
	return LoginLink{Token: token, ExpiresAt: expiresAt}, nil
}

// ConsumeLoginLink spends a one-time sign-in link and opens a session.
func (s *Service) ConsumeLoginLink(ctx context.Context, token string, meta SessionMeta) (Session, error) {
	token = strings.ToLower(strings.TrimSpace(token))
	if token == "" {
		return Session{}, ErrLoginLinkUnavailable
	}
	userID, err := s.store.ConsumeLoginToken(ctx, HashToken(token), s.now().UnixMilli())
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return Session{}, ErrLoginLinkUnavailable
		}
		return Session{}, err
	}
	user, err := s.store.GetUser(ctx, userID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return Session{}, ErrLoginLinkUnavailable
		}
		return Session{}, err
	}
	if user.DisabledAt != nil {
		return Session{}, ErrLoginLinkUnavailable
	}
	return s.openSession(ctx, user, meta)
}

// LoginCode is a freshly minted device-bound login code.
type LoginCode struct {
	Token string
}

// NewLoginCode mints the device-bound code a system-browser sign-in hands back to the native app (G9/T6).
func (s *Service) NewLoginCode(ctx context.Context, userID, deviceKey string) (LoginCode, error) {
	if strings.TrimSpace(deviceKey) == "" {
		return LoginCode{}, fmt.Errorf("auth: a login code needs a device key")
	}
	user, err := s.store.GetUser(ctx, userID)
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return LoginCode{}, ErrAccountNotFound
		}
		return LoginCode{}, err
	}
	if user.DisabledAt != nil {
		return LoginCode{}, ErrAccountDisabled
	}
	token, err := NewToken()
	if err != nil {
		return LoginCode{}, err
	}
	now := s.now()
	if err := s.store.IssueLoginCode(ctx, HashToken(token), deviceKey, userID,
		now.UnixMilli(), now.Add(s.cfg.LoginCodeTTL).UnixMilli()); err != nil {
		return LoginCode{}, err
	}
	return LoginCode{Token: token}, nil
}

// ExchangeLoginCode spends a device-bound code and opens a session.
func (s *Service) ExchangeLoginCode(ctx context.Context, token, deviceKey string, meta SessionMeta) (LoginLink, error) {
	token = strings.TrimSpace(token)
	deviceKey = strings.TrimSpace(deviceKey)
	if token == "" || deviceKey == "" {
		return LoginLink{}, ErrLoginCodeUnavailable
	}
	userID, err := s.store.ConsumeLoginCode(ctx, HashToken(token), deviceKey, s.now().UnixMilli())
	if err != nil {
		if errors.Is(err, store.ErrNotFound) {
			return LoginLink{}, ErrLoginCodeUnavailable
		}
		return LoginLink{}, err
	}
	link, err := s.IssueLoginLink(ctx, userID)
	if err != nil {
		if errors.Is(err, ErrAccountDisabled) || errors.Is(err, ErrAccountNotFound) {
			// The account was disabled between the callback and the exchange.
			// The code is spent either way; answer like any other failure.
			return LoginLink{}, ErrLoginCodeUnavailable
		}
		return LoginLink{}, err
	}
	return link, nil
}

// LoginIdentity resolves a federated login to its account.
func (s *Service) LoginIdentity(ctx context.Context, ident ExternalIdentity, meta SessionMeta) (Session, error) {
	if err := validateExternalIdentity(ident); err != nil {
		return Session{}, err
	}
	user, identity, err := s.store.UserByIdentity(ctx, ident.Provider, ident.Subject)
	if err != nil {
		if !errors.Is(err, store.ErrNotFound) {
			return Session{}, err
		}
		merged, merr := s.mergeByEmail(ctx, ident, meta)
		if merr != nil {
			if errors.Is(merr, ErrIdentityNotLinked) {
				return Session{}, ErrIdentityNotLinked
			}
			return Session{}, merr
		}
		return merged, nil
	}
	_ = s.store.TouchIdentity(ctx, identity.ID, s.now().UnixMilli())
	// The provider may have verified the address since the account was created;
	// record the upgrade, but never rewrite the account's email from here.
	if ident.EmailVerified && !user.EmailVerified && NormalizeEmail(ident.Email) == user.Email {
		if err := s.store.MarkEmailVerified(ctx, user.ID, ident.Provider); err != nil {
			return Session{}, err
		}
		user.EmailVerified = true
		user.EmailSource = ident.Provider
	}
	return s.openSession(ctx, user, meta)
}

func (s *Service) mergeByEmail(ctx context.Context, ident ExternalIdentity, meta SessionMeta) (Session, error) {
	if !ident.EmailVerified || NormalizeEmail(ident.Email) == "" {
		return Session{}, ErrIdentityNotLinked
	}
	email := NormalizeEmail(ident.Email)
	var match *store.User
	if user, _, err := s.store.UserByIdentity(ctx, store.ProviderPassword, email); err == nil {
		match = &user
	} else if !errors.Is(err, store.ErrNotFound) {
		return Session{}, err
	}
	if match == nil {
		users, err := s.store.ListUsers(ctx)
		if err != nil {
			return Session{}, err
		}
		for i := range users {
			if NormalizeEmail(users[i].Email) == email {
				if match != nil {
					// Two accounts carry the address. The refusal is the D3
					// answer: sign in to one of them and link explicitly.
					return Session{}, ErrIdentityNotLinked
				}
				match = &users[i]
			}
		}
	}
	if match == nil || match.DisabledAt != nil {
		return Session{}, ErrIdentityNotLinked
	}
	if err := s.LinkIdentity(ctx, match.ID, ident); err != nil {
		return Session{}, err
	}
	if s.cfg.OnMergedByEmail != nil {
		s.cfg.OnMergedByEmail(match.ID, ident.Provider, ident.Label)
	}
	return s.openSession(ctx, *match, meta)
}

// LinkIdentity attaches a federated login to the signed-in account.
func (s *Service) LinkIdentity(ctx context.Context, userID string, ident ExternalIdentity) error {
	if err := validateExternalIdentity(ident); err != nil {
		return err
	}
	if existing, _, err := s.store.UserByIdentity(ctx, ident.Provider, ident.Subject); err == nil {
		if existing.ID != userID {
			return ErrIdentityTaken
		}
		return nil
	} else if !errors.Is(err, store.ErrNotFound) {
		return err
	}
	now := s.now()
	return s.store.AddIdentity(ctx, identityFromExternal(userID, ident, now))
}

// ErrLastCredential is returned when an unbind would leave the account with no way to sign in at all.
var ErrLastCredential = errors.New("auth: cannot remove the account's only way to sign in")

// UnlinkIdentity removes one login credential from the signed-in account (G19: 合并后可解绑).
func (s *Service) UnlinkIdentity(ctx context.Context, userID, identityID string) error {
	err := s.store.DeleteUserIdentity(ctx, userID, identityID)
	// The store's delete carries the last-credential guard inside its own transaction, so a refused delete of an id that does exist is the last-credential case; an unknown id is still ErrNotFound.
	if errors.Is(err, store.ErrNotFound) {
		identities, lerr := s.store.ListIdentities(ctx, userID)
		if lerr != nil {
			return err
		}
		for _, identity := range identities {
			if identity.ID == identityID {
				return ErrLastCredential
			}
		}
	}
	return err
}

// AuthenticateSession resolves a session cookie to its account and the login row it came through.
func (s *Service) AuthenticateSession(ctx context.Context, token string) (store.AuthSession, store.User, error) {
	if token == "" {
		return store.AuthSession{}, store.User{}, store.ErrNotFound
	}
	return s.store.AuthenticateSession(ctx, HashToken(token), s.now().UnixMilli(), s.cfg.SessionTTL.Milliseconds())
}

// Authenticate resolves a session cookie value to its account.
func (s *Service) Authenticate(ctx context.Context, token string) (store.User, error) {
	_, user, err := s.AuthenticateSession(ctx, token)
	return user, err
}

// Logout revokes the session behind token.
func (s *Service) Logout(ctx context.Context, token string) error {
	if token == "" {
		return nil
	}
	return s.store.DeleteAuthSession(ctx, HashToken(token))
}

// RevokeOtherSessions drops every session for the account except keepToken.
func (s *Service) RevokeOtherSessions(ctx context.Context, userID, keepToken string) (int64, error) {
	return s.store.DeleteUserAuthSessions(ctx, userID, HashToken(keepToken))
}

const maxSessionsPerUser = store.MaxAuthSessionsPerUser

// PruneSessions removes expired sessions.
func (s *Service) PruneSessions(ctx context.Context) (int64, error) {
	return s.store.PruneAuthSessions(ctx, s.now().UnixMilli())
}

func (s *Service) openSession(ctx context.Context, user store.User, meta SessionMeta) (Session, error) {
	token, err := NewToken()
	if err != nil {
		return Session{}, err
	}
	now := s.now()
	expires := now.Add(s.cfg.SessionTTL)
	session := store.AuthSession{
		ID:        ulid.Make().String(),
		TokenHash: HashToken(token),
		UserID:    user.ID,
		CreatedAt: now.UnixMilli(),
		ExpiresAt: expires.UnixMilli(),
		UserAgent: truncate(meta.UserAgent, 300),
		IP:        truncate(meta.IP, 64),
	}
	if err := s.store.EnforceAuthSessionCap(ctx, user.ID, maxSessionsPerUser-1); err != nil {
		return Session{}, err
	}
	if err := s.store.CreateAuthSession(ctx, session); err != nil {
		return Session{}, err
	}
	return Session{Token: token, ExpiresAt: expires, User: user}, nil
}

func identityFromExternal(userID string, ident ExternalIdentity, now time.Time) store.UserIdentity {
	return store.UserIdentity{
		ID:        ulid.Make().String(),
		UserID:    userID,
		Provider:  ident.Provider,
		Subject:   ident.Subject,
		Label:     ident.Label,
		CreatedAt: now.UnixMilli(),
	}
}

func validateExternalIdentity(ident ExternalIdentity) error {
	if strings.TrimSpace(ident.Provider) == "" {
		return fmt.Errorf("auth: identity provider is required")
	}
	if strings.TrimSpace(ident.Subject) == "" {
		// An empty subject would collapse every user of that provider into one
		// identity, so it is a hard error rather than a skipped field.
		return fmt.Errorf("auth: identity subject is required")
	}
	return nil
}

func validatePassword(password string) error {
	if len(password) < minPasswordLen {
		return ErrWeakPassword
	}
	return nil
}

// NormalizeEmail lowercases and trims an address for use as a password-login subject.
func NormalizeEmail(email string) string {
	return strings.ToLower(strings.TrimSpace(email))
}

// NormalizeCode strips formatting so a code copied from logs with or without its separator both work.
func NormalizeCode(code string) string {
	replacer := strings.NewReplacer("-", "", " ", "", "\t", "")
	return strings.ToUpper(replacer.Replace(strings.TrimSpace(code)))
}

// NewToken returns a 32-byte random session token as hex.
func NewToken() (string, error) {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return "", fmt.Errorf("auth: generate token: %w", err)
	}
	return hex.EncodeToString(raw), nil
}

// HashToken returns the fixed-size digest persisted for session tokens and bootstrap codes.
func HashToken(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])
}

func newBootstrapCode() (string, error) { return newCode(bootstrapGroups, bootstrapGroupLen) }

func newInviteCode() (string, error) { return newCode(inviteGroups, inviteGroupLen) }

// NewPassword returns a generated password for the operator's reset command.
func NewPassword() (string, error) { return newCode(4, 5) }

func newCode(groups, groupLen int) (string, error) {
	total := groups * groupLen
	raw := make([]byte, total)
	if _, err := rand.Read(raw); err != nil {
		return "", fmt.Errorf("auth: generate code: %w", err)
	}
	var b strings.Builder
	for i := 0; i < total; i++ {
		if i > 0 && i%groupLen == 0 {
			b.WriteByte('-')
		}
		// The modulo bias over a 31-character alphabet is negligible and does
		// not meaningfully shrink the search space.
		b.WriteByte(bootstrapAlphabet[int(raw[i])%len(bootstrapAlphabet)])
	}
	return b.String(), nil
}

func truncate(s string, n int) string {
	if len(s) <= n {
		return s
	}
	return s[:n]
}
