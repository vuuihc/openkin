package github

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"strings"

	"github.com/vuuihc/openkin/internal/workspace"
)

const host = "github.com"

// Repo identifies a repository on github.com.
type Repo struct {
	Owner string
	Name  string
}

func (r Repo) String() string { return r.Owner + "/" + r.Name }

// Canonical is the key form: lowercase host/owner/name, no scheme, no userinfo, no .git — the shape workspace.CanonicalRemote produces.
func (r Repo) Canonical() string {
	return host + "/" + strings.ToLower(r.Owner) + "/" + strings.ToLower(r.Name)
}

// WebURL is the page a person would open.
func (r Repo) WebURL() string { return "https://" + host + "/" + r.String() }

// ParseCanonical reads the canonical remote form produced by workspace.CanonicalRemote — host/owner/name, lowercase, no scheme, no userinfo, no .git.
func ParseCanonical(canonical string) (Repo, bool) {
	hostPart, rest, ok := strings.Cut(strings.TrimSpace(canonical), "/")
	if !ok || !strings.EqualFold(hostPart, host) {
		return Repo{}, false
	}
	owner, name, ok := strings.Cut(rest, "/")
	if !ok || owner == "" || name == "" || strings.Contains(name, "/") {
		return Repo{}, false
	}
	return Repo{Owner: owner, Name: name}, true
}

// RepoForDir derives the GitHub repository a directory belongs to.
func RepoForDir(ctx context.Context, resolver workspace.AnchorResolver, dir string) (Repo, bool, error) {
	if strings.TrimSpace(dir) == "" {
		return Repo{}, false, nil
	}
	anchor, _, err := resolver.DeriveAnchor(ctx, dir)
	if errors.Is(err, fs.ErrNotExist) {
		return Repo{}, false, nil
	}
	if err != nil {
		return Repo{}, false, fmt.Errorf("derive anchor for %s: %w", dir, err)
	}
	if !anchor.Portable() {
		return Repo{}, false, nil
	}
	repo, ok := ParseCanonical(anchor.RemoteURL)
	return repo, ok, nil
}
