package worker

import (
	"encoding/json"
	"errors"
	"fmt"
	"path"
	"path/filepath"
	"strings"
)

// QueryListDirs asks what directories are inside a path on the machine.
const QueryListDirs = "fs.list"

// QueryRepoBranches asks what branches one repository has.
const QueryRepoBranches = "repo.branches"

// QueryRepoPrepare asks the machine to make one repository available on itself, and to say where it put it.
const QueryRepoPrepare = "repo.prepare"

// QueryGitBranches asks what is checked out in one directory on the machine, and what else could be.
const QueryGitBranches = "git.branches"

// QueryGitCheckout asks the machine to switch one of its own checkouts to a branch.
const QueryGitCheckout = "git.checkout"

// QueryGitBranchCreate asks the machine to start a branch in one of its own checkouts and switch to it.
const QueryGitBranchCreate = "git.branch.create"

// QueryWorkspaceChanges asks what has changed in one of the machine's own directories.
const QueryWorkspaceChanges = "workspace.changes"

// QueryWorkspaceTree asks what is directly inside one directory of a workspace.
const QueryWorkspaceTree = "workspace.tree"

// QueryWorkspaceFile asks for the contents of one text file in a workspace.
const QueryWorkspaceFile = "workspace.file"

// QueryWorkspaceFiles asks which files in a workspace match a few characters.
const QueryWorkspaceFiles = "workspace.files"

// QueryWorkspaceGit asks which repository and branch one of the machine's own directories is in, and where that branch stands.
const QueryWorkspaceGit = "workspace.git"

// QueryPRObserve asks a machine what pull request the branch in one of its own checkouts has.
const QueryPRObserve = "pr.observe"

// QueryPRPublish asks a machine to publish the work in one of its own checkouts: push its branch, and open the pull request for it.
const QueryPRPublish = "pr.publish"

// QueryAgentSessions asks a machine which agent sessions it has on it.
const QueryAgentSessions = "agent.sessions"

// QueryAgentHistory asks a machine for the transcript of one of its own agent sessions.
const QueryAgentHistory = "agent.history"

// QueryRoutines asks a machine to run one routine request against its own console.
const QueryRoutines = "routines.call"

// QueryTaskDetail asks a machine for one of its own tasks.
const QueryTaskDetail = "task.detail"

// QueryTaskEvents asks a machine for the transcript of one of its own tasks.
const QueryTaskEvents = "task.events"

// MaxRoutineBody bounds the entire relayed JSON request.
const MaxRoutineBody = 160 << 10

// MaxRoutineResponse bounds one relayed routine response.
const MaxRoutineResponse = 640 << 10

// MaxTaskResponse bounds one relayed task answer, on the same frame reasoning as MaxRoutineResponse: 640 KiB of body encodes to 873,813 bytes and leaves room for the envelope inside MaxFrameBytes.
const MaxTaskResponse = 640 << 10

// MaxTaskEvents bounds one transcript page.
const MaxTaskEvents = 200

// MaxRoutinePath bounds one relayed console route — the path before its query string.
const MaxRoutinePath = 4 << 10

// RoutinesParams is one routine request, on its way to the machine that owns the routines.
type RoutinesParams struct {
	Method string `json:"method"`
	// Path is a root-relative console path, starting with /api/routines, with its query string when it has one.
	Path string `json:"path"`
	Body []byte `json:"body,omitempty"`
}

// RoutinesResult is the machine's own console answer, relayed unchanged.
type RoutinesResult struct {
	Status      int    `json:"status"`
	ContentType string `json:"content_type,omitempty"`
	Body        []byte `json:"body,omitempty"`
}

// ConsoleResult is one machine's own console answer, relayed unchanged.
type ConsoleResult struct {
	Status      int    `json:"status"`
	ContentType string `json:"content_type,omitempty"`
	Body        []byte `json:"body,omitempty"`
}

// TaskDetailParams names one task on the machine that owns it.
type TaskDetailParams struct {
	ID string `json:"id"`
}

// Validate refuses an id that is not one console path segment.
func (p TaskDetailParams) Validate() error {
	return validateTaskID(p.ID)
}

// TaskEventsParams names one task and the point in its transcript to continue from.
type TaskEventsParams struct {
	ID       string `json:"id"`
	SinceSeq int    `json:"since_seq,omitempty"`
	Limit    int    `json:"limit,omitempty"`
}

// Validate refuses an id that is not one console path segment, a negative point in the transcript, and a page that cannot fit or has no...
func (p TaskEventsParams) Validate() error {
	if err := validateTaskID(p.ID); err != nil {
		return err
	}
	if p.SinceSeq < 0 {
		return fmt.Errorf("task transcript since_seq %d is negative", p.SinceSeq)
	}
	if p.Limit < 0 || p.Limit > MaxTaskEvents {
		return fmt.Errorf("task transcript limit %d is outside 0..%d", p.Limit, MaxTaskEvents)
	}
	return nil
}

func validateTaskID(id string) error {
	if id == "" {
		return errors.New("a task question needs an id")
	}
	if len(id) > MaxQueryID {
		return fmt.Errorf("task id exceeds %d bytes", MaxQueryID)
	}
	if strings.ContainsAny(id, "/\\?#%\r\n\t ") || id == "." || id == ".." {
		return errors.New("task id is not a plain console path segment")
	}
	return nil
}

// Validate refuses a relayed request outside the routine subtree, with a method the console does not answer, or with a body over the bound.
func (p RoutinesParams) Validate() error {
	switch p.Method {
	case "GET", "POST", "PATCH", "DELETE":
	default:
		return fmt.Errorf("routine request method %q is not allowed", p.Method)
	}
	if !strings.HasPrefix(p.Path, "/api/routines") {
		return errors.New("routine request path is outside /api/routines")
	}
	rest := strings.TrimPrefix(p.Path, "/api/routines")
	if rest != "" && !strings.HasPrefix(rest, "/") && !strings.HasPrefix(rest, "?") {
		return errors.New("routine request path is outside /api/routines")
	}
	route, _, _ := strings.Cut(p.Path, "?")
	if len(route) > MaxRoutinePath {
		return fmt.Errorf("routine request route exceeds %d bytes", MaxRoutinePath)
	}
	if strings.ContainsAny(route, "%\\#\r\n") || strings.Contains(route, "..") {
		return errors.New("routine request path is not a plain console path")
	}
	if len(p.Body) > MaxRoutineBody {
		return fmt.Errorf("routine request body exceeds %d bytes", MaxRoutineBody)
	}
	return nil
}

// Bounds on one question.
const (
	MaxQueryID     = 128
	MaxMethod      = 64
	MaxQueryParams = 256 << 10
	MaxQueryError  = 4096
	// MaxDirEntries bounds one listing.
	MaxDirEntries = 500
	// MaxRepo bounds one repository, named or addressed.
	MaxRepo = 512
	// MaxBranch bounds one branch name.
	MaxBranch = 255
	// MaxBranches bounds one answer, on the same reasoning as MaxDirEntries.
	MaxBranches = 500
	// MaxWorkspaceChanges bounds one change list, on the same reasoning again: a session that touched everything is answered with the first of...
	MaxWorkspaceChanges = 500
	// MaxWorkspaceFile bounds the text of one file in an answer.
	MaxWorkspaceFile = 128 << 10
	// MaxWorkspaceFiles bounds one file-name answer, and MaxFileQuery the characters that ask for it.
	MaxWorkspaceFiles = 50
	MaxFileQuery      = 200
	// MaxPRTitle and MaxPRBody bound the words that travel with a publish.
	MaxPRTitle = 256
	MaxPRBody  = 32 << 10
	// MaxAgentSessions bounds one session listing, counted across every provider the machine walked.
	MaxAgentSessions = 500
	// MaxAgentQuery bounds the per-provider limit a Hub may ask for.
	MaxAgentQuery = 500
	// MaxAgentHistoryItems and MaxAgentHistoryText bound one page of history.
	MaxAgentHistoryItems = 100
	MaxAgentHistoryText  = 64 << 10
	// MaxAgentHistoryCursor bounds a provider's own continuation token.
	MaxAgentHistoryCursor = 512
	// MaxAgentHistorySource bounds the source path a Hub may name for a session, as a hint that saves the answering machine a catalog walk.
	MaxAgentHistorySource = 4096
)

// Query is one question about the machine it is sent to.
type Query struct {
	// ID is the Hub's, unique among that connection's open questions.
	ID string `json:"id"`
	// Method names the question.
	Method string `json:"method"`
	// Params is the question's own payload, read by the method that answers it.
	Params json.RawMessage `json:"params,omitempty"`
}

// QueryResult is the answer to one question: a payload, or the reason there is none.
type QueryResult struct {
	ID    string `json:"id"`
	Error string `json:"error,omitempty"`
	// Result is the payload, meaningful only when Error is empty.
	Result json.RawMessage `json:"result,omitempty"`
}

// Answer builds an answer that carries a payload.
func Answer(id string, payload any) (QueryResult, error) {
	if err := bounded("query id", id, MaxQueryID); err != nil {
		return QueryResult{}, err
	}
	data, err := json.Marshal(payload)
	if err != nil {
		return QueryResult{}, fmt.Errorf("encode the answer to %s: %w", id, err)
	}
	return QueryResult{ID: id, Result: data}, nil
}

// Refuse builds an answer that carries a reason.
func Refuse(id string, cause error) (QueryResult, error) {
	if err := bounded("query id", id, MaxQueryID); err != nil {
		return QueryResult{}, err
	}
	if cause == nil {
		return QueryResult{}, errors.New("refusing a question needs a reason")
	}
	reason := cause.Error()
	if len(reason) > MaxQueryError {
		reason = reason[:MaxQueryError]
	}
	return QueryResult{ID: id, Error: reason}, nil
}

// Into decodes an answer's payload, or reports the reason it has none.
func (r QueryResult) Into(out any) error {
	if strings.TrimSpace(r.Error) != "" {
		return errors.New(r.Error)
	}
	if len(r.Result) == 0 {
		return fmt.Errorf("the answer to %s carries neither a result nor a reason", r.ID)
	}
	if err := json.Unmarshal(r.Result, out); err != nil {
		return fmt.Errorf("decode the answer to %s: %w", r.ID, err)
	}
	return nil
}

func (q Query) Validate() error {
	if err := bounded("query id", q.ID, MaxQueryID); err != nil {
		return err
	}
	if err := bounded("query method", q.Method, MaxMethod); err != nil {
		return err
	}
	if len(q.Params) > MaxQueryParams {
		return fmt.Errorf("query params exceeds %d bytes", MaxQueryParams)
	}
	return nil
}

func (r QueryResult) Validate() error {
	if err := bounded("query id", r.ID, MaxQueryID); err != nil {
		return err
	}
	if len(r.Error) > MaxQueryError {
		return fmt.Errorf("query error exceeds %d bytes", MaxQueryError)
	}
	return nil
}

// ListDirsParams asks what directories are inside a path.
type ListDirsParams struct {
	Path string `json:"path,omitempty"`
}

// ListDirsResult is one directory listing.
type ListDirsResult struct {
	// Path is the directory that was listed, as it was walked: a path through a link is reported the way the person got there, not the way the...
	Path string `json:"path"`
	// Parent is what "up" means from here, or empty at a root: the boundary is visible rather than an error.
	Parent string `json:"parent,omitempty"`
	// Roots is where this machine works.
	Roots []string `json:"roots,omitempty"`
	// Entries are the directories inside Path, by name.
	Entries []string `json:"entries,omitempty"`
	// Truncated reports that Entries stopped at MaxDirEntries.
	Truncated bool `json:"truncated,omitempty"`
}

// Validate holds the rule Executor.allowedCwd states for a dispatch: the Hub speaks in paths on the machine it is talking to, so a relative path is not a question this protocol accepts.
func (p ListDirsParams) Validate() error {
	return directory("path", p.Path, false)
}

func argument(field, value string) error {
	if strings.HasPrefix(value, "-") {
		return fmt.Errorf("%s %q starts with a dash, which git would read as an option", field, value)
	}
	if strings.ContainsAny(value, "\x00\n\r") {
		return fmt.Errorf("%s %q contains a control character", field, value)
	}
	return nil
}

// RepoBranchesParams asks which branches one repository has.
type RepoBranchesParams struct {
	Repo string `json:"repo"`
}

// RepoBranchesResult is one repository's branches.
type RepoBranchesResult struct {
	// CloneURL is the repository spelled as a remote this machine will fetch.
	CloneURL string `json:"clone_url"`
	// DefaultBranch is where a session starts when nobody picks one, or empty when the machine could not tell.
	DefaultBranch string `json:"default_branch,omitempty"`
	// Branches are the branch names the remote reports, sorted.
	Branches []string `json:"branches,omitempty"`
	// Truncated reports that Branches stopped at MaxBranches.
	Truncated bool `json:"truncated,omitempty"`
}

// RepoPrepareParams asks a machine to make one repository available on itself.
type RepoPrepareParams struct {
	Repo   string `json:"repo"`
	Branch string `json:"branch,omitempty"`
}

// RepoPrepareResult is where a repository now is on one machine.
type RepoPrepareResult struct {
	// Path is an absolute path inside this machine's roots, ready to be handed back as a task's working directory.
	Path string `json:"path"`
	// Branch is what is checked out there now, which is not always what was asked for: no branch named means the remote's default.
	Branch string `json:"branch,omitempty"`
	// Cloned reports whether this call is what put it there, as opposed to finding it already present.
	Cloned bool `json:"cloned,omitempty"`
}

// GitBranchesParams asks about one directory on the machine.
type GitBranchesParams struct {
	Path string `json:"path"`
}

// GitBranch is one local branch, in the shape the console already draws: the answer a local read gives and the answer a machine gives have to...
type GitBranch struct {
	Name    string `json:"name"`
	Current bool   `json:"current"`
}

// GitBranchesResult is one directory's branches.
type GitBranchesResult struct {
	// Cwd is the directory that was read, as this machine resolved it.
	Cwd string `json:"cwd"`
	// IsGit is false for a directory that is not a checkout, which is not an error: most directories are not, and the person who picked this one...
	IsGit bool `json:"is_git"`
	// Current is the checked-out branch, empty when detached or unknown.
	Current  string      `json:"current,omitempty"`
	Detached bool        `json:"detached,omitempty"`
	Dirty    bool        `json:"dirty,omitempty"`
	Branches []GitBranch `json:"branches"`
	// Reason says why the answer is what it is, in this machine's words.
	Reason string `json:"reason,omitempty"`
}

// GitCheckoutParams asks a machine to switch one of its own checkouts.
type GitCheckoutParams struct {
	Path   string `json:"path"`
	Branch string `json:"branch"`
}

// GitCheckoutResult is where that directory stands after the switch, in gitCheckoutResponse's shape for the same reason GitBranchesResult is...
type GitCheckoutResult struct {
	Cwd string `json:"cwd"`
	// Current is what is checked out there now.
	Current string `json:"current"`
}

func (p GitBranchesParams) Validate() error {
	return directory("path", p.Path, true)
}

// GitBranchCreateParams names the checkout and the branch to start in it.
type GitBranchCreateParams struct {
	Path string `json:"path"`
	// Branch is the new branch's name.
	Branch string `json:"branch"`
}

// GitBranchCreateResult is the branch that directory is on afterwards.
type GitBranchCreateResult struct {
	Cwd     string `json:"cwd"`
	Current string `json:"current"`
}

func (p GitCheckoutParams) Validate() error {
	if err := directory("path", p.Path, true); err != nil {
		return err
	}
	branch := strings.TrimSpace(p.Branch)
	if err := bounded("branch", branch, MaxBranch); err != nil {
		return err
	}
	if branch == "" {
		return fmt.Errorf("branch is required")
	}
	return argument("branch", branch)
}

// WorkspaceChange is one changed file, as it crosses the wire.
type WorkspaceChange struct {
	Path      string `json:"path"`
	OldPath   string `json:"old_path,omitempty"`
	Status    string `json:"status"` // added|modified|deleted|renamed|binary
	Additions int    `json:"additions,omitempty"`
	Deletions int    `json:"deletions,omitempty"`
	Binary    bool   `json:"binary,omitempty"`
}

// WorkspaceTreeEntry is one name in a listing, as it crosses the wire.
type WorkspaceTreeEntry struct {
	Name string `json:"name"`
	Type string `json:"type"`
	Size int64  `json:"size,omitempty"`
}

// WorkspaceChangesParams names the directory whose changes are asked about.
type WorkspaceChangesParams struct {
	Path string `json:"path"`
}

// WorkspaceChangesResult is what changed in one directory.
type WorkspaceChangesResult struct {
	// Path is the directory that was read, as this machine resolved it.
	Path string `json:"path"`
	// Changes is empty for a clean checkout, which is an answer and not an error: a session that has not changed anything yet is the normal state...
	Changes []WorkspaceChange `json:"changes"`
	// Truncated reports that Changes stopped at MaxWorkspaceChanges.
	Truncated bool `json:"truncated,omitempty"`
}

// WorkspaceTreeParams names one directory of a workspace.
type WorkspaceTreeParams struct {
	// Path is the workspace directory itself — the checkout, not the subdirectory being listed.
	Path string `json:"path"`
	// Dir is the subdirectory to list, relative to Path. Empty means Path.
	Dir string `json:"dir,omitempty"`
}

// WorkspaceTreeResult is one level of a workspace directory.
type WorkspaceTreeResult struct {
	Path      string               `json:"path"`
	Dir       string               `json:"dir,omitempty"`
	Entries   []WorkspaceTreeEntry `json:"entries"`
	Truncated bool                 `json:"truncated,omitempty"`
}

// WorkspaceFileParams names one file in a workspace.
type WorkspaceFileParams struct {
	// Path is the workspace directory, as in WorkspaceTreeParams.
	Path string `json:"path"`
	// File is the file to read, relative to Path.
	File string `json:"file"`
}

// WorkspaceFileResult is one file's text.
type WorkspaceFileResult struct {
	Path string `json:"path"`
	File string `json:"file"`
	// Size is the file's size on disk, which is larger than Content when Truncated says so.
	Size    int64  `json:"size"`
	Content string `json:"content"`
	// Truncated reports that the file was longer than MaxWorkspaceFile and the answer carries its beginning.
	Truncated bool `json:"truncated,omitempty"`
}

// WorkspaceFilesParams asks which files in a workspace match a few characters.
type WorkspaceFilesParams struct {
	// Path is the workspace directory itself, as in WorkspaceTreeParams.
	Path string `json:"path"`
	// Query is matched case-insensitively against the whole path.
	Query string `json:"query"`
	// Limit is how many names to answer with; zero means the machine's default.
	Limit int `json:"limit,omitempty"`
}

// WorkspaceFilesResult is one search's answer, best matches first.
type WorkspaceFilesResult struct {
	Path string `json:"path"`
	// Files is never nil: a selector reads it as a list, and a repository with no match has an empty one.
	Files []string `json:"files"`
	// Truncated reports that more files matched than fitted in Limit.
	Truncated bool `json:"truncated,omitempty"`
}

// WorkspaceGitParams names one directory whose git is asked about.
type WorkspaceGitParams struct {
	Path string `json:"path"`
}

// WorkspaceGitResult is one directory's git, in the shape the workspace layer reads it (workspace.GitFacts).
type WorkspaceGitResult struct {
	// Path is the directory that was read, as this machine resolved it.
	Path string `json:"path"`
	// IsGit is false for a directory that is not a checkout.
	IsGit bool `json:"is_git"`
	// Repo is the canonical origin remote — host/owner/name, no transport, no credentials — or empty for a checkout with no origin.
	Repo string `json:"repo,omitempty"`
	// Branch is what is checked out, empty when detached or unknown.
	Branch string `json:"branch,omitempty"`
	// DefaultBranch is the branch origin's HEAD names, as this checkout recorded it, or empty when it cannot be told offline.
	DefaultBranch string `json:"default_branch,omitempty"`
	// Detached reports a HEAD that is not on a branch.
	Detached bool `json:"detached,omitempty"`
	// Dirty reports uncommitted work.
	Dirty bool `json:"dirty,omitempty"`
	// Upstream is the tracking branch of Branch, empty when it tracks nothing.
	Upstream string `json:"upstream,omitempty"`
	// HeadOID is the commit HEAD points at.
	HeadOID string `json:"head_oid,omitempty"`
	// Reason says why the answer is what it is, in this machine's words, when git itself could not be read.
	Reason string `json:"reason,omitempty"`
}

func (p WorkspaceChangesParams) Validate() error {
	return directory("path", p.Path, true)
}

// PRObserveParams names the checkout whose branch is asked about.
type PRObserveParams struct {
	Path string `json:"path"`
}

// PRObserveResult is what one machine says about one checkout's pull request.
type PRObserveResult struct {
	// Path is the directory that was read, as this machine resolved it.
	Path string `json:"path"`
	// Repo is the canonical origin remote, empty when the checkout has none this machine can name.
	Repo string `json:"repo,omitempty"`
	// Branch is the branch that was observed, empty for a detached HEAD.
	Branch string `json:"branch,omitempty"`
	// Observed reports that the pull request was actually read.
	Observed bool `json:"observed,omitempty"`
	// Source is how it was read: "gh" with this machine's credentials, or "anonymous" without any.
	Source string `json:"source,omitempty"`
	// Number is the pull request's number, zero when this branch has none.
	Number int    `json:"number,omitempty"`
	URL    string `json:"url,omitempty"`
	Title  string `json:"title,omitempty"`
	// State is open, closed, or merged.
	State      string `json:"state,omitempty"`
	Draft      bool   `json:"draft,omitempty"`
	BaseBranch string `json:"base_branch,omitempty"`
	HeadOID    string `json:"head_oid,omitempty"`
	CIState    string `json:"ci_state,omitempty"`
	// CISummary is the check counts, as JSON, in the shape the Hub stores.
	CISummary string `json:"ci_summary,omitempty"`
	// Reviews is the JSON array of {author, state, body} the machine read, oldest first.
	Reviews string `json:"reviews,omitempty"`
	// Reason says why there is no observation, in this machine's words: no checkout here, no origin remote, no branch, or the read itself failed.
	Reason string `json:"reason,omitempty"`
}

func (p PRObserveParams) Validate() error {
	return directory("path", p.Path, true)
}

func (p GitBranchCreateParams) Validate() error {
	if err := directory("path", p.Path, true); err != nil {
		return err
	}
	branch := strings.TrimSpace(p.Branch)
	if err := bounded("branch", branch, MaxBranch); err != nil {
		return err
	}
	return argument("branch", branch)
}

func (p PRPublishParams) Validate() error {
	if err := directory("path", p.Path, true); err != nil {
		return err
	}
	return ValidatePRWords(p.Title, p.Body)
}

// ValidatePRWords checks the words a publish carries.
func ValidatePRWords(title, body string) error {
	title = strings.TrimSpace(title)
	if title == "" {
		return errors.New("a publish needs a title for its pull request")
	}
	// A title is one line, and GitHub collapses a newline in one when it arrives,
	// so a title that has one is a drafting mistake from the asking side.
	if err := chars("title", title, MaxPRTitle); err != nil {
		return err
	}
	if strings.ContainsAny(title, "\x00\n\r") {
		return errors.New("title contains a control character, and a title is one line")
	}
	return optional("body", body, MaxPRBody)
}

// PRPublishParams names the checkout to publish and the words for the pull request.
type PRPublishParams struct {
	Path string `json:"path"`
	// Title and Body are the asker's words, carried to `gh pr create` as given.
	Title string `json:"title,omitempty"`
	Body  string `json:"body,omitempty"`
}

// PRPublishResult is the pull request that now exists, and what it was made from.
type PRPublishResult struct {
	Path string `json:"path"`
	// Repo is the canonical origin remote, without any credential that was in it.
	Repo string `json:"repo,omitempty"`
	// Branch is the branch that was pushed.
	Branch string `json:"branch,omitempty"`
	// Number and URL are the pull request.
	Number int    `json:"number,omitempty"`
	URL    string `json:"url,omitempty"`
	// HeadOID is the commit that was pushed, so the Hub can record what the pull request was opened at rather than reading it back.
	HeadOID string `json:"head_oid,omitempty"`
	// Blocked names why nothing was published, and nothing was pushed when it is set.
	Blocked string `json:"blocked,omitempty"`
	// Reason is the machine's own sentence: why it will not publish, or why the pull request is not there even though the branch is (see Pushed).
	Reason string `json:"reason,omitempty"`
	// Pushed reports that the branch is on the remote.
	Pushed bool `json:"pushed,omitempty"`
}

func (p WorkspaceGitParams) Validate() error {
	return directory("path", p.Path, true)
}

func (p WorkspaceTreeParams) Validate() error {
	if err := directory("path", p.Path, true); err != nil {
		return err
	}
	// The subdirectory is optional: no subdirectory is the workspace root, which
	// is the first thing a browser shows and therefore the commonest question.
	return relative("dir", p.Dir, false)
}

func (p WorkspaceFileParams) Validate() error {
	if err := directory("path", p.Path, true); err != nil {
		return err
	}
	return relative("file", p.File, true)
}

func (p WorkspaceFilesParams) Validate() error {
	if err := directory("path", p.Path, true); err != nil {
		return err
	}
	query := strings.TrimSpace(p.Query)
	if query == "" {
		// A listing of the whole repository is a different question, and one
		// whose answer a menu could not use.
		return fmt.Errorf("query is required")
	}
	if err := optional("query", query, MaxFileQuery); err != nil {
		return err
	}
	if strings.ContainsAny(query, "\x00\n\r") {
		return fmt.Errorf("query %q contains a control character", query)
	}
	if p.Limit < 0 || p.Limit > MaxWorkspaceFiles {
		return fmt.Errorf("limit must be between 0 and %d", MaxWorkspaceFiles)
	}
	return nil
}

func relative(field, value string, required bool) error {
	value = strings.TrimSpace(value)
	if err := optional(field, value, MaxCwd); err != nil {
		return err
	}
	if value == "" {
		if required {
			return fmt.Errorf("%s is required", field)
		}
		return nil
	}
	if strings.ContainsAny(value, "\x00\n\r") {
		return fmt.Errorf("%s %q contains a control character", field, value)
	}
	if isAbsNodePath(value) {
		return fmt.Errorf("%s %q is absolute, and names something inside the directory being asked about", field, value)
	}
	clean := path.Clean(filepath.ToSlash(value))
	if clean == ".." || strings.HasPrefix(clean, "../") {
		return fmt.Errorf("%s %q leaves the directory being asked about", field, value)
	}
	return nil
}

func directory(field, path string, required bool) error {
	path = strings.TrimSpace(path)
	if len(path) > MaxCwd {
		return fmt.Errorf("%s exceeds %d bytes", field, MaxCwd)
	}
	if path == "" {
		if required {
			return fmt.Errorf("%s is required", field)
		}
		return nil
	}
	if !isAbsNodePath(path) {
		return fmt.Errorf("%s %q is not absolute", field, path)
	}
	return nil
}

func (p RepoBranchesParams) Validate() error {
	if _, err := repoName(p.Repo); err != nil {
		return err
	}
	return nil
}

func (p RepoPrepareParams) Validate() error {
	if _, err := repoName(p.Repo); err != nil {
		return err
	}
	branch := strings.TrimSpace(p.Branch)
	if err := optional("branch", branch, MaxBranch); err != nil {
		return err
	}
	return argument("branch", branch)
}

// repoName reads a repository out of a question, or says why it cannot be one.
func repoName(repo string) (string, error) {
	repo = strings.TrimSpace(repo)
	if err := bounded("repo", repo, MaxRepo); err != nil {
		return "", err
	}
	if err := argument("repo", repo); err != nil {
		return "", err
	}
	return repo, nil
}

// AgentSessionsParams asks what sessions one machine has, or one provider's on it.
type AgentSessionsParams struct {
	Agent string `json:"agent,omitempty"`
	// Limit is per provider, not in total: how many sessions one catalog is asked for.
	Limit int `json:"limit,omitempty"`
}

// AgentSession is one session, as it crosses the wire.
type AgentSession struct {
	AgentID       string   `json:"agent_id"`
	ExternalRef   string   `json:"external_ref"`
	SourceURI     string   `json:"source_uri,omitempty"`
	Title         string   `json:"title,omitempty"`
	Cwd           string   `json:"cwd,omitempty"`
	Status        string   `json:"status,omitempty"`
	Capabilities  []string `json:"capabilities,omitempty"`
	SourceCursor  string   `json:"source_cursor,omitempty"`
	ContentDigest string   `json:"content_digest,omitempty"`
	CreatedAt     int64    `json:"created_at,omitempty"`
	UpdatedAt     int64    `json:"updated_at,omitempty"`
}

// AgentSessionsResult is one machine's sessions.
type AgentSessionsResult struct {
	// Sessions is never nil: a console reading this reads it as a list, and a machine with no sessions has an empty one rather than a missing one.
	Sessions []AgentSession `json:"sessions"`
	// Errors is per provider, in the machine's own words.
	Errors map[string]string `json:"errors,omitempty"`
	// Truncated reports that the listing stopped at MaxAgentSessions across all providers, or that it reached the frame's budget.
	Truncated bool `json:"truncated,omitempty"`
}

func (p AgentSessionsParams) Validate() error {
	agentID := strings.TrimSpace(p.Agent)
	if agentID != "" {
		if err := bounded("agent", agentID, MaxAgentID); err != nil {
			return err
		}
	}
	if p.Limit < 0 {
		return errors.New("limit must not be negative")
	}
	if p.Limit > MaxAgentQuery {
		return fmt.Errorf("limit exceeds %d", MaxAgentQuery)
	}
	return nil
}

// AgentHistoryParams asks for one page of one session's transcript.
type AgentHistoryParams struct {
	Agent string `json:"agent"`
	// Ref names the session on the machine being asked, in that machine's own namespace.
	Ref    string `json:"ref"`
	Cursor string `json:"cursor,omitempty"`
	// Before asks for the page immediately older than that cursor.
	Before string `json:"before,omitempty"`
	// Tail asks for the newest page, with no cursor at all: the page a reader sees when a long transcript opens at what happened last.
	Tail  bool `json:"tail,omitempty"`
	Limit int  `json:"limit,omitempty"`
	// SourceURI is where this Hub's row says the session lives.
	SourceURI string `json:"source_uri,omitempty"`
}

// AgentHistoryItem is one message, as it crosses the wire.
type AgentHistoryItem struct {
	MessageID string `json:"message_id,omitempty"`
	// Kind is the provider's own classification of the item, empty when it has none.
	Kind     string `json:"kind,omitempty"`
	Role     string `json:"role,omitempty"`
	ToolName string `json:"tool_name,omitempty"`
	Text     string `json:"text,omitempty"`
	// OccurredAt is milliseconds since the epoch, zero when the provider does not record one.
	OccurredAt int64  `json:"occurred_at,omitempty"`
	SourceRev  string `json:"source_rev,omitempty"`
	// Truncated reports that this message was longer than MaxAgentHistoryText and the answer carries its beginning.
	Truncated bool `json:"truncated,omitempty"`
}

// AgentHistoryResult is one page of one session's transcript.
type AgentHistoryResult struct {
	Items []AgentHistoryItem `json:"items"`
	// NextCursor is the provider's own continuation token, empty at the end of the transcript.
	NextCursor string `json:"next_cursor,omitempty"`
	// PrevCursor is the position of the first item in this page: asking with it as Before yields the messages immediately older.
	PrevCursor string `json:"prev_cursor,omitempty"`
	// SourceRev is the provider's revision for what was read, so a caller can tell a transcript that changed from one that did not.
	SourceRev string `json:"source_rev,omitempty"`
	// Truncated reports that this machine's own frame budget cut the page, so the empty NextCursor above means "the reader has reached the end of what this machine can send", not "this is the end of the transcript".
	Truncated bool `json:"truncated,omitempty"`
}

func (p AgentHistoryParams) Validate() error {
	if err := bounded("agent", strings.TrimSpace(p.Agent), MaxAgentID); err != nil {
		return err
	}
	if err := bounded("ref", strings.TrimSpace(p.Ref), MaxSessionRef); err != nil {
		return err
	}
	if err := optional("cursor", p.Cursor, MaxAgentHistoryCursor); err != nil {
		return err
	}
	if err := optional("before", p.Before, MaxAgentHistoryCursor); err != nil {
		return err
	}
	if err := optional("source_uri", p.SourceURI, MaxAgentHistorySource); err != nil {
		return err
	}
	if p.Tail && (strings.TrimSpace(p.Cursor) != "" || strings.TrimSpace(p.Before) != "") {
		return errors.New("tail cannot be combined with a cursor")
	}
	if strings.TrimSpace(p.Cursor) != "" && strings.TrimSpace(p.Before) != "" {
		return errors.New("cursor and before are mutually exclusive")
	}
	if p.Limit < 0 {
		return errors.New("limit must not be negative")
	}
	if p.Limit > MaxAgentHistoryItems {
		return fmt.Errorf("limit exceeds %d", MaxAgentHistoryItems)
	}
	return nil
}
