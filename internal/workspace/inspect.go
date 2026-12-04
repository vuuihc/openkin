package workspace

import (
	"context"
	"fmt"
	"strings"
)

// GitFacts is what one machine can say about the git a directory is in.
type GitFacts struct {
	// Path is the directory that was read, resolved absolute.
	Path string
	// IsGit is false for a directory that is not a checkout.
	IsGit bool
	// Repo is the canonical origin remote (see CanonicalRemote): host/owner/name, no transport, no credentials.
	Repo string
	// Branch is what is checked out, empty when detached or unknown.
	Branch string
	// Detached reports a HEAD that is not on a branch.
	Detached bool
	// Dirty reports uncommitted work, tracked or untracked.
	Dirty bool
	// DefaultBranch is the branch origin's HEAD names, as this checkout recorded it.
	DefaultBranch string
	// Upstream is the tracking branch of Branch (`origin/main`), empty when the branch tracks nothing.
	Upstream string
	// HeadOID is the commit HEAD points at.
	HeadOID string
	// Reason says why the answer is what it is, in this machine's words.
	Reason string
}

// InspectGit reports the git one of this machine's directories is in.
func (m *Manager) InspectGit(ctx context.Context, cwd string) (GitFacts, error) {
	if m == nil {
		return GitFacts{}, fmt.Errorf("workspace manager is nil")
	}
	abs, err := resolveAbsDir(cwd)
	if err != nil {
		return GitFacts{}, err
	}
	facts := GitFacts{Path: abs}
	if m.gitPath == "" || m.git == nil {
		facts.Reason = "git binary not found"
		return facts, nil
	}
	if _, err := m.git.Run(ctx, abs, nil, ControlStdoutLimit, "rev-parse", "--git-dir"); err != nil {
		facts.Reason = "not a git repository"
		return facts, nil
	}
	facts.IsGit = true

	// Same read ListBranches makes, and the same meaning: an empty symbolic-ref
	// is a detached HEAD, which is a state and not a missing branch.
	if symOut, err := m.git.Run(ctx, abs, nil, ControlStdoutLimit, "symbolic-ref", "--quiet", "--short", "HEAD"); err == nil {
		facts.Branch = strings.TrimSpace(string(symOut))
	} else {
		facts.Detached = true
	}
	if headOut, err := m.git.Run(ctx, abs, nil, ControlStdoutLimit, "rev-parse", "HEAD"); err == nil {
		facts.HeadOID = strings.TrimSpace(string(headOut))
	}
	if statusOut, err := m.git.Run(ctx, abs, nil, PathListStdoutLimit,
		"status", "--porcelain=v1", "-z", "--untracked-files=normal"); err == nil {
		facts.Dirty = len(statusOut) > 0
	}
	if upOut, err := m.git.Run(ctx, abs, nil, ControlStdoutLimit,
		"rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"); err == nil {
		facts.Upstream = strings.TrimSpace(string(upOut))
	}
	if remoteOut, err := m.git.Run(ctx, abs, nil, ControlStdoutLimit, "remote", "get-url", "origin"); err == nil {
		if canonical, cerr := CanonicalRemote(string(remoteOut)); cerr == nil {
			facts.Repo = canonical
		}
	}
	facts.DefaultBranch = m.defaultBranch(ctx, abs)
	return facts, nil
}

func (m *Manager) defaultBranch(ctx context.Context, dir string) string {
	out, err := m.git.Run(ctx, dir, nil, ControlStdoutLimit,
		"symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD")
	if err != nil {
		return ""
	}
	name := strings.TrimSpace(string(out))
	name = strings.TrimPrefix(name, "origin/")
	if name == "" || name == "HEAD" {
		return ""
	}
	return name
}
