package node

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"

	"github.com/vuuihc/openkin/internal/fsroot"
	"github.com/vuuihc/openkin/internal/github"
	"github.com/vuuihc/openkin/internal/remote/worker"
	"github.com/vuuihc/openkin/internal/workspace"
)

// ObserveFunc reads one branch's pull request for whoever asks about it.
type ObserveFunc func(ctx context.Context, repo github.Repo, branch string) (github.LookupResult, error)

// Responder answers questions the Hub asks about this machine.
type Responder struct {
	// Roots is the directories this machine works in, as `kin` was configured.
	Roots []string
	// CheckoutRoot is where this machine keeps the repositories it fetches for a console that cannot reach them itself.
	CheckoutRoot string
	// Workspace reads checkouts on this machine: the branches a directory has, and switching between them.
	Workspace *workspace.Manager
	// Observe reads one branch's pull request from this machine.
	Observe ObserveFunc
	// CreateBranch starts a branch in one of this machine's checkouts.
	CreateBranch BranchCreateFunc
	// Publish pushes one of this machine's branches and opens its pull request.
	Publish PublishFunc
	// Sessions is the agent sessions that live on this machine.
	Sessions SessionCatalog
	// Routines runs one routine request against this machine's own console.
	Routines RoutineCaller
	// Tasks reads the tasks that live on this machine: one run's row and its transcript.
	Tasks TaskReader
	// Warn receives problems that have nowhere else to go. Nil means quiet.
	Warn func(format string, args ...any)

	mu       sync.Mutex
	send     WriteFunc
	checkout *workspace.Checkouts
}

const localQueryID = "local"

// SetSender installs the connection's write path, and nil when the connection ends.
func (r *Responder) SetSender(send WriteFunc) {
	r.mu.Lock()
	r.send = send
	r.mu.Unlock()
}

func (r *Responder) sender() WriteFunc {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.send
}

func (r *Responder) warn(format string, args ...any) {
	if r.Warn != nil {
		r.Warn(format, args...)
	}
}

// Handle takes one question and answers it.
func (r *Responder) Handle(ctx context.Context, frame worker.Frame) error {
	if frame.Kind != "query" {
		return fmt.Errorf("node does not handle frame kind %q", frame.Kind)
	}
	query, err := Decode[worker.Query](frame)
	if err != nil {
		return err
	}
	if err := query.Validate(); err != nil {
		return err
	}
	go func() {
		result := r.answer(ctx, query.ID, query.Method, query.Params)
		send := r.sender()
		if send == nil {
			r.warn("nowhere to send the answer to question %s", result.ID)
			return
		}
		answer, err := worker.NewFrame("query.result", result)
		if err != nil {
			r.warn("the answer to question %s cannot be sent: %v", result.ID, err)
			return
		}
		if err := send(ctx, answer); err != nil {
			// The Hub has already given up on this question: it abandons every
			// question on a connection the moment that connection ends.
			r.warn("could not send the answer to question %s: %v", result.ID, err)
		}
	}()
	return nil
}

// Ask answers one question about this machine, in process.
func (r *Responder) Ask(ctx context.Context, method string, params json.RawMessage) worker.QueryResult {
	return r.answer(ctx, localQueryID, method, params)
}

func (r *Responder) answer(ctx context.Context, id, method string, params json.RawMessage) worker.QueryResult {
	switch method {
	case worker.QueryListDirs:
		var asked worker.ListDirsParams
		if err := decodeParams(params, &asked); err != nil {
			return refused(id, err)
		}
		listed, err := r.listDirs(ctx, asked)
		if err != nil {
			return refused(id, err)
		}
		return answered(id, listed)
	case worker.QueryRepoBranches:
		var asked worker.RepoBranchesParams
		if err := decodeParams(params, &asked); err != nil {
			return refused(id, err)
		}
		found, err := r.repoBranches(ctx, asked)
		if err != nil {
			return refused(id, err)
		}
		return answered(id, found)
	case worker.QueryRepoPrepare:
		var asked worker.RepoPrepareParams
		if err := decodeParams(params, &asked); err != nil {
			return refused(id, err)
		}
		prepared, err := r.repoPrepare(ctx, asked)
		if err != nil {
			return refused(id, err)
		}
		return answered(id, prepared)
	case worker.QueryGitBranches:
		var asked worker.GitBranchesParams
		if err := decodeParams(params, &asked); err != nil {
			return refused(id, err)
		}
		found, err := r.gitBranches(ctx, asked)
		if err != nil {
			return refused(id, err)
		}
		return answered(id, found)
	case worker.QueryGitCheckout:
		var asked worker.GitCheckoutParams
		if err := decodeParams(params, &asked); err != nil {
			return refused(id, err)
		}
		switched, err := r.gitCheckout(ctx, asked)
		if err != nil {
			return refused(id, err)
		}
		return answered(id, switched)
	case worker.QueryGitBranchCreate:
		var asked worker.GitBranchCreateParams
		if err := decodeParams(params, &asked); err != nil {
			return refused(id, err)
		}
		created, err := r.branchCreate(ctx, asked)
		if err != nil {
			return refused(id, err)
		}
		return answered(id, created)
	case worker.QueryWorkspaceChanges:
		var asked worker.WorkspaceChangesParams
		if err := decodeParams(params, &asked); err != nil {
			return refused(id, err)
		}
		changed, err := r.workspaceChanges(ctx, asked)
		if err != nil {
			return refused(id, err)
		}
		return answered(id, changed)
	case worker.QueryWorkspaceTree:
		var asked worker.WorkspaceTreeParams
		if err := decodeParams(params, &asked); err != nil {
			return refused(id, err)
		}
		listed, err := r.workspaceTree(ctx, asked)
		if err != nil {
			return refused(id, err)
		}
		return answered(id, listed)
	case worker.QueryWorkspaceFile:
		var asked worker.WorkspaceFileParams
		if err := decodeParams(params, &asked); err != nil {
			return refused(id, err)
		}
		read, err := r.workspaceFile(ctx, asked)
		if err != nil {
			return refused(id, err)
		}
		return answered(id, read)
	case worker.QueryWorkspaceFiles:
		var asked worker.WorkspaceFilesParams
		if err := decodeParams(params, &asked); err != nil {
			return refused(id, err)
		}
		found, err := r.workspaceFiles(ctx, asked)
		if err != nil {
			return refused(id, err)
		}
		return answered(id, found)
	case worker.QueryWorkspaceGit:
		var asked worker.WorkspaceGitParams
		if err := decodeParams(params, &asked); err != nil {
			return refused(id, err)
		}
		found, err := r.workspaceGit(ctx, asked)
		if err != nil {
			return refused(id, err)
		}
		return answered(id, found)
	case worker.QueryPRObserve:
		var asked worker.PRObserveParams
		if err := decodeParams(params, &asked); err != nil {
			return refused(id, err)
		}
		observed, err := r.observePR(ctx, asked)
		if err != nil {
			return refused(id, err)
		}
		return answered(id, observed)
	case worker.QueryPRPublish:
		var asked worker.PRPublishParams
		if err := decodeParams(params, &asked); err != nil {
			return refused(id, err)
		}
		published, err := r.publishPR(ctx, asked)
		if err != nil {
			return refused(id, err)
		}
		return answered(id, published)
	case worker.QueryAgentSessions:
		var asked worker.AgentSessionsParams
		if err := decodeParams(params, &asked); err != nil {
			return refused(id, err)
		}
		found, err := r.sessions(ctx, asked)
		if err != nil {
			return refused(id, err)
		}
		return answered(id, found)
	case worker.QueryAgentHistory:
		var asked worker.AgentHistoryParams
		if err := decodeParams(params, &asked); err != nil {
			return refused(id, err)
		}
		read, err := r.sessionHistory(ctx, asked)
		if err != nil {
			return refused(id, err)
		}
		return answered(id, read)
	case worker.QueryRoutines:
		var asked worker.RoutinesParams
		if err := decodeParams(params, &asked); err != nil {
			return refused(id, err)
		}
		if err := asked.Validate(); err != nil {
			return refused(id, err)
		}
		if r.Routines == nil {
			return refused(id, errors.New("this machine does not answer routine questions"))
		}
		answer, err := r.Routines(ctx, asked)
		if err != nil {
			return refused(id, err)
		}
		if len(answer.Body) > worker.MaxRoutineResponse {
			return refused(id, fmt.Errorf("the routine answer is %d bytes, over the %d-byte limit",
				len(answer.Body), worker.MaxRoutineResponse))
		}
		return answered(id, worker.RoutinesResult{
			Status: answer.Status, ContentType: answer.ContentType, Body: answer.Body,
		})
	case worker.QueryTaskDetail:
		var asked worker.TaskDetailParams
		if err := decodeParams(params, &asked); err != nil {
			return refused(id, err)
		}
		if err := asked.Validate(); err != nil {
			return refused(id, err)
		}
		if r.Tasks == nil {
			return refused(id, errors.New("this machine does not answer questions about its tasks"))
		}
		answer, err := r.Tasks.Task(ctx, asked.ID)
		if err != nil {
			return refused(id, err)
		}
		if len(answer.Body) > worker.MaxTaskResponse {
			return refused(id, fmt.Errorf("the task answer is %d bytes, over the %d-byte limit",
				len(answer.Body), worker.MaxTaskResponse))
		}
		return answered(id, worker.ConsoleResult{
			Status: answer.Status, ContentType: answer.ContentType, Body: answer.Body,
		})
	case worker.QueryTaskEvents:
		var asked worker.TaskEventsParams
		if err := decodeParams(params, &asked); err != nil {
			return refused(id, err)
		}
		if err := asked.Validate(); err != nil {
			return refused(id, err)
		}
		if r.Tasks == nil {
			return refused(id, errors.New("this machine does not answer questions about its tasks"))
		}
		answer, err := r.Tasks.TaskEvents(ctx, asked.ID, asked.SinceSeq, asked.Limit)
		if err != nil {
			return refused(id, err)
		}
		if len(answer.Body) > worker.MaxTaskResponse {
			return refused(id, fmt.Errorf("the transcript answer is %d bytes, over the %d-byte limit",
				len(answer.Body), worker.MaxTaskResponse))
		}
		return answered(id, worker.ConsoleResult{
			Status: answer.Status, ContentType: answer.ContentType, Body: answer.Body,
		})
	default:
		return refused(id, fmt.Errorf("this machine does not know the question %q", method))
	}
}

func (r *Responder) repoBranches(ctx context.Context, asked worker.RepoBranchesParams) (worker.RepoBranchesResult, error) {
	checkouts, err := r.checkouts()
	if err != nil {
		return worker.RepoBranchesResult{}, err
	}
	found, err := checkouts.RemoteBranches(ctx, asked.Repo)
	if err != nil {
		return worker.RepoBranchesResult{}, err
	}
	result := worker.RepoBranchesResult{CloneURL: found.CloneURL, DefaultBranch: found.DefaultBranch}
	if len(found.Branches) > worker.MaxBranches {
		found.Branches = found.Branches[:worker.MaxBranches]
		result.Truncated = true
	}
	result.Branches = found.Branches
	return result, nil
}

func (r *Responder) repoPrepare(ctx context.Context, asked worker.RepoPrepareParams) (worker.RepoPrepareResult, error) {
	checkouts, err := r.checkouts()
	if err != nil {
		return worker.RepoPrepareResult{}, err
	}
	prepared, err := checkouts.EnsureCheckout(ctx, asked.Repo, asked.Branch)
	if err != nil {
		return worker.RepoPrepareResult{}, err
	}
	real, err := fsroot.Resolve(prepared.Path)
	if err != nil {
		return worker.RepoPrepareResult{}, fmt.Errorf("there is no %s on this machine", prepared.Path)
	}
	if !fsroot.Within(real, rootSet(r.Roots).resolved()) {
		return worker.RepoPrepareResult{}, outsideRoots(prepared.Path)
	}
	return worker.RepoPrepareResult{
		Path:   prepared.Path,
		Branch: prepared.Branch,
		Cloned: prepared.Cloned,
	}, nil
}

func (r *Responder) gitBranches(ctx context.Context, asked worker.GitBranchesParams) (worker.GitBranchesResult, error) {
	path, err := r.own(asked.Path)
	if err != nil {
		return worker.GitBranchesResult{}, err
	}
	git, err := r.workspaceFor("what a directory has checked out")
	if err != nil {
		return worker.GitBranchesResult{}, err
	}
	status, err := git.ListBranches(ctx, path)
	if err != nil {
		return worker.GitBranchesResult{}, err
	}
	result := worker.GitBranchesResult{
		Cwd:      status.Cwd,
		IsGit:    status.IsGit,
		Current:  status.Current,
		Detached: status.Detached,
		Dirty:    status.Dirty,
		Branches: []worker.GitBranch{},
		Reason:   status.Reason,
	}
	branches := status.Branches
	if len(branches) > worker.MaxBranches {
		branches = branches[:worker.MaxBranches]
	}
	for _, b := range branches {
		result.Branches = append(result.Branches, worker.GitBranch{Name: b.Name, Current: b.Current})
	}
	return result, nil
}

func (r *Responder) gitCheckout(ctx context.Context, asked worker.GitCheckoutParams) (worker.GitCheckoutResult, error) {
	path, err := r.own(asked.Path)
	if err != nil {
		return worker.GitCheckoutResult{}, err
	}
	git, err := r.workspaceFor("what a directory has checked out")
	if err != nil {
		return worker.GitCheckoutResult{}, err
	}
	if err := git.CheckoutBranch(ctx, path, strings.TrimSpace(asked.Branch)); err != nil {
		return worker.GitCheckoutResult{}, err
	}
	status, err := git.ListBranches(ctx, path)
	if err != nil {
		return worker.GitCheckoutResult{Cwd: path, Current: strings.TrimSpace(asked.Branch)}, nil
	}
	current := status.Current
	if current == "" {
		current = strings.TrimSpace(asked.Branch)
	}
	return worker.GitCheckoutResult{Cwd: status.Cwd, Current: current}, nil
}

func (r *Responder) own(path string) (string, error) {
	real, err := fsroot.Resolve(path)
	if err != nil {
		return "", fmt.Errorf("there is no %s on this machine", strings.TrimSpace(path))
	}
	if !fsroot.Within(real, rootSet(r.Roots).resolved()) {
		return "", outsideRoots(path)
	}
	return path, nil
}

func (r *Responder) workspaceFor(what string) (*workspace.Manager, error) {
	if r.Workspace == nil {
		return nil, fmt.Errorf("this machine has no git, so it cannot say %s", what)
	}
	return r.Workspace, nil
}

// checkouts is where this machine fetches into, or the reason it does not.
func (r *Responder) checkouts() (*workspace.Checkouts, error) {
	if strings.TrimSpace(r.CheckoutRoot) == "" {
		return nil, errors.New("this machine has nowhere to fetch a repository into")
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.checkout == nil {
		r.checkout = workspace.NewCheckouts(r.CheckoutRoot)
	}
	return r.checkout, nil
}

// listDirs answers what directories are inside a path on this machine.
func (r *Responder) listDirs(ctx context.Context, asked worker.ListDirsParams) (worker.ListDirsResult, error) {
	roots := rootSet(r.Roots)
	declared := roots.declared()
	path := strings.TrimSpace(asked.Path)

	if path == "" {
		return worker.ListDirsResult{Roots: declared}, nil
	}
	if err := ctx.Err(); err != nil {
		return worker.ListDirsResult{}, err
	}
	if len(declared) == 0 {
		return worker.ListDirsResult{}, outsideRoots(path)
	}
	path = filepath.Clean(path)
	if !filepath.IsAbs(path) {
		return worker.ListDirsResult{}, outsideRoots(path)
	}

	real, err := fsroot.Resolve(path)
	if err != nil {
		return worker.ListDirsResult{}, fmt.Errorf("there is no %s on this machine", path)
	}
	if !fsroot.Within(real, roots.resolved()) {
		return worker.ListDirsResult{}, outsideRoots(path)
	}
	info, err := os.Stat(real)
	if err != nil {
		return worker.ListDirsResult{}, fmt.Errorf("there is no %s on this machine", path)
	}
	if !info.IsDir() {
		return worker.ListDirsResult{}, fmt.Errorf("%s is a file, not a directory", path)
	}

	entries, truncated, err := r.readDir(ctx, roots, real)
	if err != nil {
		return worker.ListDirsResult{}, fmt.Errorf("read %s: %w", path, err)
	}
	return worker.ListDirsResult{
		// The path as it was asked, so a browser shows the way the person got
		// here rather than the way the filesystem resolves it.
		Path:      path,
		Parent:    r.parentOf(roots, path),
		Roots:     declared,
		Entries:   entries,
		Truncated: truncated,
	}, nil
}

func (r *Responder) parentOf(roots rootSet, path string) string {
	parent := filepath.Dir(path)
	if parent == path {
		return ""
	}
	if !roots.contains(parent) {
		return ""
	}
	return parent
}

func (r *Responder) readDir(ctx context.Context, roots rootSet, path string) ([]string, bool, error) {
	names, truncated, err := readDirs(path)
	if err != nil {
		return nil, false, err
	}
	resolvedRoots := roots.resolved()
	sort.Strings(names)

	entries := make([]string, 0, min(len(names), worker.MaxDirEntries))
	for _, name := range names {
		if len(entries) >= worker.MaxDirEntries {
			truncated = true
			break
		}
		if err := ctx.Err(); err != nil {
			return nil, false, err
		}
		candidate := filepath.Join(path, name)
		real, err := fsroot.Resolve(candidate)
		if err != nil || !fsroot.Within(real, resolvedRoots) {
			continue
		}
		if info, err := os.Stat(real); err != nil || !info.IsDir() {
			continue
		}
		entries = append(entries, name)
	}
	return entries, truncated, nil
}

var readDirs = func(path string) ([]string, bool, error) {
	dir, err := os.Open(path)
	if err != nil {
		return nil, false, err
	}
	defer dir.Close()

	names := make([]string, 0, 64)
	for {
		batch, err := dir.ReadDir(readDirBatch)
		for _, entry := range batch {
			names = append(names, entry.Name())
		}
		if err != nil {
			if errors.Is(err, io.EOF) {
				return names, false, nil
			}
			return nil, false, err
		}
		if len(names) >= maxDirScan {
			return names, true, nil
		}
	}
}

const (
	// readDirBatch is how many names are read from the filesystem at a time, so a
	// huge directory does not become one huge allocation.
	readDirBatch = 256
	// maxDirScan bounds one listing's read, in names.
	maxDirScan = 20 * worker.MaxDirEntries
)

func outsideRoots(path string) error {
	return fmt.Errorf("%s is not a directory this machine works in", path)
}

// decodeParams reads one question's payload. A question with none is the
// method's zero value, which every method here defines an answer for.
func decodeParams(raw json.RawMessage, out any) error {
	if len(strings.TrimSpace(string(raw))) == 0 {
		return nil
	}
	if err := json.Unmarshal(raw, out); err != nil {
		return fmt.Errorf("read the question: %w", err)
	}
	if validatable, ok := out.(interface{ Validate() error }); ok {
		return validatable.Validate()
	}
	return nil
}

// answered wraps a payload as this machine's answer.
func answered(id string, payload any) worker.QueryResult {
	result, err := worker.Answer(id, payload)
	if err != nil {
		return refused(id, err)
	}
	return result
}

// refused wraps a reason as this machine's answer.
func refused(id string, cause error) worker.QueryResult {
	result, err := worker.Refuse(id, cause)
	if err != nil {
		// The id itself is unanswerable, so there is no answer to send. The
		// caller of Handle has already refused the frame by then.
		return worker.QueryResult{}
	}
	return result
}
