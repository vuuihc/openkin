package store

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"strings"
	"time"
)

// CI states as persisted in pr_observations.ci_state.
const (
	CINone    = "none"
	CIPending = "pending"
	CISuccess = "success"
	CIFailure = "failure"
)

// PRObservation is the cached, fallible view of one (repo, branch) pair on a forge.
type PRObservation struct {
	Repo       string `json:"repo"`
	HeadBranch string `json:"head_branch"`
	TaskID     string `json:"task_id"`

	// Number is nil when a *successful* query found no pull request for the branch.
	Number     *int   `json:"number,omitempty"`
	URL        string `json:"url,omitempty"`
	Title      string `json:"title,omitempty"`
	State      string `json:"state,omitempty"` // open | closed | merged
	IsDraft    bool   `json:"is_draft,omitempty"`
	BaseBranch string `json:"base_branch,omitempty"`
	HeadOID    string `json:"head_oid,omitempty"`
	CIState    string `json:"ci_state,omitempty"`   // none | pending | success | failure
	CISummary  string `json:"ci_summary,omitempty"` // JSON: counts + failing check names
	// Reviews is the JSON array of {author, state, body} the last successful reviews read returned, oldest first.
	Reviews string `json:"reviews,omitempty"`
	Source  string `json:"source,omitempty"` // gh | anonymous

	// CommentsSeen is the highest comment id already handed to the session, so feeding comments back is idempotent.
	CommentsSeen int64 `json:"comments_seen,omitempty"`

	ObservedAt *int64 `json:"observed_at,omitempty"`

	// AttemptedAt and LastError describe the most recent query, successful or not.
	AttemptedAt int64  `json:"attempted_at"`
	LastError   string `json:"last_error,omitempty"`
}

const prObservationColumns = `repo, head_branch, task_id, number, url, title, state, is_draft, base_branch, head_oid, ci_state, ci_summary, comments_seen, source, observed_at, attempted_at, last_error, reviews`

func observationColumnsOn(alias string) string {
	return alias + "." + strings.ReplaceAll(prObservationColumns, ", ", ", "+alias+".")
}

func scanPRObservation(row interface{ Scan(...any) error }) (PRObservation, error) {
	var (
		o          PRObservation
		number     sql.NullInt64
		observedAt sql.NullInt64
	)
	err := row.Scan(&o.Repo, &o.HeadBranch, &o.TaskID, &number, &o.URL, &o.Title,
		&o.State, &o.IsDraft, &o.BaseBranch, &o.HeadOID, &o.CIState, &o.CISummary,
		&o.CommentsSeen, &o.Source, &observedAt, &o.AttemptedAt, &o.LastError, &o.Reviews)
	if err != nil {
		return PRObservation{}, err
	}
	if number.Valid {
		n := int(number.Int64)
		o.Number = &n
	}
	if observedAt.Valid {
		ms := observedAt.Int64
		o.ObservedAt = &ms
	}
	return o, nil
}

// RecordPRObservation stores a successful query.
func (s *Store) RecordPRObservation(ctx context.Context, o PRObservation) error {
	if o.Repo == "" || o.HeadBranch == "" || o.TaskID == "" {
		return fmt.Errorf("pr observation needs repo, head_branch, and task_id")
	}
	now := time.Now().UnixMilli()
	if o.AttemptedAt == 0 {
		o.AttemptedAt = now
	}
	if o.ObservedAt == nil {
		o.ObservedAt = &now
	}
	_, err := s.db.ExecContext(ctx, `
INSERT INTO pr_observations (`+prObservationColumns+`)
VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?)
ON CONFLICT(repo, head_branch) DO UPDATE SET
  task_id      = excluded.task_id,
  number       = excluded.number,
  url          = excluded.url,
  title        = excluded.title,
  state        = excluded.state,
  is_draft     = excluded.is_draft,
  base_branch  = excluded.base_branch,
  head_oid     = excluded.head_oid,
  ci_state     = excluded.ci_state,
  ci_summary   = excluded.ci_summary,
  source       = excluded.source,
  observed_at  = excluded.observed_at,
  attempted_at = MAX(excluded.attempted_at, pr_observations.attempted_at),
  last_error   = CASE WHEN excluded.attempted_at >= pr_observations.attempted_at
                      THEN '' ELSE pr_observations.last_error END,
  -- A refresh whose reviews read failed carries '' and must not erase the last
  -- array; a successful empty answer is "[]", never '', so it replaces it.
  reviews      = CASE WHEN excluded.reviews = ''
                      THEN pr_observations.reviews ELSE excluded.reviews END
WHERE excluded.observed_at >= COALESCE(pr_observations.observed_at, 0)`,
		o.Repo, o.HeadBranch, o.TaskID, o.Number, o.URL, o.Title, o.State,
		o.IsDraft, o.BaseBranch, o.HeadOID, o.CIState, o.CISummary,
		o.CommentsSeen, o.Source, o.ObservedAt, o.AttemptedAt, o.Reviews)
	if err != nil {
		return fmt.Errorf("record pr observation: %w", err)
	}
	return nil
}

// RecordPRFailure stores a failed query.
func (s *Store) RecordPRFailure(ctx context.Context, repo, branch, taskID, reason string, attemptedAt time.Time) error {
	if repo == "" || branch == "" {
		return fmt.Errorf("pr failure needs repo and head_branch")
	}
	if attemptedAt.IsZero() {
		attemptedAt = time.Now()
	}
	at := attemptedAt.UnixMilli()
	_, err := s.db.ExecContext(ctx, `
INSERT INTO pr_observations (repo, head_branch, task_id, attempted_at, last_error)
VALUES (?, ?, ?, ?, ?)
ON CONFLICT(repo, head_branch) DO UPDATE SET
  attempted_at = excluded.attempted_at,
  last_error   = excluded.last_error
WHERE excluded.attempted_at >= pr_observations.attempted_at`,
		repo, branch, taskID, at, reason)
	if err != nil {
		return fmt.Errorf("record pr failure: %w", err)
	}
	return nil
}

// GetPRObservation returns the cached view of one pair, or ok=false if no attempt has ever been recorded for it.
func (s *Store) GetPRObservation(ctx context.Context, repo, branch string) (PRObservation, bool, error) {
	row := s.db.QueryRowContext(ctx,
		`SELECT `+prObservationColumns+` FROM pr_observations WHERE repo = ? AND head_branch = ?`,
		repo, branch)
	o, err := scanPRObservation(row)
	if errors.Is(err, sql.ErrNoRows) {
		return PRObservation{}, false, nil
	}
	if err != nil {
		return PRObservation{}, false, fmt.Errorf("get pr observation: %w", err)
	}
	return o, true, nil
}

// ListPRObservationsByTask returns every branch observation recorded for a task, newest branch first.
func (s *Store) ListPRObservationsByTask(ctx context.Context, taskID string) ([]PRObservation, error) {
	rows, err := s.db.QueryContext(ctx,
		`SELECT `+prObservationColumns+` FROM pr_observations WHERE task_id = ? ORDER BY head_branch DESC`,
		taskID)
	if err != nil {
		return nil, fmt.Errorf("list pr observations: %w", err)
	}
	defer rows.Close()

	out := []PRObservation{}
	for rows.Next() {
		o, err := scanPRObservation(rows)
		if err != nil {
			return nil, fmt.Errorf("scan pr observation: %w", err)
		}
		out = append(out, o)
	}
	return out, rows.Err()
}

// ListOpenPRObservations returns observations whose pull request is still open, oldest attempt first, capped at limit.
func (s *Store) ListOpenPRObservations(ctx context.Context, limit int) ([]PRObservation, error) {
	if limit <= 0 {
		return nil, nil
	}
	rows, err := s.db.QueryContext(ctx,
		`SELECT `+observationColumnsOn("o")+` FROM pr_observations o
		   JOIN tasks t ON t.id = o.task_id
		  WHERE o.state = 'open' AND o.number IS NOT NULL
		    AND (t.executing_device_id IS NULL OR t.executing_device_id = ''
		         OR t.workspace_branch = '' OR t.workspace_branch = o.head_branch)
		  ORDER BY o.attempted_at ASC, o.head_branch ASC LIMIT ?`, limit)
	if err != nil {
		return nil, fmt.Errorf("list open pr observations: %w", err)
	}
	defer rows.Close()

	var out []PRObservation
	for rows.Next() {
		o, err := scanPRObservation(rows)
		if err != nil {
			return nil, fmt.Errorf("scan open pr observation: %w", err)
		}
		out = append(out, o)
	}
	return out, rows.Err()
}

// AdvancePRCommentsSeen moves the fed-back cursor forward.
func (s *Store) AdvancePRCommentsSeen(ctx context.Context, repo, branch string, seen int64) error {
	_, err := s.db.ExecContext(ctx,
		`UPDATE pr_observations SET comments_seen = ?
		 WHERE repo = ? AND head_branch = ? AND comments_seen < ?`,
		seen, repo, branch, seen)
	if err != nil {
		return fmt.Errorf("advance pr comments cursor: %w", err)
	}
	return nil
}
