package github

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/vuuihc/openkin/internal/workspace"
)

// The reasons a publish stops before it changes anything.
const (
	// PublishBlockedNotACheckout: the directory is not a repository.
	PublishBlockedNotACheckout = "not_a_checkout"
	// PublishBlockedNoRemote: no origin remote naming a repository on GitHub.
	PublishBlockedNoRemote = "no_github_remote"
	// PublishBlockedDetached: a HEAD that is not on a branch.
	PublishBlockedDetached = "detached_head"
	// PublishBlockedDefault: the branch is the one origin's HEAD names.
	PublishBlockedDefault = "default_branch"
	// PublishBlockedDirty: uncommitted work, which a push would leave behind.
	PublishBlockedDirty = "uncommitted_changes"
	// PublishBlockedNoGH: no GitHub CLI to open the pull request with.
	PublishBlockedNoGH = "no_gh"
)

// PublishRequest is one person's decision to put this work on the remote.
type PublishRequest struct {
	Dir   string
	Title string
	Body  string
}

// PublishOutcome is what became of it.
type PublishOutcome struct {
	// Dir is the checkout that was published, as the machine resolved it.
	Dir string
	// Repo is empty when the checkout has no origin this package can read.
	Repo Repo
	// Branch is the branch the checkout was on, empty for a detached HEAD.
	Branch string
	// HeadOID is the commit that was pushed.
	HeadOID string
	// Pushed reports that the branch is on the remote now.
	Pushed bool
	// Number and URL are the pull request, zero and empty when there is none.
	Number int
	URL    string
	// Blocked names why nothing was pushed at all, in the vocabulary above.
	Blocked string
	Reason  string
}

// PublishHere publishes the work in one of this machine's checkouts: it pushes the branch, and opens the pull request for it.
func PublishHere(ctx context.Context, git *workspace.Manager, req PublishRequest) (PublishOutcome, error) {
	return publishWith(ctx, git, nil, req)
}

// ghRunner is the one method a publish needs from the GitHub CLI, so that a test
// can answer in its place without a gh on the machine.
type ghRunner interface {
	Run(ctx context.Context, args ...string) ([]byte, error)
}

// publishWith is PublishHere with the gh client supplied. A nil client means
// "use this machine's own", which is the production path.
func publishWith(ctx context.Context, git *workspace.Manager, gh ghRunner, req PublishRequest) (PublishOutcome, error) {
	out := PublishOutcome{Dir: req.Dir}
	if git == nil {
		return out, errors.New("this machine has no git, so it cannot publish a branch")
	}
	facts, err := git.InspectGit(ctx, req.Dir)
	if err != nil {
		return out, err
	}
	out.Dir = facts.Path
	if !facts.IsGit {
		out.Blocked = PublishBlockedNotACheckout
		out.Reason = reasonOr(facts.Reason,
			"this directory is not a git checkout, so there is no branch to publish")
		return out, nil
	}
	repo, ok := ParseCanonical(facts.Repo)
	if !ok {
		out.Blocked = PublishBlockedNoRemote
		out.Reason = fmt.Sprintf(
			"this checkout has no origin remote naming a repository on %s, so there is nowhere to push it", host)
		return out, nil
	}
	out.Repo = repo
	out.Branch = facts.Branch
	out.HeadOID = facts.HeadOID
	if facts.Detached || strings.TrimSpace(facts.Branch) == "" {
		out.Blocked = PublishBlockedDetached
		out.Reason = "this checkout is not on a branch, so there is no branch to publish"
		return out, nil
	}
	changes, err := git.ListLiveChanges(ctx, workspace.SharedMetadata(facts.Path))
	if err != nil {
		return out, fmt.Errorf("read whether %s has uncommitted work: %w", facts.Path, err)
	}
	if len(changes) > 0 {
		out.Blocked = PublishBlockedDirty
		out.Reason = uncommittedSentence(changes)
		return out, nil
	}
	if gh == nil {
		client, err := ResolveGH()
		if err != nil {
			out.Blocked = PublishBlockedNoGH
			out.Reason = fmt.Sprintf("this machine has no GitHub CLI to open a pull request with: %v", err)
			return out, nil
		}
		gh = GHClient{Bin: client}
	}
	if name, recorded := branchThisMachineWillNotPush(ctx, gh, repo, facts); name != "" {
		out.Blocked = PublishBlockedDefault
		out.Reason = defaultBranchSentence(name, recorded)
		return out, nil
	}

	if err := git.PushBranch(ctx, facts.Path, facts.Branch); err != nil {
		return out, err
	}
	out.Pushed = true

	url, err := createPullRequest(ctx, gh, repo, facts.Branch, req)
	if err != nil {
		out.Reason = err.Error()
		return out, nil
	}
	out.URL = url
	out.Number = pullNumber(url)
	if out.Number == 0 {
		out.Reason = fmt.Sprintf("gh opened a pull request at %s without saying which number it is", url)
	}
	return out, nil
}

func branchThisMachineWillNotPush(ctx context.Context, gh ghRunner, repo Repo, facts workspace.GitFacts) (string, bool) {
	if facts.DefaultBranch != "" {
		if facts.Branch == facts.DefaultBranch {
			return facts.DefaultBranch, true
		}
		return "", false
	}
	for _, name := range []string{"main", "master"} {
		if facts.Branch == name {
			return name, false
		}
	}
	// Only a branch that is neither of those is worth asking about: the forge is
	// the only thing that can name a trunk called `trunk`.
	if name := forgeDefaultBranch(ctx, gh, repo); name != "" && facts.Branch == name {
		return name, true
	}
	return "", false
}

func defaultBranchSentence(name string, recorded bool) string {
	if recorded {
		return fmt.Sprintf(
			"this checkout is on %s, which is this repository's default branch, and Kin does not push that one on its own", name)
	}
	return fmt.Sprintf(
		"this checkout is on %s, which Kin does not push on its own: nothing in this checkout records which branch the repository calls its default, and %s is the name a default branch usually has",
		name, name)
}

const forgeProbeTimeout = 30 * time.Second

type apiRepo struct {
	DefaultBranch string `json:"default_branch"`
}

func forgeDefaultBranch(ctx context.Context, gh ghRunner, repo Repo) string {
	if gh == nil {
		return ""
	}
	ctx, cancel := context.WithTimeout(ctx, forgeProbeTimeout)
	defer cancel()
	out, err := gh.Run(ctx, "api", "--method", "GET", "repos/"+repo.String())
	if err != nil {
		return ""
	}
	var payload apiRepo
	if err := json.Unmarshal(out, &payload); err != nil {
		return ""
	}
	name := strings.TrimSpace(payload.DefaultBranch)
	if name == "" {
		return ""
	}
	return name
}

func uncommittedSentence(changes []workspace.Change) string {
	const most = 5
	names := make([]string, 0, most)
	for _, c := range changes {
		if len(names) == most {
			break
		}
		name := c.Path
		if name == "" {
			name = c.OldPath
		}
		names = append(names, name)
	}
	list := strings.Join(names, ", ")
	if extra := len(changes) - len(names); extra > 0 {
		list = fmt.Sprintf("%s, and %d more", list, extra)
	}
	return fmt.Sprintf(
		"this checkout has uncommitted work (%s), so a push would publish a branch without it: commit it first, then publish",
		list)
}

// prURLRe finds the pull request gh printed. gh has no machine-readable output
// for `pr create`, so its one line of stdout is the answer.
var prURLRe = regexp.MustCompile(`https?://[^\s]*/pull/(\d+)`)

func createPullRequest(ctx context.Context, gh ghRunner, repo Repo, branch string, req PublishRequest) (string, error) {
	out, err := gh.Run(ctx, "pr", "create",
		"--repo", repo.String(),
		"--head", branch,
		"--title", req.Title,
		"--body", req.Body,
	)
	if err != nil {
		return "", err
	}
	if url := prURLRe.FindString(string(out)); url != "" {
		return url, nil
	}
	said := firstLine(out)
	if said == "" {
		said = "(nothing)"
	}
	return "", fmt.Errorf("gh created a pull request but did not say where: %s", said)
}

func pullNumber(url string) int {
	m := prURLRe.FindStringSubmatch(url)
	if m == nil {
		return 0
	}
	n, err := strconv.Atoi(m[1])
	if err != nil {
		return 0
	}
	return n
}

// reasonOr is the machine's own sentence, or a plain one when it gave none.
func reasonOr(reason, fallback string) string {
	if strings.TrimSpace(reason) == "" {
		return fallback
	}
	return reason
}
