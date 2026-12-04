package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	_ "modernc.org/sqlite"
)

// ErrNotFound is returned when a row does not exist.
var ErrNotFound = errors.New("not found")

// ErrTaskCanceled is returned by a guarded write that refused to touch a task because the user had canceled it.
var ErrTaskCanceled = errors.New("task is canceled")

// canceledStatus is the task status a guarded write refuses. It is spelled out
// here rather than taken from the task package, which imports this one.
const canceledStatus = "canceled"

// Store is the SQLite persistence layer.
type Store struct {
	db *sql.DB
}

// Open opens (or creates) the database at path and applies pending migrations.
func Open(path string) (*Store, error) {
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, fmt.Errorf("create data dir: %w", err)
	}

	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, fmt.Errorf("open sqlite: %w", err)
	}
	// SQLite allows one writer; serialize via a single connection.
	db.SetMaxOpenConns(1)
	// Single-writer friendly settings for a local daemon.
	if _, err := db.Exec(`PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;`); err != nil {
		_ = db.Close()
		return nil, fmt.Errorf("pragma: %w", err)
	}

	s := &Store{db: db}
	if err := s.migrate(); err != nil {
		_ = db.Close()
		return nil, err
	}
	if err := s.prepareTranscriptIndex(context.Background()); err != nil {
		_ = db.Close()
		return nil, err
	}
	return s, nil
}

// Close closes the underlying database.
func (s *Store) Close() error {
	if s == nil || s.db == nil {
		return nil
	}
	return s.db.Close()
}

// DB returns the underlying *sql.DB (for tests / later packages).
func (s *Store) DB() *sql.DB { return s.db }

// Task is a row in the tasks table.
type Task struct {
	ID         string  `json:"id"`
	Title      string  `json:"title"`
	Agent      string  `json:"agent"`
	Cwd        string  `json:"cwd"`
	Prompt     string  `json:"prompt"`
	Model      *string `json:"model,omitempty"`
	SessionRef *string `json:"session_ref,omitempty"`
	// SessionRefDeviceID names the machine whose agent produced SessionRef.
	SessionRefDeviceID *string  `json:"session_ref_device_id,omitempty"`
	PermissionMode     string   `json:"permission_mode,omitempty"`
	Status             string   `json:"status"`
	ExitCode           *int     `json:"exit_code,omitempty"`
	TokensIn           int      `json:"tokens_in"`
	TokensOut          int      `json:"tokens_out"`
	CostUSD            *float64 `json:"cost_usd,omitempty"`
	CreatedAt          int64    `json:"created_at"`
	StartedAt          *int64   `json:"started_at,omitempty"`
	FinishedAt         *int64   `json:"finished_at,omitempty"`

	// Workspace isolation (ADR 0005). Cwd remains user-selected project path.
	WorkspaceMode       string `json:"workspace_mode"`
	WorkspaceSourceRoot string `json:"workspace_source_root,omitempty"`
	WorkspaceRoot       string `json:"workspace_root,omitempty"`
	ExecutionCwd        string `json:"execution_cwd,omitempty"`
	WorkspaceScope      string `json:"workspace_scope,omitempty"`
	WorkspaceBaseOID    string `json:"workspace_base_oid,omitempty"`
	// WorkspaceBranch is the git branch this task's work is on.
	WorkspaceBranch string `json:"workspace_branch,omitempty"`
	// WorkspaceRepo is the repository this task's work is in, canonical and without credentials ("github.com/owner/name"), as the machine that has the files reported it.
	WorkspaceRepo      string `json:"workspace_repo,omitempty"`
	WorkspacePolicy    string `json:"workspace_policy,omitempty"`
	CurrentWorkspaceID string `json:"current_workspace_id,omitempty"`
	EventEpoch         int64  `json:"event_epoch"`

	// Optional project association (ADR 0008). Empty = not linked.
	ProjectID string `json:"project_id,omitempty"`

	// Optional routine association (ADR 0011). Empty = interactive task.
	RoutineID         string `json:"routine_id,omitempty"`
	RoutineNoteworthy bool   `json:"routine_noteworthy"`
	RoutineTLDR       string `json:"routine_tldr,omitempty"`
	RoutineUnread     bool   `json:"routine_unread"`

	// ArchivedAt is when this conversation was put away; 0 means it is in the list.
	ArchivedAt int64 `json:"archived_at,omitempty"`

	// Optional dispatch selection for auto model routing.
	Dispatch json.RawMessage `json:"dispatch,omitempty"`

	// ExecutingDeviceID is the machine that runs this task's turns.
	ExecutingDeviceID string `json:"executing_device_id,omitempty"`

	// WorkspaceAnchorID is the portable identity of this task's workspace: which repository, and where inside it.
	WorkspaceAnchorID string `json:"workspace_anchor_id,omitempty"`

	// HubSeq is the task's position in the global sync cursor.
	HubSeq *int64 `json:"hub_seq,omitempty"`

	// OwnerUserID is the account that created this task, and the key account isolation reads.
	OwnerUserID string `json:"owner_user_id,omitempty"`
}

// EffectiveCwd returns the path adapters and workspace file APIs should use.
func (t Task) EffectiveCwd() string {
	if strings.TrimSpace(t.ExecutionCwd) != "" {
		return t.ExecutionCwd
	}
	return t.Cwd
}

// Event is a row in the events table (append-only).
type Event struct {
	TaskID     string          `json:"task_id"`
	EventEpoch int64           `json:"event_epoch"`
	Seq        int             `json:"seq"`
	TS         int64           `json:"ts"`
	Type       string          `json:"type"`
	Payload    json.RawMessage `json:"payload"`
}

const (
	// CacheStatusReported means the provider explicitly supplied cache token data.
	CacheStatusReported = "reported"
	// CacheStatusUnknown means the provider response did not establish cache state.
	CacheStatusUnknown = "unknown"
	// CacheStatusUnsupported means the provider cannot report cache token data.
	CacheStatusUnsupported = "unsupported"
	// CacheStatusMixed means an aggregate contains more than one cache status.
	CacheStatusMixed = "mixed"
)

const (
	// InputSemanticsTotalIncludesCache means input_tokens includes cache reads.
	InputSemanticsTotalIncludesCache = "total_includes_cache"
	// InputSemanticsUncachedOnly means input_tokens excludes cache reads/writes.
	InputSemanticsUncachedOnly = "uncached_only"
	// InputSemanticsUnknown means the adapter could not establish input semantics.
	InputSemanticsUnknown = "unknown"
)

const (
	// CostSourceProvider is a provider-reported cost.
	CostSourceProvider = "provider"
	// CostSourcePriceTable is a local price-table estimate.
	CostSourcePriceTable = "price_table"
	// CostSourceUnknown means cost was not available.
	CostSourceUnknown = "unknown"
)

// UsageRecord is one provider or agent usage observation keyed to its task event.
type UsageRecord struct {
	TaskID                string   `json:"task_id"`
	EventEpoch            int64    `json:"event_epoch"`
	EventSeq              int      `json:"event_seq"`
	OccurredAt            int64    `json:"occurred_at"`
	Agent                 string   `json:"agent"`
	Provider              *string  `json:"provider,omitempty"`
	Model                 *string  `json:"model,omitempty"`
	InputTokens           *int     `json:"input_tokens,omitempty"`
	OutputTokens          *int     `json:"output_tokens,omitempty"`
	ReasoningOutputTokens *int     `json:"reasoning_output_tokens,omitempty"`
	CacheReadTokens       *int     `json:"cache_read_tokens,omitempty"`
	CacheWriteTokens      *int     `json:"cache_write_tokens,omitempty"`
	CostUSD               *float64 `json:"cost_usd,omitempty"`
	CostSource            string   `json:"cost_source"`
	CacheStatus           string   `json:"cache_status"`
	InputSemantics        string   `json:"input_semantics"`
}

func (r UsageRecord) validate() error {
	if strings.TrimSpace(r.TaskID) == "" {
		return fmt.Errorf("usage record task_id is required")
	}
	if r.EventSeq < 1 {
		return fmt.Errorf("usage record event_seq must be >= 1")
	}
	if r.OccurredAt <= 0 {
		return fmt.Errorf("usage record occurred_at must be > 0")
	}
	if strings.TrimSpace(r.Agent) == "" {
		return fmt.Errorf("usage record agent is required")
	}
	for _, field := range []struct {
		name  string
		value *int
	}{
		{"input_tokens", r.InputTokens},
		{"output_tokens", r.OutputTokens},
		{"reasoning_output_tokens", r.ReasoningOutputTokens},
		{"cache_read_tokens", r.CacheReadTokens},
		{"cache_write_tokens", r.CacheWriteTokens},
	} {
		if field.value != nil && *field.value < 0 {
			return fmt.Errorf("usage record %s must be >= 0", field.name)
		}
	}
	if r.CostUSD != nil && *r.CostUSD < 0 {
		return fmt.Errorf("usage record cost_usd must be >= 0")
	}
	if !validUsageEnum(r.CostSource, CostSourceProvider, CostSourcePriceTable, CostSourceUnknown) {
		return fmt.Errorf("invalid usage record cost_source %q", r.CostSource)
	}
	if !validUsageEnum(r.CacheStatus, CacheStatusReported, CacheStatusUnknown, CacheStatusUnsupported) {
		return fmt.Errorf("invalid usage record cache_status %q", r.CacheStatus)
	}
	if !validUsageEnum(r.InputSemantics, InputSemanticsTotalIncludesCache, InputSemanticsUncachedOnly, InputSemanticsUnknown) {
		return fmt.Errorf("invalid usage record input_semantics %q", r.InputSemantics)
	}
	return nil
}

func validUsageEnum(value string, values ...string) bool {
	for _, candidate := range values {
		if value == candidate {
			return true
		}
	}
	return false
}

// ListTasksOpts filters for ListTasks.
type ListTasksOpts struct {
	Status    string // empty = all
	Limit     int    // 0 = default 50
	Before    string // ULID cursor: only tasks with id < before
	ProjectID string // empty = all; filter by project
	// OrderByActivity sorts by the newest finished_at, started_at, or created_at value first.
	OrderByActivity bool
	// Query is a case-insensitive substring match on title, prompt, cwd, agent, id.
	Query string
	// RoutineID filters tasks spawned by a routine.
	RoutineID string
	// RoutineUnreadOnly keeps only unread routine runs (implies routine runs).
	RoutineUnreadOnly bool
	// Summary is only for a routine-run feed.
	Summary bool
	// Scope is what the caller is allowed to see.
	Scope TaskScope
	// Archived selects which side of the archive the list is asking for.
	Archived ArchivedFilter
}

// ArchivedFilter selects which side of the archive a list returns.
type ArchivedFilter int

const (
	// ArchivedAny keeps archived and live rows; the zero value, for callers that reconcile state rather than show a list.
	ArchivedAny ArchivedFilter = iota
	// ArchivedExclude is the conversation list: what is still filed.
	ArchivedExclude
	// ArchivedOnly is the archive view: what was put away, so it can be restored.
	ArchivedOnly
)

// HasActiveTasks reports whether any task requires the daemon to remain available.
func (s *Store) HasActiveTasks(ctx context.Context) (bool, error) {
	var found int
	err := s.db.QueryRowContext(ctx, `
		SELECT EXISTS(
			SELECT 1 FROM tasks
			WHERE status IN (?, ?, ?, ?, ?)
		)`,
		"queued", "running", "waiting_approval", "waiting_input", "retrying",
	).Scan(&found)
	return found == 1, err
}

func scanTask(scanner rowScanner) (Task, error) {
	var t Task
	var model, sessionRef, sessionRefDevice sql.NullString
	var exitCode sql.NullInt64
	var costUSD sql.NullFloat64
	var startedAt, finishedAt sql.NullInt64
	var permissionMode sql.NullString
	var workspaceMode, sourceRoot, workspaceRoot, executionCwd sql.NullString
	var workspaceScope, baseOID, branch, repo sql.NullString
	var projectID sql.NullString
	var routineID sql.NullString
	var routineNoteworthy, routineUnread int
	var routineTLDR sql.NullString
	var dispatch sql.NullString
	var executingDevice sql.NullString
	var anchorID sql.NullString
	var ownerUserID sql.NullString
	if err := scanner.Scan(
		&t.ID, &t.Title, &t.Agent, &t.Cwd, &t.Prompt,
		&model, &sessionRef, &sessionRefDevice, &permissionMode, &t.Status,
		&exitCode, &t.TokensIn, &t.TokensOut, &costUSD,
		&t.CreatedAt, &startedAt, &finishedAt,
		&workspaceMode, &sourceRoot, &workspaceRoot, &executionCwd,
		&workspaceScope, &baseOID, &branch, &repo, &projectID,
		&routineID, &routineNoteworthy, &routineTLDR, &routineUnread,
		&t.WorkspacePolicy, &t.CurrentWorkspaceID, &t.EventEpoch,
		&dispatch, &executingDevice, &anchorID, &t.HubSeq, &ownerUserID,
		&t.ArchivedAt,
	); err != nil {
		return Task{}, err
	}
	if permissionMode.Valid && permissionMode.String != "" {
		t.PermissionMode = permissionMode.String
	} else {
		t.PermissionMode = "default"
	}
	if workspaceMode.Valid && workspaceMode.String != "" {
		t.WorkspaceMode = workspaceMode.String
	} else {
		t.WorkspaceMode = "shared"
	}
	if sourceRoot.Valid {
		t.WorkspaceSourceRoot = sourceRoot.String
	}
	if workspaceRoot.Valid {
		t.WorkspaceRoot = workspaceRoot.String
	}
	if executionCwd.Valid {
		t.ExecutionCwd = executionCwd.String
	}
	if workspaceScope.Valid && workspaceScope.String != "" {
		t.WorkspaceScope = workspaceScope.String
	} else {
		t.WorkspaceScope = "."
	}
	if baseOID.Valid {
		t.WorkspaceBaseOID = baseOID.String
	}
	if branch.Valid {
		t.WorkspaceBranch = branch.String
	}
	if repo.Valid {
		t.WorkspaceRepo = repo.String
	}
	if projectID.Valid {
		t.ProjectID = projectID.String
	}
	if executingDevice.Valid {
		t.ExecutingDeviceID = executingDevice.String
	}
	if anchorID.Valid {
		t.WorkspaceAnchorID = anchorID.String
	}
	if routineID.Valid {
		t.RoutineID = routineID.String
	}
	t.RoutineNoteworthy = routineNoteworthy != 0
	if routineTLDR.Valid {
		t.RoutineTLDR = routineTLDR.String
	}
	t.RoutineUnread = routineUnread != 0
	if model.Valid {
		t.Model = &model.String
	}
	if sessionRef.Valid {
		t.SessionRef = &sessionRef.String
	}
	if sessionRefDevice.Valid {
		t.SessionRefDeviceID = &sessionRefDevice.String
	}
	if exitCode.Valid {
		v := int(exitCode.Int64)
		t.ExitCode = &v
	}
	if costUSD.Valid {
		t.CostUSD = &costUSD.Float64
	}
	if startedAt.Valid {
		t.StartedAt = &startedAt.Int64
	}
	if finishedAt.Valid {
		t.FinishedAt = &finishedAt.Int64
	}
	if dispatch.Valid && dispatch.String != "" {
		t.Dispatch = json.RawMessage(dispatch.String)
	}
	if ownerUserID.Valid {
		t.OwnerUserID = ownerUserID.String
	}
	return t, nil
}

const taskColumns = `id, title, agent, cwd, prompt, model, session_ref, session_ref_device_id, permission_mode, status, exit_code, tokens_in, tokens_out, cost_usd, created_at, started_at, finished_at, workspace_mode, workspace_source_root, workspace_root, execution_cwd, workspace_scope, workspace_base_oid, workspace_branch, workspace_repo, project_id, routine_id, routine_noteworthy, routine_tldr, routine_unread, workspace_policy, current_workspace_id, event_epoch, dispatch, executing_device_id, workspace_anchor_id, hub_seq, owner_user_id, archived_at`

// Feed cards link to the owning conversation for the full task. The summary
// column order must match taskColumns; omit text and dispatch, not ids or status.
const taskSummaryColumns = `id, title, agent, cwd, '' AS prompt, model, session_ref, session_ref_device_id, permission_mode, status, exit_code, tokens_in, tokens_out, cost_usd, created_at, started_at, finished_at, '' AS workspace_mode, workspace_source_root, workspace_root, execution_cwd, workspace_scope, workspace_base_oid, workspace_branch, workspace_repo, project_id, routine_id, routine_noteworthy, routine_tldr, routine_unread, workspace_policy, current_workspace_id, event_epoch, NULL AS dispatch, executing_device_id, workspace_anchor_id, hub_seq, owner_user_id, archived_at`

// escapeLike escapes \, %, and _ so user input is treated as a literal substring.
func escapeLike(s string) string {
	s = strings.ReplaceAll(s, `\`, `\\`)
	s = strings.ReplaceAll(s, `%`, `\%`)
	s = strings.ReplaceAll(s, `_`, `\_`)
	return s
}

// ListTasks returns tasks ordered by id descending (ULID ≈ time), or by recent activity when requested.
func (s *Store) ListTasks(ctx context.Context, opts ListTasksOpts) ([]Task, error) {
	limit := opts.Limit
	if limit <= 0 {
		limit = 50
	}
	if limit > 200 {
		limit = 200
	}

	columns := taskColumns
	if opts.Summary {
		columns = taskSummaryColumns
	}
	var b strings.Builder
	args := make([]any, 0, 4)
	b.WriteString(`SELECT ` + columns + ` FROM tasks WHERE 1=1`)
	scopeCond, scopeArgs := opts.Scope.predicate("")
	b.WriteString(` AND ` + scopeCond)
	args = append(args, scopeArgs...)
	switch opts.Archived {
	case ArchivedExclude:
		b.WriteString(` AND archived_at = 0`)
	case ArchivedOnly:
		b.WriteString(` AND archived_at > 0`)
	}
	if opts.Status != "" {
		b.WriteString(` AND status = ?`)
		args = append(args, opts.Status)
	}
	if opts.ProjectID != "" {
		b.WriteString(` AND project_id = ?`)
		args = append(args, opts.ProjectID)
	}
	if opts.RoutineUnreadOnly {
		b.WriteString(` AND routine_id IS NOT NULL AND routine_unread = 1`)
	} else if opts.RoutineID == "*" {
		b.WriteString(` AND routine_id IS NOT NULL`)
	} else if opts.RoutineID != "" {
		b.WriteString(` AND routine_id = ?`)
		args = append(args, opts.RoutineID)
	}
	if opts.Before != "" {
		b.WriteString(` AND id < ?`)
		args = append(args, opts.Before)
	}
	if q := strings.TrimSpace(opts.Query); q != "" {
		// Bound runaway queries from the UI search box.
		if len(q) > 200 {
			q = q[:200]
		}
		pat := "%" + escapeLike(q) + "%"
		b.WriteString(` AND (
			title LIKE ? ESCAPE '\' OR
			prompt LIKE ? ESCAPE '\' OR
			cwd LIKE ? ESCAPE '\' OR
			agent LIKE ? ESCAPE '\' OR
			id LIKE ? ESCAPE '\'
		)`)
		args = append(args, pat, pat, pat, pat, pat)
	}
	if opts.OrderByActivity {
		b.WriteString(` ORDER BY MAX(COALESCE(finished_at, 0), COALESCE(started_at, 0), created_at) DESC, id DESC LIMIT ?`)
	} else {
		b.WriteString(` ORDER BY id DESC LIMIT ?`)
	}
	args = append(args, limit)
	return queryAll(ctx, s.db, "list tasks", scanTask, b.String(), args...)
}

// TaskChangePage is one page of the global change feed: what a client asks for when it reconnects and wants everything it missed.
type TaskChangePage struct {
	// Tasks are the tasks whose rows changed after the cursor, oldest change first.
	Tasks   []Task   `json:"sessions"`
	Deleted []string `json:"deleted"`
	// NextCursor is the cursor to send back next time.
	NextCursor int64 `json:"next_cursor"`
	// HasMore reports that the page was cut short and the client should ask again.
	HasMore bool `json:"has_more"`
}

// ListTaskChangesSince returns every task change after the cursor, tasks and deletions merged into one chronological order so the cursor can...
func (s *Store) ListTaskChangesSince(ctx context.Context, since int64, limit int, scope TaskScope) (TaskChangePage, error) {
	if limit <= 0 {
		limit = 200
	}
	if limit > 500 {
		limit = 500
	}
	if since < 0 {
		since = 0
	}
	taskCond, taskArgs := scope.predicate("tasks")
	tombCond, tombArgs := scope.predicate("task_tombstones")
	args := append([]any{}, taskArgs...)
	args = append(args, since)
	args = append(args, tombArgs...)
	args = append(args, since, limit+1)
	// One extra row tells us whether the page was cut short.
	rows, err := s.db.QueryContext(ctx, `
		SELECT kind, ref, seq FROM (
			SELECT 'task' AS kind, id AS ref, hub_seq AS seq FROM tasks
				WHERE `+taskCond+` AND hub_seq > ?
			UNION ALL
			SELECT 'deleted' AS kind, task_id AS ref, hub_seq AS seq FROM task_tombstones
				WHERE `+tombCond+` AND hub_seq > ?
		)
		ORDER BY seq ASC
		LIMIT ?`, args...)
	if err != nil {
		return TaskChangePage{}, fmt.Errorf("list task changes: %w", err)
	}
	type change struct {
		kind string
		ref  string
		seq  int64
	}
	var changes []change
	for rows.Next() {
		var c change
		if err := rows.Scan(&c.kind, &c.ref, &c.seq); err != nil {
			rows.Close()
			return TaskChangePage{}, fmt.Errorf("scan task change: %w", err)
		}
		changes = append(changes, c)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return TaskChangePage{}, fmt.Errorf("iterate task changes: %w", err)
	}
	rows.Close()

	page := TaskChangePage{Tasks: []Task{}, Deleted: []string{}, NextCursor: since}
	if len(changes) > limit {
		page.HasMore = true
		changes = changes[:limit]
	}
	if len(changes) == 0 {
		return page, nil
	}
	ids := make([]string, 0, len(changes))
	for _, c := range changes {
		if c.kind == "task" {
			ids = append(ids, c.ref)
		} else {
			page.Deleted = append(page.Deleted, c.ref)
		}
	}
	if len(ids) > 0 {
		byID, err := s.tasksByID(ctx, ids)
		if err != nil {
			return TaskChangePage{}, err
		}
		for _, id := range ids {
			if t, ok := byID[id]; ok {
				page.Tasks = append(page.Tasks, t)
			}
		}
	}
	// The cursor is the last change in the feed, not the last task: a page that
	// ended on a deletion still moved forward.
	page.NextCursor = changes[len(changes)-1].seq
	return page, nil
}

// CurrentHubSeq returns the end of the change feed.
func (s *Store) CurrentHubSeq(ctx context.Context) (int64, error) {
	var maxSeq sql.NullInt64
	if err := s.db.QueryRowContext(ctx, `
		SELECT MAX(hub_seq) FROM (
			SELECT hub_seq FROM tasks
			UNION ALL
			SELECT hub_seq FROM task_tombstones
		)`).Scan(&maxSeq); err != nil {
		return 0, fmt.Errorf("current hub_seq: %w", err)
	}
	if !maxSeq.Valid {
		return 0, nil
	}
	return maxSeq.Int64, nil
}

// tasksByID loads the given tasks, keyed by id, in one query.
func (s *Store) tasksByID(ctx context.Context, ids []string) (map[string]Task, error) {
	args := make([]any, 0, len(ids))
	for _, id := range ids {
		args = append(args, id)
	}
	rows, err := s.db.QueryContext(ctx,
		`SELECT `+taskColumns+` FROM tasks WHERE id IN (`+placeholders(len(ids))+`)`, args...)
	if err != nil {
		return nil, fmt.Errorf("load changed tasks: %w", err)
	}
	defer rows.Close()
	out := make(map[string]Task, len(ids))
	for rows.Next() {
		t, err := scanTask(rows)
		if err != nil {
			return nil, fmt.Errorf("scan changed task: %w", err)
		}
		out[t.ID] = t
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

func placeholders(n int) string {
	if n <= 0 {
		return "NULL"
	}
	return strings.TrimSuffix(strings.Repeat("?,", n), ",")
}

// GetTask returns a single task by id.
func (s *Store) GetTask(ctx context.Context, id string) (Task, error) {
	return queryOne(ctx, s.db, "get task", scanTask, `SELECT `+taskColumns+` FROM tasks WHERE id = ?`, id)
}

// DeleteTask removes a task and all task-scoped rows (events, approvals, kin_messages, usage, checkpoints).
func (s *Store) DeleteTask(ctx context.Context, id string) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin delete task: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var owner sql.NullString
	if err := tx.QueryRowContext(ctx, `SELECT owner_user_id FROM tasks WHERE id = ?`, id).Scan(&owner); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		return fmt.Errorf("lookup task: %w", err)
	}

	// Child tables without ON DELETE CASCADE (legacy schema).
	for _, q := range []string{
		`DELETE FROM events WHERE task_id = ?`,
		`DELETE FROM approvals WHERE task_id = ?`,
		`DELETE FROM user_questions WHERE task_id = ?`,
		`DELETE FROM kin_messages WHERE task_id = ?`,
		`DELETE FROM usage_records WHERE task_id = ?`,
		`DELETE FROM task_checkpoints WHERE task_id = ?`,
		`DELETE FROM routine_dispatches WHERE task_id = ?`,
		`DELETE FROM mcp_task_origins WHERE task_id = ?`,
		`DELETE FROM a2a_idempotency WHERE task_id = ?`,
		`DELETE FROM a2a_operations WHERE task_id = ?`,
		`DELETE FROM session_shares WHERE task_id = ?`,
		`DELETE FROM pr_observations WHERE task_id = ?`,
	} {
		if _, err := tx.ExecContext(ctx, q, id); err != nil {
			return fmt.Errorf("delete task children: %w", err)
		}
	}
	if _, err := tx.ExecContext(ctx, `UPDATE artifacts SET source_task_id = NULL WHERE source_task_id = ?`, id); err != nil {
		return fmt.Errorf("detach artifacts: %w", err)
	}
	hubSeq, err := nextHubSeq(ctx, tx)
	if err != nil {
		return err
	}
	res, err := tx.ExecContext(ctx, `DELETE FROM tasks WHERE id = ?`, id)
	if err != nil {
		return fmt.Errorf("delete task: %w", err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		return ErrNotFound
	}
	// The row is gone, so the deletion itself carries the cursor: a syncing
	// client sees the tombstone, drops the task, and the number is never reused.
	if _, err := tx.ExecContext(ctx,
		`INSERT INTO task_tombstones (task_id, hub_seq, deleted_at, owner_user_id) VALUES (?, ?, ?, ?)`,
		id, hubSeq, time.Now().UnixMilli(), owner); err != nil {
		return fmt.Errorf("record task deletion: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit delete task: %w", err)
	}
	return nil
}

// InsertTask inserts a new task row. Status should be "queued".
func (s *Store) InsertTask(ctx context.Context, t Task) error {
	var model, sessionRef, sessionRefDevice any
	if t.Model != nil {
		model = *t.Model
	}
	if t.SessionRef != nil {
		sessionRef = *t.SessionRef
	}
	if t.SessionRef != nil && strings.TrimSpace(*t.SessionRef) != "" && t.SessionRefDeviceID != nil {
		sessionRefDevice = *t.SessionRefDeviceID
	}
	perm := t.PermissionMode
	if perm == "" {
		perm = "default"
	}
	wsMode := t.WorkspaceMode
	if wsMode == "" {
		wsMode = "shared"
	}
	wsScope := t.WorkspaceScope
	if wsScope == "" {
		wsScope = "."
	}
	var projectID any
	if t.ProjectID != "" {
		projectID = t.ProjectID
	}
	var routineID any
	if t.RoutineID != "" {
		routineID = t.RoutineID
	}
	var anchorID any
	if t.WorkspaceAnchorID != "" {
		anchorID = t.WorkspaceAnchorID
	}
	var executingDevice any
	if t.ExecutingDeviceID != "" {
		executingDevice = t.ExecutingDeviceID
	}
	var ownerUserID any
	if t.OwnerUserID != "" {
		ownerUserID = t.OwnerUserID
	}
	noteworthy := 0
	if t.RoutineNoteworthy {
		noteworthy = 1
	}
	unread := 0
	if t.RoutineUnread {
		unread = 1
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin insert task: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	// A new task is a change like any other: it takes a cursor so a client that
	// is already synced learns about it without refetching the list.
	hubSeq, err := nextHubSeq(ctx, tx)
	if err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO tasks (
			id, title, agent, cwd, prompt, model, session_ref, session_ref_device_id, permission_mode, status,
			exit_code, tokens_in, tokens_out, cost_usd,
			created_at, started_at, finished_at,
			workspace_mode, workspace_source_root, workspace_root, execution_cwd,
			workspace_scope, workspace_base_oid, workspace_branch, workspace_repo, project_id,
			routine_id, routine_noteworthy, routine_tldr, routine_unread,
				workspace_policy, current_workspace_id, event_epoch, dispatch,
			executing_device_id, workspace_anchor_id, hub_seq, owner_user_id, archived_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`,
		t.ID, t.Title, t.Agent, t.Cwd, t.Prompt, model, sessionRef, sessionRefDevice, perm, t.Status,
		t.ExitCode, t.TokensIn, t.TokensOut, t.CostUSD,
		t.CreatedAt, t.StartedAt, t.FinishedAt,
		wsMode, t.WorkspaceSourceRoot, t.WorkspaceRoot, t.ExecutionCwd,
		wsScope, t.WorkspaceBaseOID, t.WorkspaceBranch, t.WorkspaceRepo, projectID,
		routineID, noteworthy, t.RoutineTLDR, unread,
		t.WorkspacePolicy, t.CurrentWorkspaceID, t.EventEpoch,
		dispatchJSON(t.Dispatch), executingDevice, anchorID, hubSeq, ownerUserID,
		t.ArchivedAt,
	); err != nil {
		return fmt.Errorf("insert task: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit insert task: %w", err)
	}
	return nil
}

// dispatchJSON converts a json.RawMessage to a value suitable for SQL.
// nil or empty returns nil (SQL NULL); otherwise returns the string.
func dispatchJSON(d json.RawMessage) any {
	if len(d) == 0 {
		return nil
	}
	return string(d)
}

// TaskPatch is a partial update applied by the engine.
type TaskPatch struct {
	Status     *string
	Title      *string
	Agent      *string
	SessionRef *string
	// SessionRefDeviceID is written in the same patch as SessionRef.
	SessionRefDeviceID *string
	ClearSessionRef    bool // sets session_ref and its provenance NULL (handoff across agents or devices)
	Prompt             *string
	Model              *string // set task model for subsequent turns
	ClearModel         bool    // sets model NULL
	PermissionMode     *string
	ExitCode           *int
	ClearExitCode      bool
	TokensIn           *int
	TokensOut          *int
	CostUSD            *float64
	StartedAt          *int64
	FinishedAt         *int64
	ClearFinishedAt    bool
	ProjectID          *string // set or clear (empty string clears)
	RoutineID          *string // set or clear (empty string clears)
	RoutineNoteworthy  *bool
	RoutineTLDR        *string
	RoutineUnread      *bool
	// ExecutingDeviceID moves the task to another machine.
	ExecutingDeviceID *string
	// WorkspaceRepo and WorkspaceBranch record where this task's work is, as the machine holding the files reported it (workspace.git).
	WorkspaceRepo   *string
	WorkspaceBranch *string
	// ArchivedAt sets when the conversation was put away; 0 puts it back.
	ArchivedAt *int64
}

// UpdateTask applies a patch to a task row.
func (s *Store) UpdateTask(ctx context.Context, id string, p TaskPatch) error {
	return s.updateTask(ctx, id, p, "")
}

// UpdateTaskUnlessCanceled is UpdateTask for a write the user's cancel has to be able to refuse: the patch lands only while the row is not `canceled`, and ErrTaskCanceled comes back when it is.
func (s *Store) UpdateTaskUnlessCanceled(ctx context.Context, id string, p TaskPatch) error {
	return s.updateTask(ctx, id, p, canceledStatus)
}

// ResumeTaskFromWait moves a task out of a wait state in one statement.
func (s *Store) ResumeTaskFromWait(ctx context.Context, id, to string, from ...string) error {
	if id == "" || to == "" || len(from) == 0 {
		return fmt.Errorf("resume task: id, status and at least one wait state are required")
	}
	placeholders := make([]string, len(from))
	args := make([]any, 0, len(from)+2)
	args = append(args, to, id)
	for i, state := range from {
		placeholders[i] = "?"
		args = append(args, state)
	}
	res, err := s.db.ExecContext(ctx,
		`UPDATE tasks SET status = ? WHERE id = ? AND status IN (`+strings.Join(placeholders, ", ")+`)`,
		args...,
	)
	if err != nil {
		return fmt.Errorf("resume task: %w", err)
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return ErrConflict
	}
	return nil
}

// updateTask applies a patch, refusing to touch a row whose status is refuseStatus.
func (s *Store) updateTask(ctx context.Context, id string, p TaskPatch, refuseStatus string) error {
	var pb patchBuilder
	pb.str("status", p.Status, false)
	pb.str("title", p.Title, false)
	pb.str("agent", p.Agent, false)
	if p.ClearSessionRef {
		pb.addNull("session_ref")
		pb.addNull("session_ref_device_id")
	} else if p.SessionRef != nil {
		pb.add("session_ref", *p.SessionRef)
		if strings.TrimSpace(*p.SessionRef) == "" || p.SessionRefDeviceID == nil {
			pb.add("session_ref_device_id", nil)
		} else {
			pb.add("session_ref_device_id", *p.SessionRefDeviceID)
		}
	} else if p.SessionRefDeviceID != nil {
		return fmt.Errorf("update task %s: a session ref device was given with no session ref", id)
	}
	pb.str("prompt", p.Prompt, false)
	if p.ClearModel {
		pb.addNull("model")
	} else {
		pb.str("model", p.Model, false)
	}
	pb.str("permission_mode", p.PermissionMode, false)
	if p.ClearExitCode {
		pb.addNull("exit_code")
	} else {
		pb.intVal("exit_code", p.ExitCode)
	}
	pb.intVal("tokens_in", p.TokensIn)
	pb.intVal("tokens_out", p.TokensOut)
	pb.float64Val("cost_usd", p.CostUSD)
	pb.int64Val("started_at", p.StartedAt)
	if p.ClearFinishedAt {
		pb.addNull("finished_at")
	} else {
		pb.int64Val("finished_at", p.FinishedAt)
	}
	pb.str("project_id", p.ProjectID, true)
	pb.str("routine_id", p.RoutineID, true)
	pb.boolVal("routine_noteworthy", p.RoutineNoteworthy)
	pb.str("routine_tldr", p.RoutineTLDR, false)
	pb.boolVal("routine_unread", p.RoutineUnread)
	pb.nullableEmptyStr("executing_device_id", p.ExecutingDeviceID)
	pb.str("workspace_repo", p.WorkspaceRepo, false)
	pb.str("workspace_branch", p.WorkspaceBranch, false)
	pb.int64Val("archived_at", p.ArchivedAt)
	if len(pb.sets) == 0 {
		return nil
	}
	args := append(pb.args, id)
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin update task: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	q := `UPDATE tasks SET ` + strings.Join(pb.sets, ", ") + ` WHERE id = ?`
	queryArgs := args
	if refuseStatus != "" {
		q += ` AND status <> ?`
		queryArgs = append(append([]any{}, args...), refuseStatus)
	}
	res, err := tx.ExecContext(ctx, q, queryArgs...)
	if err != nil {
		return fmt.Errorf("update task: %w", err)
	}
	n, _ := res.RowsAffected()
	if n == 0 {
		if refuseStatus != "" {
			var status string
			switch err := tx.QueryRowContext(ctx,
				`SELECT status FROM tasks WHERE id = ?`, id).Scan(&status); {
			case errors.Is(err, sql.ErrNoRows):
				return ErrNotFound
			case err != nil:
				return fmt.Errorf("read task status after a refused update: %w", err)
			case status == refuseStatus:
				return ErrTaskCanceled
			}
		}
		return ErrNotFound
	}
	if err := touchTaskHubSeq(ctx, tx, id); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit update task: %w", err)
	}
	return nil
}

// FinishTask atomically persists a terminal task state and consumes any retry resume marker that belonged to the attempt being terminated.
func (s *Store) FinishTask(
	ctx context.Context,
	id, status string,
	finishedAt int64,
	exitCode *int,
	costUSD *float64,
	allowQueued bool,
) (SettledDecisions, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return SettledDecisions{}, fmt.Errorf("begin finish task: %w", err)
	}
	defer tx.Rollback()

	settled, err := finishTaskTx(ctx, tx, id, status, finishedAt, exitCode, costUSD, allowQueued)
	if err != nil {
		return SettledDecisions{}, err
	}
	if err := tx.Commit(); err != nil {
		return SettledDecisions{}, fmt.Errorf("commit finish task: %w", err)
	}
	return settled, nil
}

// finishTaskTx applies the terminal update FinishTask exists for, inside the caller's transaction.
func finishTaskTx(
	ctx context.Context,
	tx *sql.Tx,
	id, status string,
	finishedAt int64,
	exitCode *int,
	costUSD *float64,
	allowQueued bool,
) (SettledDecisions, error) {
	switch status {
	case "succeeded", "failed", "canceled":
	default:
		return SettledDecisions{}, fmt.Errorf("finish task with non-terminal status %q", status)
	}

	sets := []string{"status = ?", "finished_at = ?"}
	args := []any{status, finishedAt}
	if exitCode != nil {
		sets = append(sets, "exit_code = ?")
		args = append(args, *exitCode)
	}
	if costUSD != nil {
		sets = append(sets, "cost_usd = ?")
		args = append(args, *costUSD)
	}
	allowed := []string{
		"'running'",
		"'waiting_approval'",
		"'waiting_input'",
		"'succeeded'",
		"'failed'",
		"'canceled'",
	}
	if allowQueued {
		allowed = append(allowed, "'queued'")
	}
	args = append(args, id)
	res, err := tx.ExecContext(
		ctx,
		`UPDATE tasks SET `+strings.Join(sets, ", ")+
			` WHERE id = ? AND status IN (`+strings.Join(allowed, ", ")+`)`,
		args...,
	)
	if err != nil {
		return SettledDecisions{}, fmt.Errorf("finish task: %w", err)
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return SettledDecisions{}, ErrConflict
	}
	if _, err := tx.ExecContext(
		ctx,
		`DELETE FROM retry_restore_intents WHERE task_id = ?`,
		id,
	); err != nil {
		return SettledDecisions{}, fmt.Errorf("consume retry restore intent: %w", err)
	}
	if err := touchTaskHubSeq(ctx, tx, id); err != nil {
		return SettledDecisions{}, err
	}
	// What was waiting on this task ends with it, in the same transaction: a reader that can observe the terminal status can never read a decision the task is no longer there to answer.
	settled := SettledDecisions{}
	if settled.Approvals, err = settleApprovalsTx(ctx, tx, id, finishedAt); err != nil {
		return SettledDecisions{}, err
	}
	if settled.Questions, err = settleUserQuestionsTx(ctx, tx, id, finishedAt); err != nil {
		return SettledDecisions{}, err
	}
	return settled, nil
}

// PendingPromptReport is what a terminal transition wrote about the messages it could not deliver.
type PendingPromptReport struct {
	Event   Event
	Count   int
	AfterID int64
	// Settled are the decisions the same transition resolved.
	Settled SettledDecisions
}

// Written reports whether the transition appended a report event.
func (r PendingPromptReport) Written() bool { return r.Count > 0 }

// FinishTaskReportingPending ends the task exactly as FinishTask does and, in the same transaction, appends one `error` event naming the messages still queued for it.
func (s *Store) FinishTaskReportingPending(
	ctx context.Context,
	id, status string,
	finishedAt int64,
	exitCode *int,
	costUSD *float64,
	reason string,
) (PendingPromptReport, error) {
	if strings.TrimSpace(reason) == "" {
		return PendingPromptReport{}, fmt.Errorf("finish task with a pending report needs a reason")
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return PendingPromptReport{}, fmt.Errorf("begin finish task: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	settled, err := finishTaskTx(ctx, tx, id, status, finishedAt, exitCode, costUSD, false)
	if err != nil {
		return PendingPromptReport{}, err
	}
	count, maxID, err := pendingPromptsWatermarkTx(ctx, tx, id)
	if err != nil {
		return PendingPromptReport{}, err
	}
	if count == 0 {
		if err := tx.Commit(); err != nil {
			return PendingPromptReport{}, fmt.Errorf("commit finish task: %w", err)
		}
		return PendingPromptReport{Settled: settled}, nil
	}
	payload, _ := json.Marshal(map[string]string{
		"message": UndeliveredPromptsMessage(count, reason),
	})
	ev, err := appendEventTx(ctx, tx, id, "error", payload)
	if err != nil {
		return PendingPromptReport{}, err
	}
	if err := tx.Commit(); err != nil {
		return PendingPromptReport{}, fmt.Errorf("commit finish task with report: %w", err)
	}
	return PendingPromptReport{Event: ev, Count: count, AfterID: maxID, Settled: settled}, nil
}

// AppendEvent inserts the next event for a task (monotonically increasing seq).
func (s *Store) AppendEvent(ctx context.Context, taskID, typ string, payload json.RawMessage) (Event, error) {
	if payload == nil {
		payload = json.RawMessage(`{}`)
	}
	ts := time.Now().UnixMilli()

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Event{}, fmt.Errorf("begin event tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	seq, err := nextEventSeq(ctx, tx, taskID)
	if err != nil {
		return Event{}, err
	}
	var eventEpoch int64
	if err := tx.QueryRowContext(ctx, `SELECT event_epoch FROM tasks WHERE id = ?`, taskID).Scan(&eventEpoch); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return Event{}, ErrNotFound
		}
		return Event{}, fmt.Errorf("read task event epoch: %w", err)
	}
	hubSeq, err := nextHubSeq(ctx, tx)
	if err != nil {
		return Event{}, err
	}

	if _, err := tx.ExecContext(ctx, `
		INSERT INTO events (task_id, seq, ts, type, payload)
		VALUES (?, ?, ?, ?, ?)`,
		taskID, seq, ts, typ, string(payload),
	); err != nil {
		return Event{}, fmt.Errorf("insert event: %w", err)
	}
	// The derived transcript is written in the same transaction as the event it
	// describes, so a search can never miss a message that committed.
	if err := indexTranscriptMessageTx(ctx, tx, taskID, eventEpoch, int64(seq), ts, typ, payload); err != nil {
		return Event{}, err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE tasks SET hub_seq = ? WHERE id = ?`, hubSeq, taskID); err != nil {
		return Event{}, fmt.Errorf("advance task hub_seq: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return Event{}, fmt.Errorf("commit event: %w", err)
	}
	return Event{
		TaskID:     taskID,
		EventEpoch: eventEpoch,
		Seq:        seq,
		TS:         ts,
		Type:       typ,
		Payload:    payload,
	}, nil
}

// AppendUsageEvent persists a usage event, its normalized ledger row, and the compatible task token/cost summary in one transaction.
func (s *Store) AppendUsageEvent(ctx context.Context, taskID, typ string, payload json.RawMessage, record UsageRecord) (Event, Task, error) {
	if payload == nil {
		payload = json.RawMessage(`{}`)
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Event{}, Task{}, fmt.Errorf("begin usage event tx: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	seq, err := nextEventSeq(ctx, tx, taskID)
	if err != nil {
		return Event{}, Task{}, err
	}
	if err := tx.QueryRowContext(ctx, `SELECT event_epoch FROM tasks WHERE id = ?`, taskID).Scan(&record.EventEpoch); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return Event{}, Task{}, ErrNotFound
		}
		return Event{}, Task{}, fmt.Errorf("read task event epoch: %w", err)
	}
	hubSeq, err := nextHubSeq(ctx, tx)
	if err != nil {
		return Event{}, Task{}, err
	}
	ts := time.Now().UnixMilli()
	record.TaskID = taskID
	record.EventSeq = seq
	record.OccurredAt = ts
	if err := record.validate(); err != nil {
		return Event{}, Task{}, err
	}

	if _, err := tx.ExecContext(ctx, `
		INSERT INTO events (task_id, seq, ts, type, payload)
		VALUES (?, ?, ?, ?, ?)`,
		taskID, seq, ts, typ, string(payload),
	); err != nil {
		return Event{}, Task{}, fmt.Errorf("insert usage event: %w", err)
	}
	// Usage events are not prose, but every writer of a message event goes
	// through the index so no path can quietly leave the transcript unsearchable.
	if err := indexTranscriptMessageTx(ctx, tx, taskID, record.EventEpoch, int64(seq), ts, typ, payload); err != nil {
		return Event{}, Task{}, err
	}
	if err := insertUsageRecord(ctx, tx, record); err != nil {
		return Event{}, Task{}, err
	}

	input := logicalUsageInput(record)
	output := intValueOrZero(record.OutputTokens)
	result, err := tx.ExecContext(ctx, `
		UPDATE tasks
		SET tokens_in = tokens_in + ?,
		    tokens_out = tokens_out + ?,
		    hub_seq = ?,
		    cost_usd = CASE
		      WHEN ? IS NULL THEN cost_usd
		      ELSE COALESCE(cost_usd, 0) + ?
		    END
		WHERE id = ?`,
		input, output, hubSeq, record.CostUSD, record.CostUSD, taskID,
	)
	if err != nil {
		return Event{}, Task{}, fmt.Errorf("update task usage summary: %w", err)
	}
	if changed, _ := result.RowsAffected(); changed == 0 {
		return Event{}, Task{}, ErrNotFound
	}

	task, err := scanTask(tx.QueryRowContext(ctx, `SELECT `+taskColumns+` FROM tasks WHERE id = ?`, taskID))
	if err != nil {
		return Event{}, Task{}, fmt.Errorf("read task usage summary: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return Event{}, Task{}, fmt.Errorf("commit usage event: %w", err)
	}
	event := Event{TaskID: taskID, EventEpoch: record.EventEpoch, Seq: seq, TS: ts, Type: typ, Payload: payload}
	return event, task, nil
}

func nextEventSeq(ctx context.Context, tx *sql.Tx, taskID string) (int, error) {
	var maxSeq sql.NullInt64
	if err := tx.QueryRowContext(ctx, `
		SELECT MAX(seq) FROM events WHERE task_id = ?`, taskID).Scan(&maxSeq); err != nil {
		return 0, fmt.Errorf("max seq: %w", err)
	}
	if !maxSeq.Valid {
		return 1, nil
	}
	return int(maxSeq.Int64) + 1, nil
}

// hub_seq is what a client stores so it can ask "what changed since I was last here" without refetching the world.
func nextHubSeq(ctx context.Context, tx *sql.Tx) (int64, error) {
	var maxSeq sql.NullInt64
	if err := tx.QueryRowContext(ctx, `
		SELECT MAX(hub_seq) FROM (
			SELECT hub_seq FROM tasks
			UNION ALL
			SELECT hub_seq FROM task_tombstones
		)`).Scan(&maxSeq); err != nil {
		return 0, fmt.Errorf("max hub_seq: %w", err)
	}
	if !maxSeq.Valid {
		return 1, nil
	}
	return maxSeq.Int64 + 1, nil
}

// touchTaskHubSeq marks a task row as changed for cursor-driven readers.
func touchTaskHubSeq(ctx context.Context, tx *sql.Tx, taskID string) error {
	hubSeq, err := nextHubSeq(ctx, tx)
	if err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `UPDATE tasks SET hub_seq = ? WHERE id = ?`, hubSeq, taskID); err != nil {
		return fmt.Errorf("advance task hub_seq: %w", err)
	}
	return nil
}

func logicalUsageInput(record UsageRecord) int {
	input := intValueOrZero(record.InputTokens)
	if record.InputSemantics == InputSemanticsUncachedOnly {
		input += intValueOrZero(record.CacheReadTokens) + intValueOrZero(record.CacheWriteTokens)
	}
	return input
}

func intValueOrZero(value *int) int {
	if value == nil {
		return 0
	}
	return *value
}

// InsertUsageRecord persists one normalized usage observation.
func (s *Store) InsertUsageRecord(ctx context.Context, r UsageRecord) error {
	if err := r.validate(); err != nil {
		return err
	}
	return insertUsageRecord(ctx, s.db, r)
}

type usageRecordExecer interface {
	ExecContext(context.Context, string, ...any) (sql.Result, error)
}

func insertUsageRecord(ctx context.Context, exec usageRecordExecer, r UsageRecord) error {
	_, err := exec.ExecContext(ctx, `
		INSERT INTO usage_records (
			task_id, event_epoch, event_seq, occurred_at, agent, provider, model,
			input_tokens, output_tokens, reasoning_output_tokens,
			cache_read_tokens, cache_write_tokens, cost_usd,
			cost_source, cache_status, input_semantics
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		r.TaskID, r.EventEpoch, r.EventSeq, r.OccurredAt, r.Agent, r.Provider, r.Model,
		r.InputTokens, r.OutputTokens, r.ReasoningOutputTokens,
		r.CacheReadTokens, r.CacheWriteTokens, r.CostUSD,
		r.CostSource, r.CacheStatus, r.InputSemantics,
	)
	if err != nil {
		return fmt.Errorf("insert usage record: %w", err)
	}
	return nil
}

// ListUsageRecords returns task usage observations in event order.
func (s *Store) ListUsageRecords(ctx context.Context, taskID string) ([]UsageRecord, error) {
	return queryAll(ctx, s.db, "list usage records", scanUsageRecord, `
		SELECT task_id, event_epoch, event_seq, occurred_at, agent, provider, model,
		       input_tokens, output_tokens, reasoning_output_tokens,
		       cache_read_tokens, cache_write_tokens, cost_usd,
		       cost_source, cache_status, input_semantics
		FROM usage_records
		WHERE task_id = ?
		ORDER BY event_epoch ASC, event_seq ASC`, taskID)
}

func nullableInt(v sql.NullInt64) *int {
	if !v.Valid {
		return nil
	}
	i := int(v.Int64)
	return &i
}

// ListEvents returns events for a task with seq > sinceSeq, ordered by seq asc.
func (s *Store) ListEvents(ctx context.Context, taskID string, sinceSeq int) ([]Event, error) {
	return s.ListEventsLimit(ctx, taskID, sinceSeq, 0)
}

// ListEventsLimit returns at most limit events.
func (s *Store) ListEventsLimit(ctx context.Context, taskID string, sinceSeq, limit int) ([]Event, error) {
	query := `
			SELECT e.task_id, t.event_epoch, e.seq, e.ts, e.type, e.payload
			FROM events e
			JOIN tasks t ON t.id = e.task_id
			WHERE e.task_id = ? AND e.seq > ?
			ORDER BY e.seq ASC`
	args := []any{taskID, sinceSeq}
	if limit > 0 {
		if limit > 500 {
			limit = 500
		}
		query += ` LIMIT ?`
		args = append(args, limit)
	}
	return queryAll(ctx, s.db, "list events", func(r rowScanner) (Event, error) {
		var e Event
		var payload string
		if err := r.Scan(&e.TaskID, &e.EventEpoch, &e.Seq, &e.TS, &e.Type, &payload); err != nil {
			return Event{}, err
		}
		e.Payload = json.RawMessage(payload)
		return e, nil
	}, query, args...)
}

// TruncateEventsFrom atomically starts a new event epoch and deletes events with seq >= fromSeq.
func (s *Store) TruncateEventsFrom(ctx context.Context, taskID string, fromSeq int) error {
	if fromSeq < 1 {
		return fmt.Errorf("fromSeq must be >= 1")
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return fmt.Errorf("begin truncate events: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx, `DELETE FROM events WHERE task_id = ? AND seq >= ?`, taskID, fromSeq); err != nil {
		return fmt.Errorf("truncate events: %w", err)
	}
	// A reader that already synced up to the old head must be told the tail is
	// gone, so the truncation advances the global cursor like any other change.
	hubSeq, err := nextHubSeq(ctx, tx)
	if err != nil {
		return err
	}
	var epoch int64
	if err := tx.QueryRowContext(ctx, `SELECT event_epoch FROM tasks WHERE id = ?`, taskID).Scan(&epoch); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return ErrNotFound
		}
		return fmt.Errorf("read task event epoch: %w", err)
	}
	result, err := tx.ExecContext(ctx,
		`UPDATE tasks SET event_epoch = event_epoch + 1, hub_seq = ? WHERE id = ?`, hubSeq, taskID)
	if err != nil {
		return fmt.Errorf("advance event epoch: %w", err)
	}
	if changed, _ := result.RowsAffected(); changed == 0 {
		return ErrNotFound
	}
	if err := resetTranscriptIndexFromTx(ctx, tx, taskID, epoch+1); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return fmt.Errorf("commit truncate events: %w", err)
	}
	return nil
}

// CopyEventsToTask copies events with seq <= maxSeq from src to dst, renumbering from 1.
func (s *Store) CopyEventsToTask(ctx context.Context, srcID, dstID string, maxSeq int) (int, error) {
	if maxSeq < 1 {
		return 0, fmt.Errorf("maxSeq must be >= 1")
	}
	// Load fully first so we do not hold a query connection open across BeginTx
	// (SQLite single-connection pools would otherwise deadlock).
	type row struct {
		ts      int64
		typ     string
		payload string
	}
	rows, err := s.db.QueryContext(ctx, `
		SELECT ts, type, payload
		FROM events
		WHERE task_id = ? AND seq <= ?
		ORDER BY seq ASC`, srcID, maxSeq)
	if err != nil {
		return 0, fmt.Errorf("list events for copy: %w", err)
	}
	var batch []row
	for rows.Next() {
		var r row
		if err := rows.Scan(&r.ts, &r.typ, &r.payload); err != nil {
			rows.Close()
			return 0, fmt.Errorf("scan event for copy: %w", err)
		}
		batch = append(batch, r)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return 0, err
	}
	rows.Close()

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return 0, fmt.Errorf("begin copy events: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	for i, r := range batch {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO events (task_id, seq, ts, type, payload)
			VALUES (?, ?, ?, ?, ?)`,
			dstID, i+1, r.ts, r.typ, r.payload,
		); err != nil {
			return 0, fmt.Errorf("insert copied event: %w", err)
		}
		// The fork is a new task on its first epoch, so its transcript is
		// searchable from the moment it exists.
		if err := indexTranscriptMessageTx(ctx, tx, dstID, 0, int64(i+1), r.ts, r.typ, []byte(r.payload)); err != nil {
			return 0, err
		}
	}
	if len(batch) > 0 {
		if err := touchTaskHubSeq(ctx, tx, dstID); err != nil {
			return 0, err
		}
	}
	if err := tx.Commit(); err != nil {
		return 0, fmt.Errorf("commit copy events: %w", err)
	}
	return len(batch), nil
}

// StartQueuedTask atomically claims a queued task and consumes any durable retry-resume marker.
func (s *Store) StartQueuedTask(ctx context.Context, taskID string, startedAt int64) (Task, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return Task{}, fmt.Errorf("begin task start: %w", err)
	}
	defer tx.Rollback()
	res, err := tx.ExecContext(ctx, `
		UPDATE tasks
		SET status = 'running', started_at = COALESCE(started_at, ?)
		WHERE id = ? AND status = 'queued'`, startedAt, taskID)
	if err != nil {
		return Task{}, fmt.Errorf("start queued task: %w", err)
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return Task{}, ErrConflict
	}
	if _, err := tx.ExecContext(ctx,
		`DELETE FROM retry_restore_intents WHERE task_id = ?`, taskID); err != nil {
		return Task{}, fmt.Errorf("consume retry restore intent: %w", err)
	}
	if err := touchTaskHubSeq(ctx, tx, taskID); err != nil {
		return Task{}, err
	}
	task, err := scanTask(tx.QueryRowContext(ctx,
		`SELECT `+taskColumns+` FROM tasks WHERE id = ?`, taskID))
	if err != nil {
		return Task{}, fmt.Errorf("read started task: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return Task{}, fmt.Errorf("commit task start: %w", err)
	}
	return task, nil
}

// FailOrphaned marks queued/running tasks as failed after a daemon restart.
func (s *Store) FailOrphaned(ctx context.Context) ([]string, error) {
	now := time.Now().UnixMilli()
	ids, err := queryAll(ctx, s.db, "select orphans", scanString, `
		SELECT id FROM tasks
		WHERE status IN ('queued', 'running', 'waiting_approval')
		  AND NOT EXISTS (
			SELECT 1 FROM retry_restore_intents r WHERE r.task_id = tasks.id
		  )`)
	if err != nil || len(ids) == 0 {
		return nil, err
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("begin fail orphans: %w", err)
	}
	defer func() { _ = tx.Rollback() }()
	for _, id := range ids {
		if _, err := tx.ExecContext(ctx, `
			UPDATE tasks SET status = 'failed', finished_at = ?
			WHERE id = ? AND status IN ('queued', 'running', 'waiting_approval')
			  AND NOT EXISTS (
				SELECT 1 FROM retry_restore_intents r WHERE r.task_id = tasks.id
			  )`,
			now, id,
		); err != nil {
			return nil, fmt.Errorf("fail orphan %s: %w", id, err)
		}
		if err := touchTaskHubSeq(ctx, tx, id); err != nil {
			return nil, err
		}
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("commit fail orphans: %w", err)
	}
	return ids, nil
}

// RecentCwds returns distinct cwd values from recent tasks (most recent first).
func (s *Store) RecentCwds(ctx context.Context, limit int) ([]string, error) {
	if limit <= 0 {
		limit = 10
	}
	return queryAll(ctx, s.db, "recent cwds", scanString, `
		SELECT cwd FROM (
			SELECT cwd, MAX(created_at) AS last_used
			FROM tasks
			WHERE executing_device_id IS NULL OR executing_device_id = ''
			GROUP BY cwd
			ORDER BY last_used DESC
			LIMIT ?
		)`, limit)
}

// GetSetting reads a settings key.
func (s *Store) GetSetting(ctx context.Context, key string) (string, error) {
	var v string
	err := s.db.QueryRowContext(ctx, `SELECT value FROM settings WHERE key = ?`, key).Scan(&v)
	if errors.Is(err, sql.ErrNoRows) {
		return "", ErrNotFound
	}
	if err != nil {
		return "", err
	}
	return v, nil
}

// SetSetting upserts a settings key.
func (s *Store) SetSetting(ctx context.Context, key, value string) error {
	return s.SetSettings(ctx, map[string]string{key: value})
}

// SetSettings atomically upserts a set of settings.
func (s *Store) SetSettings(ctx context.Context, values map[string]string) error {
	if len(values) == 0 {
		return nil
	}
	keys := make([]string, 0, len(values))
	for key := range values {
		keys = append(keys, key)
	}
	sort.Strings(keys)

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	for _, key := range keys {
		if _, err := tx.ExecContext(ctx, `
			INSERT INTO settings (key, value) VALUES (?, ?)
			ON CONFLICT(key) DO UPDATE SET value = excluded.value`, key, values[key]); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// DeleteSettings removes settings keys.
func (s *Store) DeleteSettings(ctx context.Context, keys ...string) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	for _, key := range keys {
		if _, err := tx.ExecContext(ctx, `DELETE FROM settings WHERE key = ?`, key); err != nil {
			return err
		}
	}
	return tx.Commit()
}

// DeleteSetting removes one settings key; absent is not an error.
func (s *Store) DeleteSetting(ctx context.Context, key string) error {
	return s.DeleteSettings(ctx, key)
}

// UsageRow is one day × agent aggregate for GET /api/usage/summary (M4).
type UsageRow struct {
	Date  string `json:"date"` // YYYY-MM-DD (UTC)
	Agent string `json:"agent"`
	// Provider is the runtime provider id for routing attribution.
	Provider string `json:"provider,omitempty"`
	Tasks    int    `json:"tasks"`
	UsageTotals
}

// UsageModelSubtotal is a task usage subtotal grouped by model.
type UsageModelSubtotal struct {
	Model string `json:"model"`
	UsageTotals
}

// UsageCostSourceSubtotal is a task usage subtotal grouped by cost source.
type UsageCostSourceSubtotal struct {
	CostSource string `json:"cost_source"`
	UsageTotals
}

// UsageTotals is the shared token, cache, cost, and coverage shape used by task subtotals and task-level usage responses.
type UsageTotals struct {
	TokensIn                 int64    `json:"tokens_in"`
	TokensOut                int64    `json:"tokens_out"`
	CostUSD                  *float64 `json:"cost_usd"`
	RequestCount             int      `json:"request_count"`
	ReasoningOutputTokens    int64    `json:"reasoning_output_tokens"`
	CacheReadTokens          int64    `json:"cache_read_tokens"`
	CacheWriteTokens         int64    `json:"cache_write_tokens"`
	CacheEligibleInputTokens int64    `json:"cache_eligible_input_tokens"`
	CacheHitRate             *float64 `json:"cache_hit_rate"`
	CacheCoverage            *float64 `json:"cache_coverage"`
	CacheStatus              string   `json:"cache_status"`
}

// UsageContext is how full the model's context was on the task's most recent request, which is the only moment the number means anything: a...
type UsageContext struct {
	// Tokens is the input side of that request — prompt, cache reads and cache writes included, since all three occupy the window.
	Tokens int64 `json:"tokens"`
	// Model is the model that request ran on, for choosing a window.
	Model string `json:"model"`
}

// TaskUsage is the cache-aware usage view for one task.
type TaskUsage struct {
	TaskID string `json:"task_id"`
	UsageTotals
	Context             UsageContext              `json:"context"`
	ModelSubtotals      []UsageModelSubtotal      `json:"model_subtotals"`
	CostSourceSubtotals []UsageCostSourceSubtotal `json:"cost_source_subtotals"`
}

// UsageSummary returns per-day, per-agent aggregates over the last `days` days (UTC).
func (s *Store) UsageSummary(ctx context.Context, days int) ([]UsageRow, error) {
	if days <= 0 {
		days = 30
	}
	if days > 366 {
		days = 366
	}
	// Inclusive window: start of (today - (days-1)) UTC in unix ms.
	now := time.Now().UTC()
	startDay := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.UTC).
		AddDate(0, 0, -(days - 1))
	startMS := startDay.UnixMilli()

	rows, err := s.db.QueryContext(ctx, `
			SELECT task_id, event_epoch, event_seq, occurred_at, agent, provider, model,
	       input_tokens, output_tokens, reasoning_output_tokens,
	       cache_read_tokens, cache_write_tokens, cost_usd,
	       cost_source, cache_status, input_semantics
		FROM usage_records WHERE occurred_at >= ?`, startMS)
	if err != nil {
		return nil, fmt.Errorf("usage summary: %w", err)
	}
	defer rows.Close()
	type aggregateKey struct{ date, agent, provider string }
	aggregates := map[aggregateKey]*usageAccumulator{}
	tasksByKey := map[aggregateKey]map[string]struct{}{}
	for rows.Next() {
		r, err := scanUsageRecord(rows)
		if err != nil {
			return nil, fmt.Errorf("scan usage: %w", err)
		}
		prov := ""
		if r.Provider != nil {
			prov = *r.Provider
		}
		key := aggregateKey{date: usageDate(r.OccurredAt), agent: r.Agent, provider: prov}
		if aggregates[key] == nil {
			aggregates[key] = &usageAccumulator{}
			tasksByKey[key] = map[string]struct{}{}
		}
		aggregates[key].addRecord(r)
		tasksByKey[key][r.TaskID] = struct{}{}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if err := rows.Close(); err != nil {
		return nil, fmt.Errorf("close usage summary rows: %w", err)
	}

	// Tasks without ledger rows retain their historical task totals. Their cache
	// state is unknown, rather than a misleading reported zero.
	legacyRows, err := s.db.QueryContext(ctx, `
		SELECT t.id, t.agent, t.tokens_in, t.tokens_out, t.cost_usd, t.created_at
		FROM tasks t
		WHERE t.created_at >= ?
		  AND NOT EXISTS (SELECT 1 FROM usage_records u WHERE u.task_id = t.id)`, startMS)
	if err != nil {
		return nil, fmt.Errorf("usage summary legacy tasks: %w", err)
	}
	defer legacyRows.Close()
	for legacyRows.Next() {
		var id, agent string
		var in, out int64
		var cost sql.NullFloat64
		var created int64
		if err := legacyRows.Scan(&id, &agent, &in, &out, &cost, &created); err != nil {
			return nil, fmt.Errorf("scan legacy usage task: %w", err)
		}
		key := aggregateKey{date: usageDate(created), agent: agent, provider: ""}
		if aggregates[key] == nil {
			aggregates[key] = &usageAccumulator{}
			tasksByKey[key] = map[string]struct{}{}
		}
		aggregates[key].addLegacy(in, out, nullableFloat(cost))
		tasksByKey[key][id] = struct{}{}
	}
	if err := legacyRows.Err(); err != nil {
		return nil, err
	}

	out := make([]UsageRow, 0, len(aggregates))
	for key, aggregate := range aggregates {
		totals := aggregate.totals()
		out = append(out, UsageRow{Date: key.date, Agent: key.agent, Provider: key.provider, Tasks: len(tasksByKey[key]), UsageTotals: totals})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Date == out[j].Date {
			if out[i].Agent == out[j].Agent {
				return out[i].Provider < out[j].Provider
			}
			return out[i].Agent < out[j].Agent
		}
		return out[i].Date > out[j].Date
	})
	return out, nil
}

// TaskUsage returns cache-aware totals and model/cost-source breakdowns for a task.
func (s *Store) TaskUsage(ctx context.Context, taskID string) (TaskUsage, error) {
	task, err := s.GetTask(ctx, taskID)
	if err != nil {
		return TaskUsage{}, err
	}
	records, err := s.ListUsageRecords(ctx, taskID)
	if err != nil {
		return TaskUsage{}, err
	}
	if len(records) == 0 {
		a := usageAccumulator{}
		a.addLegacy(int64(task.TokensIn), int64(task.TokensOut), task.CostUSD)
		return TaskUsage{TaskID: taskID, UsageTotals: a.totals(), ModelSubtotals: []UsageModelSubtotal{}, CostSourceSubtotals: []UsageCostSourceSubtotal{}}, nil
	}
	total := usageAccumulator{}
	byModel := map[string]*usageAccumulator{}
	byCost := map[string]*usageAccumulator{}
	for _, record := range records {
		total.addRecord(record)
		model := "unknown"
		if record.Model != nil && *record.Model != "" {
			model = *record.Model
		}
		if byModel[model] == nil {
			byModel[model] = &usageAccumulator{}
		}
		byModel[model].addRecord(record)
		if byCost[record.CostSource] == nil {
			byCost[record.CostSource] = &usageAccumulator{}
		}
		byCost[record.CostSource].addRecord(record)
	}
	ctxUsage := latestContext(records, task)
	result := TaskUsage{TaskID: taskID, UsageTotals: total.totals(), Context: ctxUsage, ModelSubtotals: make([]UsageModelSubtotal, 0, len(byModel)), CostSourceSubtotals: make([]UsageCostSourceSubtotal, 0, len(byCost))}
	for model, subtotal := range byModel {
		result.ModelSubtotals = append(result.ModelSubtotals, UsageModelSubtotal{Model: model, UsageTotals: subtotal.totals()})
	}
	for source, subtotal := range byCost {
		result.CostSourceSubtotals = append(result.CostSourceSubtotals, UsageCostSourceSubtotal{CostSource: source, UsageTotals: subtotal.totals()})
	}
	sort.Slice(result.ModelSubtotals, func(i, j int) bool { return result.ModelSubtotals[i].Model < result.ModelSubtotals[j].Model })
	sort.Slice(result.CostSourceSubtotals, func(i, j int) bool {
		return result.CostSourceSubtotals[i].CostSource < result.CostSourceSubtotals[j].CostSource
	})
	return result, nil
}

type usageAccumulator struct {
	tokensIn, tokensOut, reasoning, cacheRead, cacheWrite  int64
	requests, knownInput, eligibleInput, eligibleCacheRead int64
	cost                                                   float64
	costCount                                              int
	statuses                                               map[string]struct{}
}

// UsageSourceController is the provider stamp the engine puts on Kin's own control calls (plan refinement, synthesis).
const UsageSourceController = "controller"

func latestContext(records []UsageRecord, task Task) UsageContext {
	agent := strings.TrimSpace(task.Agent)
	for i := len(records) - 1; i >= 0; i-- {
		r := records[i]
		if r.InputTokens == nil {
			continue
		}
		if agent != "" && r.Agent != agent {
			continue
		}
		if r.Provider != nil && strings.EqualFold(strings.TrimSpace(*r.Provider), UsageSourceController) {
			continue
		}
		model := ""
		if r.Model != nil {
			model = strings.TrimSpace(*r.Model)
		}
		if model == "" && task.Model != nil {
			model = strings.TrimSpace(*task.Model)
		}
		return UsageContext{Tokens: int64(logicalUsageInput(r)), Model: model}
	}
	return UsageContext{}
}

func (a *usageAccumulator) addRecord(r UsageRecord) {
	a.tokensIn += int64(logicalUsageInput(r))
	a.tokensOut += int64(intValueOrZero(r.OutputTokens))
	a.reasoning += int64(intValueOrZero(r.ReasoningOutputTokens))
	a.cacheRead += int64(intValueOrZero(r.CacheReadTokens))
	a.cacheWrite += int64(intValueOrZero(r.CacheWriteTokens))
	a.requests++
	if r.InputTokens != nil {
		a.knownInput += int64(logicalUsageInput(r))
		if r.CacheStatus == CacheStatusReported && r.InputSemantics != InputSemanticsUnknown {
			a.eligibleInput += int64(logicalUsageInput(r))
			a.eligibleCacheRead += int64(intValueOrZero(r.CacheReadTokens))
		}
	}
	if r.CostUSD != nil {
		a.cost += *r.CostUSD
		a.costCount++
	}
	if a.statuses == nil {
		a.statuses = map[string]struct{}{}
	}
	a.statuses[r.CacheStatus] = struct{}{}
}

func (a *usageAccumulator) addLegacy(input, output int64, cost *float64) {
	a.tokensIn += input
	a.tokensOut += output
	a.knownInput += input
	if cost != nil {
		a.cost += *cost
		a.costCount++
	}
	if a.statuses == nil {
		a.statuses = map[string]struct{}{}
	}
	a.statuses[CacheStatusUnknown] = struct{}{}
}

func (a *usageAccumulator) totals() UsageTotals {
	t := UsageTotals{
		TokensIn: a.tokensIn, TokensOut: a.tokensOut, RequestCount: int(a.requests),
		ReasoningOutputTokens: a.reasoning, CacheReadTokens: a.cacheRead, CacheWriteTokens: a.cacheWrite,
		CacheEligibleInputTokens: a.eligibleInput, CacheStatus: aggregateCacheStatus(a.statuses),
	}
	if a.costCount > 0 {
		cost := a.cost
		t.CostUSD = &cost
	}
	if a.eligibleInput > 0 {
		rate := float64(a.eligibleCacheRead) / float64(a.eligibleInput)
		t.CacheHitRate = &rate
	}
	if a.knownInput > 0 {
		coverage := float64(a.eligibleInput) / float64(a.knownInput)
		t.CacheCoverage = &coverage
	}
	return t
}

func aggregateCacheStatus(statuses map[string]struct{}) string {
	if len(statuses) == 0 {
		return CacheStatusUnknown
	}
	if len(statuses) > 1 {
		return CacheStatusMixed
	}
	for status := range statuses {
		return status
	}
	return CacheStatusUnknown
}

func scanUsageRecord(scanner rowScanner) (UsageRecord, error) {
	var r UsageRecord
	var provider, model sql.NullString
	var input, output, reasoning, cacheRead, cacheWrite sql.NullInt64
	var cost sql.NullFloat64
	if err := scanner.Scan(
		&r.TaskID, &r.EventEpoch, &r.EventSeq, &r.OccurredAt, &r.Agent, &provider, &model,
		&input, &output, &reasoning, &cacheRead, &cacheWrite, &cost,
		&r.CostSource, &r.CacheStatus, &r.InputSemantics,
	); err != nil {
		return UsageRecord{}, err
	}
	if provider.Valid {
		r.Provider = &provider.String
	}
	if model.Valid {
		r.Model = &model.String
	}
	r.InputTokens = nullableInt(input)
	r.OutputTokens = nullableInt(output)
	r.ReasoningOutputTokens = nullableInt(reasoning)
	r.CacheReadTokens = nullableInt(cacheRead)
	r.CacheWriteTokens = nullableInt(cacheWrite)
	r.CostUSD = nullableFloat(cost)
	return r, nil
}

func nullableFloat(v sql.NullFloat64) *float64 {
	if !v.Valid {
		return nil
	}
	f := v.Float64
	return &f
}

func usageDate(ms int64) string { return time.UnixMilli(ms).UTC().Format("2006-01-02") }

// LoadPriceTable returns the configured price table, or the default if unset/invalid.
func (s *Store) LoadPriceTable(ctx context.Context) PriceTable {
	raw, err := s.GetSetting(ctx, KeyPriceTable)
	if err != nil || strings.TrimSpace(raw) == "" {
		return DefaultPriceTable()
	}
	t, err := ParsePriceTable(raw)
	if err != nil {
		return DefaultPriceTable()
	}
	return t
}

// NowMilli is a testable clock helper.
func NowMilli() int64 { return time.Now().UnixMilli() }
