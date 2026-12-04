package workspace

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
)

// Repo is one repository: what it is called, and where git should be sent to fetch it.
type Repo struct {
	// Canonical is the identity two machines agree on — `host/owner/repo`, with no transport and no credentials (see CanonicalRemote).
	Canonical string
	// CloneURL is what git is given.
	CloneURL string
}

// Branches is every branch one remote offers.
type Branches struct {
	Repo          string
	CloneURL      string
	DefaultBranch string
	Branches      []string
}

// Checkout is where a repository is on this machine.
type Checkout struct {
	// Path is inside the checkout root, and therefore inside this machine's roots: it is meant to be handed straight back as a task's working...
	Path string
	// Branch is what is checked out there now.
	Branch string
	// Cloned reports whether this call is what created it.
	Cloned bool
}

// Checkouts is one machine's checkout root, and the git that works in it.
type Checkouts struct {
	root string
	git  gitRunner

	mu    sync.Mutex
	locks map[string]*sync.Mutex
}

// NewCheckouts returns the checkout root at root, which must be an absolute path this machine's operator named.
func NewCheckouts(root string) *Checkouts {
	return &Checkouts{root: filepath.Clean(root), git: execGit{Path: resolveGit()}}
}

// Root is where this machine keeps what it fetches.
func (c *Checkouts) Root() string { return c.root }

// RemoteBranches lists the branches one remote offers, without cloning it.
func (c *Checkouts) RemoteBranches(ctx context.Context, repo string) (Branches, error) {
	resolved, _, err := c.resolve(repo)
	if err != nil {
		return Branches{}, err
	}
	out, err := c.git.Run(ctx, c.root, nil, PathListStdoutLimit, "ls-remote", "--symref", "--", resolved.CloneURL)
	if err != nil {
		return Branches{}, fmt.Errorf("ask %s for its branches: %w", resolved.Canonical, err)
	}
	branches, defaultBranch := parseLsRemote(string(out))
	branches, defaultBranch = acceptableBranches(branches, defaultBranch)
	if len(branches) == 0 {
		return Branches{}, fmt.Errorf("%s has no branches this machine can see", resolved.Canonical)
	}
	return Branches{Repo: resolved.Canonical, CloneURL: resolved.CloneURL, DefaultBranch: defaultBranch, Branches: branches}, nil
}

// EnsureCheckout makes one repository available under this machine's checkout root, and says where it is.
func (c *Checkouts) EnsureCheckout(ctx context.Context, repo, branch string) (Checkout, error) {
	branch = strings.TrimSpace(branch)
	if branch != "" {
		if err := validateBranchName(branch); err != nil {
			return Checkout{}, fmt.Errorf("branch %q: %w", branch, err)
		}
	}
	resolved, dest, err := c.resolve(repo)
	if err != nil {
		return Checkout{}, err
	}

	unlock := c.lock(dest)
	defer unlock()

	if _, err := c.realInsideRoot(dest); err != nil {
		return Checkout{}, err
	}

	info, statErr := os.Stat(dest)
	switch {
	case statErr == nil && !info.IsDir():
		return Checkout{}, fmt.Errorf("%s is in the way of %s", dest, resolved.Canonical)
	case statErr == nil:
		return c.reuse(ctx, dest, resolved, branch)
	case errors.Is(statErr, os.ErrNotExist):
		return c.clone(ctx, dest, resolved, branch)
	default:
		return Checkout{}, fmt.Errorf("look at %s: %w", dest, statErr)
	}
}

// reuse brings an existing checkout to the requested branch.
func (c *Checkouts) reuse(ctx context.Context, dest string, resolved Repo, branch string) (Checkout, error) {
	if _, err := c.git.Run(ctx, dest, nil, ControlStdoutLimit, "rev-parse", "--git-dir"); err != nil {
		return Checkout{}, fmt.Errorf("%s already exists and is not a git checkout, so it is not %s",
			dest, resolved.Canonical)
	}
	out, err := c.git.Run(ctx, dest, nil, ControlStdoutLimit, "remote", "get-url", "origin")
	if err != nil {
		return Checkout{}, fmt.Errorf("%s already exists and has no origin, so it is not %s",
			dest, resolved.Canonical)
	}
	origin, err := CanonicalRemote(string(out))
	if err != nil || origin != resolved.Canonical {
		return Checkout{}, fmt.Errorf("%s already exists and belongs to %s, not %s",
			dest, strings.TrimSpace(string(out)), resolved.Canonical)
	}
	if _, err := c.git.Run(ctx, dest, nil, ControlStdoutLimit, "fetch", "--prune", "--", "origin"); err != nil {
		return Checkout{}, fmt.Errorf("fetch %s: %w", resolved.Canonical, err)
	}

	current, err := c.currentBranch(ctx, dest)
	if err != nil {
		return Checkout{}, err
	}
	if branch == "" || branch == current {
		return Checkout{Path: dest, Branch: current}, nil
	}
	if dirty, err := c.isDirty(ctx, dest); err != nil {
		return Checkout{}, err
	} else if dirty {
		return Checkout{}, fmt.Errorf("%s has uncommitted work, so this machine will not switch it from %s to %s",
			dest, current, branch)
	}
	if _, err := c.git.Run(ctx, dest, nil, ControlStdoutLimit, "checkout", branch); err != nil {
		return Checkout{}, fmt.Errorf("switch %s to %s: %w", dest, branch, err)
	}
	switched, err := c.currentBranch(ctx, dest)
	if err != nil {
		return Checkout{}, err
	}
	return Checkout{Path: dest, Branch: switched}, nil
}

func (c *Checkouts) clone(ctx context.Context, dest string, resolved Repo, branch string) (Checkout, error) {
	real, err := c.realInsideRoot(dest)
	if err != nil {
		return Checkout{}, err
	}
	parent := filepath.Dir(real)
	if err := os.MkdirAll(parent, 0o755); err != nil {
		return Checkout{}, fmt.Errorf("make room for %s: %w", resolved.Canonical, err)
	}
	staging, err := os.MkdirTemp(parent, ".clone-")
	if err != nil {
		return Checkout{}, fmt.Errorf("make room for %s: %w", resolved.Canonical, err)
	}
	// Everything below is a failure or a move; until the move happens, the only
	// thing this call may remove is the directory it just made.
	moved := false
	defer func() {
		if !moved {
			_ = os.RemoveAll(staging)
		}
	}()
	// Once it lands it is a checkout like any other, not the 0700 scratch
	// directory os.MkdirTemp makes.
	if err := os.Chmod(staging, 0o755); err != nil {
		return Checkout{}, fmt.Errorf("make room for %s: %w", resolved.Canonical, err)
	}
	args := []string{"clone"}
	if branch != "" {
		args = append(args, "--branch", branch)
	}
	args = append(args, "--", resolved.CloneURL, staging)
	if _, err := c.git.Run(ctx, "", nil, ControlStdoutLimit, args...); err != nil {
		return Checkout{}, fmt.Errorf("clone %s: %w", resolved.Canonical, err)
	}
	if _, err := os.Lstat(dest); err == nil {
		return Checkout{}, fmt.Errorf("%s is in the way of %s, and not this clone's to replace", dest, resolved.Canonical)
	} else if !errors.Is(err, os.ErrNotExist) {
		return Checkout{}, fmt.Errorf("look at %s: %w", dest, err)
	}
	if err := os.Rename(staging, real); err != nil {
		return Checkout{}, fmt.Errorf("put %s at %s: %w", resolved.Canonical, dest, err)
	}
	moved = true
	checkedOut, err := c.currentBranch(ctx, dest)
	if err != nil {
		return Checkout{}, err
	}
	return Checkout{Path: dest, Branch: checkedOut, Cloned: true}, nil
}

// currentBranch is the branch checked out at a path, or empty on a detached
// HEAD — which a clone of a specific commit is, and which is a truthful answer.
func (c *Checkouts) currentBranch(ctx context.Context, dest string) (string, error) {
	out, err := c.git.Run(ctx, dest, nil, ControlStdoutLimit, "rev-parse", "--abbrev-ref", "HEAD")
	if err != nil {
		return "", fmt.Errorf("read the branch at %s: %w", dest, err)
	}
	branch := strings.TrimSpace(string(out))
	if branch == "HEAD" {
		return "", nil
	}
	return branch, nil
}

// isDirty reports whether a checkout holds work that switching would disturb.
func (c *Checkouts) isDirty(ctx context.Context, dest string) (bool, error) {
	out, err := c.git.Run(ctx, dest, nil, PathListStdoutLimit, "status", "--porcelain")
	if err != nil {
		return false, fmt.Errorf("read the state of %s: %w", dest, err)
	}
	return len(strings.TrimSpace(string(out))) > 0, nil
}

func (c *Checkouts) resolve(raw string) (Repo, string, error) {
	resolved, err := ResolveRepo(raw)
	if err != nil {
		return Repo{}, "", err
	}
	if err := c.ready(); err != nil {
		return Repo{}, "", err
	}
	dest, err := c.pathFor(resolved.Canonical)
	if err != nil {
		return Repo{}, "", err
	}
	return resolved, dest, nil
}

func (c *Checkouts) pathFor(canonical string) (string, error) {
	parts := strings.Split(canonical, "/")
	for _, part := range parts {
		if part == "" || part == "." || part == ".." {
			return "", fmt.Errorf("%q is not a repository name this machine will keep", canonical)
		}
	}
	dest := filepath.Join(c.root, filepath.Join(parts...))
	if dest != c.root && !strings.HasPrefix(dest, c.root+string(filepath.Separator)) {
		return "", fmt.Errorf("%q would be kept outside the checkout root", canonical)
	}
	return dest, nil
}

func (c *Checkouts) realInsideRoot(dest string) (string, error) {
	root, err := resolveThroughLinks(c.root)
	if err != nil {
		return "", fmt.Errorf("this machine cannot use its checkout directory: %w", err)
	}
	real, err := resolveThroughLinks(dest)
	if err != nil {
		return "", fmt.Errorf("look at %s: %w", dest, err)
	}
	if real != root && !strings.HasPrefix(real, root+string(filepath.Separator)) {
		return "", fmt.Errorf("%s resolves to %s, which is outside the checkout root %s", dest, real, c.root)
	}
	return real, nil
}

func resolveThroughLinks(path string) (string, error) {
	abs, err := filepath.Abs(path)
	if err != nil {
		return "", err
	}
	missing := ""
	for {
		real, err := filepath.EvalSymlinks(abs)
		if err == nil {
			return filepath.Join(real, missing), nil
		}
		if !errors.Is(err, os.ErrNotExist) {
			return "", err
		}
		parent := filepath.Dir(abs)
		if parent == abs {
			return "", err
		}
		missing = filepath.Join(filepath.Base(abs), missing)
		abs = parent
	}
}

// ready makes sure this machine has somewhere to put a checkout, and says so in
// its own words when it does not.
func (c *Checkouts) ready() error {
	if strings.TrimSpace(c.root) == "" || c.root == "." {
		return errors.New("this machine has no checkout directory")
	}
	if err := os.MkdirAll(c.root, 0o755); err != nil {
		return fmt.Errorf("this machine cannot use its checkout directory: %w", err)
	}
	return nil
}

// lock serialises work on one destination.
func (c *Checkouts) lock(dest string) func() {
	c.mu.Lock()
	if c.locks == nil {
		c.locks = make(map[string]*sync.Mutex)
	}
	held, ok := c.locks[dest]
	if !ok {
		held = &sync.Mutex{}
		c.locks[dest] = held
	}
	c.mu.Unlock()

	held.Lock()
	return held.Unlock
}

// ResolveRepo reads what a person typed into the two strings the rest of this file needs: the identity a checkout is kept under, and the URL...
func ResolveRepo(raw string) (Repo, error) {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return Repo{}, errors.New("no repository was named")
	}
	if isGitHubShorthand(raw) {
		cloneURL := "https://github.com/" + strings.TrimSuffix(raw, ".git") + ".git"
		canonical, err := CanonicalRemote(cloneURL)
		if err != nil {
			return Repo{}, err
		}
		return Repo{Canonical: canonical, CloneURL: cloneURL}, nil
	}
	if err := allowedRemote(raw); err != nil {
		return Repo{}, err
	}
	canonical, err := CanonicalRemote(raw)
	if err != nil {
		return Repo{}, fmt.Errorf("%w — name it as owner/repo, or give the full remote URL", err)
	}
	return Repo{Canonical: canonical, CloneURL: credentialFreeCloneURL(raw)}, nil
}

func allowedRemote(raw string) error {
	if scheme, rest, found := strings.Cut(raw, "://"); found {
		switch strings.ToLower(scheme) {
		case "https", "http", "ssh", "git":
		default:
			return fmt.Errorf("a repository at %q would be fetched over %q, which this machine does not do — name it as owner/repo, or give an https, ssh or git remote",
				raw, scheme)
		}
		if strings.TrimSpace(rest) == "" {
			return fmt.Errorf("%q names a transport and no repository", raw)
		}
		return nil
	}
	if readsAsPath(raw) {
		return fmt.Errorf("%q is a path on this machine, not a repository this machine fetches — name it as owner/repo, or give an https, ssh or git remote", raw)
	}
	at := strings.LastIndex(raw, "@")
	colon := strings.Index(raw, ":")
	if at < 0 || colon < 0 || colon < at || colon+1 >= len(raw) || raw[colon+1] == ':' {
		return fmt.Errorf("%q is not a repository this machine can fetch — name it as owner/repo, or give an https, ssh or git remote",
			raw)
	}
	return nil
}

func readsAsPath(raw string) bool {
	colon := strings.Index(raw, ":")
	if colon < 0 {
		return true
	}
	if slash := strings.Index(raw, "/"); slash >= 0 && slash < colon {
		return true
	}
	if len(raw) >= 2 && raw[1] == ':' {
		if c := raw[0]; c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' {
			return true
		}
	}
	return false
}

func isGitHubShorthand(raw string) bool {
	if strings.Contains(raw, ":") || strings.Contains(raw, "://") {
		return false
	}
	owner, repo, found := strings.Cut(raw, "/")
	return found && owner != "" && repo != "" && !strings.Contains(repo, "/")
}

func credentialFreeCloneURL(raw string) string {
	scheme, rest, found := strings.Cut(raw, "://")
	if !found || rest == "" || scheme == "" {
		return raw
	}
	authority, path, hasPath := strings.Cut(rest, "/")
	if at := strings.LastIndex(authority, "@"); at >= 0 {
		userinfo, host := authority[:at], authority[at+1:]
		keep := userinfo
		switch strings.ToLower(scheme) {
		case "http", "https":
			keep = ""
		default:
			// Not a secret either way, except for a password after the colon.
			if name, _, hasPassword := strings.Cut(userinfo, ":"); hasPassword {
				keep = name
			}
		}
		if keep == "" {
			authority = host
		} else {
			authority = keep + "@" + host
		}
	}
	if !hasPath {
		return scheme + "://" + authority
	}
	return scheme + "://" + authority + "/" + path
}

func acceptableBranches(branches []string, defaultBranch string) ([]string, string) {
	var kept []string
	for _, name := range branches {
		if validateBranchName(name) == nil {
			kept = append(kept, name)
		}
	}
	if validateBranchName(defaultBranch) != nil {
		defaultBranch = ""
	}
	return kept, defaultBranch
}

func parseLsRemote(out string) ([]string, string) {
	var branches []string
	var defaultBranch string
	for _, line := range strings.Split(out, "\n") {
		value, ref, found := strings.Cut(strings.TrimRight(line, "\r"), "\t")
		if !found {
			continue
		}
		if rest, ok := strings.CutPrefix(value, "ref: refs/heads/"); ok && ref == "HEAD" {
			defaultBranch = rest
			continue
		}
		if name, ok := strings.CutPrefix(ref, "refs/heads/"); ok {
			branches = append(branches, name)
		}
	}
	sort.Strings(branches)
	return branches, defaultBranch
}
