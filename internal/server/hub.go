package server

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/vuuihc/openkin/internal/api"
	authsvc "github.com/vuuihc/openkin/internal/auth"
	"github.com/vuuihc/openkin/internal/remote"
	"github.com/vuuihc/openkin/internal/store"
)

const (
	envOIDCIssuer          = "KIN_OIDC_ISSUER"
	envOIDCClientID        = "KIN_OIDC_CLIENT_ID"
	envOIDCClientSecret    = "KIN_OIDC_CLIENT_SECRET"
	envOIDCDisplayName     = "KIN_OIDC_DISPLAY_NAME"
	envOIDCRedirectURL     = "KIN_OIDC_REDIRECT_URL"
	envOIDCBackchannelAddr = "KIN_OIDC_BACKCHANNEL_ADDR"
)

func buildOIDCProvider(ctx context.Context, hub *remote.Hub) (*authsvc.OIDCProvider, error) {
	issuer := strings.TrimSpace(os.Getenv(envOIDCIssuer))
	if issuer == "" {
		return nil, nil
	}
	clientID := strings.TrimSpace(os.Getenv(envOIDCClientID))
	if clientID == "" {
		return nil, fmt.Errorf("%s is set but %s is empty", envOIDCIssuer, envOIDCClientID)
	}
	redirectURL := strings.TrimSpace(os.Getenv(envOIDCRedirectURL))
	if redirectURL == "" {
		redirectURL = hub.URL() + "/api/auth/oidc/callback"
	}
	provider, err := authsvc.NewOIDCProvider(ctx, authsvc.OIDCConfig{
		Issuer:          issuer,
		ClientID:        clientID,
		ClientSecret:    os.Getenv(envOIDCClientSecret),
		RedirectURL:     redirectURL,
		DisplayName:     strings.TrimSpace(os.Getenv(envOIDCDisplayName)),
		BackchannelAddr: strings.TrimSpace(os.Getenv(envOIDCBackchannelAddr)),
	})
	if err != nil {
		return nil, fmt.Errorf("configure %s=%s: %w", envOIDCIssuer, issuer, err)
	}
	fmt.Printf("oidc: %s via %s\n", provider.Config().ProviderLabel(), issuer)
	return provider, nil
}

// buildFederationProxy returns the reverse proxy that publishes a same-origin
// identity provider, or nil when the provider lives on its own origin.
func buildFederationProxy(hub *remote.Hub, srvAPI *api.Server) (*federationProxy, error) {
	proxy, err := newFederationProxy(hub, os.Getenv(envOIDCIssuer), os.Getenv(envOIDCBackchannelAddr))
	if err != nil {
		return nil, err
	}
	if proxy == nil {
		return nil, nil
	}
	srvAPI.FederationProxy = proxy
	srvAPI.FederationProxyPath = proxy.Prefix()
	fmt.Printf("oidc: publishing the provider at %s%s\n", hub.URL(), proxy.Prefix())
	return proxy, nil
}

func printBootstrapState(ctx context.Context, accounts *authsvc.Service, domain string) {
	needs, err := accounts.NeedsBootstrap(ctx)
	if err != nil {
		fmt.Fprintf(os.Stderr, "kin: warning: read account state: %v\n", err)
		return
	}
	if !needs {
		return
	}
	active, err := accounts.BootstrapCodeActive(ctx)
	if err != nil {
		fmt.Fprintf(os.Stderr, "kin: warning: read claim-code state: %v\n", err)
		return
	}
	if active {
		// Reissuing on every restart would invalidate a code the operator has
		// already read off the previous run's log.
		fmt.Println()
		fmt.Println("  This hub has no owner yet, and a claim code is already active.")
		fmt.Println("  Print a fresh one with:  kin hub claim-code")
		fmt.Println()
		return
	}
	code, err := accounts.IssueBootstrapCode(ctx)
	if err != nil {
		fmt.Fprintf(os.Stderr, "kin: warning: issue claim code: %v\n", err)
		return
	}
	printBootstrapCode(code, domain, false)
}

func printBootstrapCode(code, domain string, printURL bool) {
	link := claimLink(domain, code)
	if printURL {
		fmt.Println(link)
		return
	}
	fmt.Println()
	fmt.Println("  ┌─────────────────────────────────────────────────────────┐")
	fmt.Println("  │  This hub has no owner yet.                             │")
	fmt.Println("  │  Open the console and enter this claim code:            │")
	fmt.Printf("  │                                                         │\n")
	fmt.Printf("  │      %-51s│\n", code)
	fmt.Printf("  │                                                         │\n")
	fmt.Println("  │  It expires in 24 hours and can be used once.           │")
	fmt.Println("  └─────────────────────────────────────────────────────────┘")
	if link != "" {
		fmt.Printf("\n  Or open this link:  %s\n", link)
	}
	fmt.Println()
}

// RunHubClaimCode implements `kin hub claim-code`, which exists so an operator can retrieve a fresh code from a running container without...
func RunHubClaimCode(domain string, printURL bool) error {
	domain = hubDomain(domain)
	if printURL && domain == "" {
		return fmt.Errorf("pass --domain HOST (the Hub's public hostname) to print a claim link")
	}
	stateDir, err := remote.StateDir()
	if err != nil {
		return err
	}
	st, err := store.Open(filepath.Join(stateDir, "kin.db"))
	if err != nil {
		return err
	}
	defer st.Close()

	ctx := context.Background()
	accounts := authsvc.New(st, authsvc.Config{})
	needs, err := accounts.NeedsBootstrap(ctx)
	if err != nil {
		return err
	}
	if !needs {
		return fmt.Errorf("this hub already has an owner; claim codes are only for an unclaimed hub")
	}
	code, err := accounts.IssueBootstrapCode(ctx)
	if err != nil {
		return err
	}
	printBootstrapCode(code, domain, printURL)
	return nil
}

// RunHubInit implements `kin hub init`, the one command an installer or agent needs to get a person into a Hub.
func RunHubInit(email, displayName, domain string, printURL bool) error {
	domain = hubDomain(domain)
	if printURL && domain == "" {
		return fmt.Errorf("pass --domain HOST (the Hub's public hostname) to print a link")
	}
	stateDir, err := remote.StateDir()
	if err != nil {
		return err
	}
	st, err := store.Open(filepath.Join(stateDir, "kin.db"))
	if err != nil {
		return err
	}
	defer st.Close()

	ctx := context.Background()
	accounts := authsvc.New(st, authsvc.Config{})
	needs, err := accounts.NeedsBootstrap(ctx)
	if err != nil {
		return err
	}
	email = authsvc.NormalizeEmail(email)
	if needs && email == "" {
		code, err := accounts.IssueBootstrapCode(ctx)
		if err != nil {
			return err
		}
		printBootstrapCode(code, domain, printURL)
		return nil
	}
	if needs {
		password, err := authsvc.NewPassword()
		if err != nil {
			return err
		}
		code, err := accounts.IssueBootstrapCode(ctx)
		if err != nil {
			return err
		}
		if _, err := accounts.ClaimWithPassword(ctx, code, email, password, displayName,
			authsvc.SessionMeta{UserAgent: "kin hub init", IP: "local"}); err != nil {
			return fmt.Errorf("create the owner account: %w", err)
		}
	}
	if email == "" {
		if printURL {
			fmt.Println(hubOrigin(domain) + "/")
			return nil
		}
		if domain == "" {
			fmt.Println()
			fmt.Println("  This hub already has an owner. Pass --email ADDRESS to mint a sign-in")
			fmt.Println("  link for that account.")
			fmt.Println()
			return nil
		}
		fmt.Printf("\n  This hub already has an owner. Sign in at %s\n", hubOrigin(domain)+"/")
		fmt.Println("  To sign in without a password, pass --email and the link is minted")
		fmt.Println("  for that account.")
		fmt.Println()
		return nil
	}
	user, err := resolveAccountByEmail(ctx, st, email)
	if err != nil {
		return err
	}
	link, err := accounts.IssueLoginLink(ctx, user.ID)
	if err != nil {
		return err
	}
	printLoginLink(user.Email, link, loginLinkURL(domain, link.Token), printURL)
	return nil
}

// RunHubLoginLink implements `kin hub login-link`, the recovery path for an account that already exists: a one-time URL that signs in without...
func RunHubLoginLink(email, domain string, printURL bool) error {
	email = authsvc.NormalizeEmail(email)
	if email == "" {
		return fmt.Errorf("usage: kin hub login-link --email EMAIL [--domain HOST]")
	}
	domain = hubDomain(domain)
	if printURL && domain == "" {
		return fmt.Errorf("pass --domain HOST (the Hub's public hostname) to print a sign-in link")
	}
	stateDir, err := remote.StateDir()
	if err != nil {
		return err
	}
	st, err := store.Open(filepath.Join(stateDir, "kin.db"))
	if err != nil {
		return err
	}
	defer st.Close()

	ctx := context.Background()
	user, err := resolveAccountByEmail(ctx, st, email)
	if err != nil {
		if errors.Is(err, authsvc.ErrAccountNotFound) && !printURL {
			_ = RunHubAccounts()
		}
		return err
	}
	accounts := authsvc.New(st, authsvc.Config{})
	link, err := accounts.IssueLoginLink(ctx, user.ID)
	if err != nil {
		return err
	}
	printLoginLink(user.Email, link, loginLinkURL(domain, link.Token), printURL)
	return nil
}

func resolveAccountByEmail(ctx context.Context, st *store.Store, email string) (store.User, error) {
	email = authsvc.NormalizeEmail(email)
	if user, _, err := st.UserByIdentity(ctx, store.ProviderPassword, email); err == nil {
		return user, nil
	} else if !errors.Is(err, store.ErrNotFound) {
		return store.User{}, err
	}
	users, err := st.ListUsers(ctx)
	if err != nil {
		return store.User{}, err
	}
	var matches []store.User
	for _, user := range users {
		if authsvc.NormalizeEmail(user.Email) == email {
			matches = append(matches, user)
		}
	}
	switch len(matches) {
	case 0:
		return store.User{}, fmt.Errorf("no account here uses %s: %w",
			printable(email, accountEmailMax), authsvc.ErrAccountNotFound)
	case 1:
		return matches[0], nil
	default:
		return store.User{}, fmt.Errorf("%d accounts use %s; sign in to the one you mean with its password",
			len(matches), printable(email, accountEmailMax))
	}
}

func printLoginLink(email string, link authsvc.LoginLink, url string, printURL bool) {
	if printURL {
		fmt.Println(url)
		return
	}
	fmt.Printf("\n  One-time sign-in link for %s\n\n", printable(email, accountEmailMax))
	if url != "" {
		fmt.Printf("      %s\n\n", url)
	} else {
		fmt.Printf("      token: %s\n\n", link.Token)
		fmt.Println("  Pass --domain HOST to print a link instead of a token.")
		fmt.Println()
	}
	fmt.Printf("  It works once and expires %s.\n",
		link.ExpiresAt.Local().Format("2006-01-02 15:04 MST"))
	fmt.Println("  Open it in the browser you use for this Hub; no password is needed.")
	fmt.Println()
}

func loginLinkURL(domain, token string) string {
	if strings.TrimSpace(domain) == "" || strings.TrimSpace(token) == "" {
		return ""
	}
	return hubOrigin(domain) + "/#login=" + token
}

func claimLink(domain, code string) string {
	if strings.TrimSpace(domain) == "" {
		return ""
	}
	return hubOrigin(domain) + "/#claim=" + code
}

func hubDomain(flagValue string) string {
	if domain := strings.TrimSpace(flagValue); domain != "" {
		return domain
	}
	return strings.TrimSpace(os.Getenv("KIN_DOMAIN"))
}

// RunHubAccounts implements `kin hub accounts`, which answers the one question a locked-out operator actually has: which address do I sign in...
func RunHubAccounts() error {
	stateDir, err := remote.StateDir()
	if err != nil {
		return err
	}
	st, err := store.Open(filepath.Join(stateDir, "kin.db"))
	if err != nil {
		return err
	}
	defer st.Close()

	ctx := context.Background()
	users, err := st.ListUsers(ctx)
	if err != nil {
		return err
	}
	if len(users) == 0 {
		fmt.Println("This hub has no accounts yet; claim it with `kin hub claim-code`.")
		return nil
	}
	fmt.Println()
	fmt.Println("  Accounts on this hub, by sign-in address:")
	for _, user := range users {
		line := fmt.Sprintf("  %-6s  %s", user.Role, printable(user.Email, accountEmailMax))
		if methods := signInMethods(ctx, st, user.ID); len(methods) > 0 {
			line += "  sign-in: " + printable(strings.Join(methods, ", "), accountNameMax)
		}
		if user.DisplayName != "" && user.DisplayName != user.Email {
			line += fmt.Sprintf("  (%s)", printable(user.DisplayName, accountNameMax))
		}
		if user.DisabledAt != nil {
			line += "  [disabled]"
		}
		fmt.Println(line)
	}
	fmt.Println()
	return nil
}

func signInMethods(ctx context.Context, st *store.Store, userID string) []string {
	identities, err := st.ListIdentities(ctx, userID)
	if err != nil {
		return nil
	}
	seen := make(map[string]bool, len(identities))
	methods := make([]string, 0, len(identities))
	for _, identity := range identities {
		label := strings.TrimSpace(identity.Label)
		if label == "" {
			label = strings.TrimSpace(strings.TrimPrefix(identity.Provider, authsvc.ProviderOIDCPrefix))
		}
		if label == "" || seen[label] {
			continue
		}
		seen[label] = true
		methods = append(methods, label)
	}
	return methods
}

func explainNoPassword(ctx context.Context, st *store.Store, email string) error {
	want := authsvc.NormalizeEmail(email)
	users, err := st.ListUsers(ctx)
	if err != nil {
		return nil
	}
	for _, user := range users {
		if authsvc.NormalizeEmail(user.Email) != want {
			continue
		}
		methods := signInMethods(ctx, st, user.ID)
		how := "a federated login"
		if len(methods) > 0 {
			how = strings.Join(methods, ", ")
		}
		return fmt.Errorf("account %s signs in with %s; there is no password to reset",
			printable(user.Email, accountEmailMax), printable(how, accountNameMax))
	}
	return nil
}

const (
	accountEmailMax = 254
	accountNameMax  = 60
)

func printable(s string, max int) string {
	var b strings.Builder
	for _, r := range s {
		switch {
		case r == '\t':
			b.WriteRune(' ')
		case r < 0x20, r == 0x7f, r >= 0x80 && r <= 0x9f, invisible(r):
			// A character the terminal obeys and a person cannot read.
		default:
			b.WriteRune(r)
		}
	}
	out := []rune(b.String())
	if len(out) > max {
		return string(out[:max-1]) + "…"
	}
	return string(out)
}

func invisible(r rune) bool {
	return r == 0x061c || // ARABIC LETTER MARK
		r == 0x200b || // ZERO WIDTH SPACE
		r == 0x200e || r == 0x200f || // LEFT-TO-RIGHT MARK, RIGHT-TO-LEFT MARK
		r >= 0x202a && r <= 0x202e || // LRE, RLE, PDF, LRO, RLO
		r >= 0x2066 && r <= 0x2069 || // LRI, RLI, FSI, PDI
		r == 0xfeff // ZERO WIDTH NO-BREAK SPACE
}

// RunHubResetPassword implements `kin hub reset-password`, the recovery path ADR 0022 promised: a command run where the database already...
func RunHubResetPassword(email string) error {
	if strings.TrimSpace(email) == "" {
		return fmt.Errorf("usage: kin hub reset-password --email EMAIL")
	}
	stateDir, err := remote.StateDir()
	if err != nil {
		return err
	}
	st, err := store.Open(filepath.Join(stateDir, "kin.db"))
	if err != nil {
		return err
	}
	defer st.Close()

	password, err := authsvc.NewPassword()
	if err != nil {
		return err
	}
	accounts := authsvc.New(st, authsvc.Config{})
	ctx := context.Background()
	user, err := accounts.ResetPassword(ctx, email, password)
	if err != nil {
		if errors.Is(err, authsvc.ErrAccountNotFound) {
			if hint := explainNoPassword(ctx, st, email); hint != nil {
				return hint
			}
			// A typo is the likely cause, and the answer is right here.
			_ = RunHubAccounts()
		}
		return err
	}
	printNewPassword(user.Email, password)
	return nil
}

func printNewPassword(email, password string) {
	fmt.Println()
	fmt.Printf("  New password for %s\n", printable(email, accountEmailMax))
	fmt.Println()
	fmt.Println("  ┌─────────────────────────────────────────────────────────┐")
	fmt.Printf("  │      %-51s│\n", password)
	fmt.Println("  │                                                         │")
	fmt.Println("  │  Shown once. Every browser session was signed out.      │")
	fmt.Println("  └─────────────────────────────────────────────────────────┘")
	fmt.Println()
}

// RunHubInvite implements `kin hub invite`, which mints a one-time invitation for one other person to create their own account on this Hub.
func RunHubInvite(domain string) error {
	stateDir, err := remote.StateDir()
	if err != nil {
		return err
	}
	st, err := store.Open(filepath.Join(stateDir, "kin.db"))
	if err != nil {
		return err
	}
	defer st.Close()

	ctx := context.Background()
	accounts := authsvc.New(st, authsvc.Config{})
	needs, err := accounts.NeedsBootstrap(ctx)
	if err != nil {
		return err
	}
	if needs {
		return fmt.Errorf("this hub has no owner yet; claim it with `kin hub claim-code` before inviting anyone")
	}
	invite, err := accounts.IssueInvite(ctx)
	if err != nil {
		return fmt.Errorf("issue invitation: %w", err)
	}
	printInvite(invite, domain)
	return nil
}

func printInvite(invite authsvc.Invitation, domain string) {
	fmt.Println()
	fmt.Printf("  Invitation code:  %s\n\n", invite.Code)
	if link := inviteLink(domain, invite.Code); link != "" {
		fmt.Printf("  Send this link:   %s\n\n", link)
	}
	fmt.Printf("  It expires %s and can be used once, by one person.\n",
		invite.ExpiresAt.Local().Format("2006-01-02 15:04 MST"))
	fmt.Println("  They choose their own email and password; the account it creates can")
	fmt.Println("  drive this Hub's machines but cannot administer them.")
	fmt.Println()
}

func inviteLink(domain, code string) string {
	if strings.TrimSpace(domain) == "" {
		return ""
	}
	return hubOrigin(domain) + "/?invite=" + code
}
