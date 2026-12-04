package store

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"
)

// ErrPromptOrderInvalid is returned by SetPendingPromptOrder when the list cannot express an order: an id is repeated or is not a row id at all.
var ErrPromptOrderInvalid = errors.New("pending prompt order is invalid")

// PendingPrompt is a message the user sent while the task was still running, waiting for the next turn boundary.
type PendingPrompt struct {
	ID     int64  `json:"id"`
	TaskID string `json:"task_id"`
	Prompt string `json:"prompt"`
	Agent  string `json:"agent,omitempty"`
	// Model and PermissionMode are nil when the sender said nothing, which is a different instruction from an empty string (clear the setting).
	Model          *string `json:"model,omitempty"`
	PermissionMode *string `json:"permission_mode,omitempty"`
	// UserSeq is the seq of the "message" event this row promises to deliver.
	UserSeq  int   `json:"user_seq,omitempty"`
	QueuedAt int64 `json:"queued_at"`
	// Position is the delivery order within the task's queue: lower goes first, and the id breaks a tie.
	Position int64 `json:"position"`
}

const pendingPromptColumns = `
	id, task_id, prompt, agent, model, permission_mode, user_seq, queued_at, position`

func scanPendingPrompt(scanner rowScanner) (PendingPrompt, error) {
	var p PendingPrompt
	var model, mode sql.NullString
	if err := scanner.Scan(
		&p.ID, &p.TaskID, &p.Prompt, &p.Agent, &model, &mode, &p.UserSeq, &p.QueuedAt, &p.Position,
	); err != nil {
		return PendingPrompt{}, err
	}
	p.Model = nullableStringPtr(model)
	p.PermissionMode = nullableStringPtr(mode)
	return p, nil
}

// TasksWithPendingPrompts lists every task that has a message waiting, in no particular order.
func (s *Store) TasksWithPendingPrompts(ctx context.Context) ([]string, error) {
	return queryAll(ctx, s.db, "list tasks with pending prompts", scanString,
		`SELECT DISTINCT task_id FROM task_pending_prompts`)
}

// AppendPendingPrompt adds a message to the tail of a task's queue and returns it with its assigned id.
func (s *Store) AppendPendingPrompt(ctx context.Context, p PendingPrompt) (PendingPrompt, error) {
	if strings.TrimSpace(p.TaskID) == "" {
		return PendingPrompt{}, fmt.Errorf("pending prompt task_id is required")
	}
	if strings.TrimSpace(p.Prompt) == "" {
		return PendingPrompt{}, fmt.Errorf("pending prompt text is required")
	}
	if p.QueuedAt <= 0 {
		p.QueuedAt = time.Now().UnixMilli()
	}
	var model, mode any
	if p.Model != nil {
		model = *p.Model
	}
	if p.PermissionMode != nil {
		mode = *p.PermissionMode
	}
	// The insert and the position read share one transaction: a turn boundary can pop the message the instant it is visible, and a second...
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return PendingPrompt{}, fmt.Errorf("begin append pending prompt: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	res, err := tx.ExecContext(ctx, `
		INSERT INTO task_pending_prompts (
			task_id, prompt, agent, model, permission_mode, user_seq, queued_at, position
		) VALUES (?, ?, ?, ?, ?, ?, ?,
			(SELECT COALESCE(MAX(position), 0) + 1 FROM task_pending_prompts WHERE task_id = ?))`,
		p.TaskID, p.Prompt, p.Agent, model, mode, p.UserSeq, p.QueuedAt, p.TaskID)
	if err != nil {
		return PendingPrompt{}, fmt.Errorf("append pending prompt: %w", err)
	}
	id, err := res.LastInsertId()
	if err != nil {
		return PendingPrompt{}, fmt.Errorf("append pending prompt id: %w", err)
	}
	p.ID = id
	if err := tx.QueryRowContext(ctx,
		`SELECT position FROM task_pending_prompts WHERE id = ?`, id).Scan(&p.Position); err != nil {
		return PendingPrompt{}, fmt.Errorf("append pending prompt position: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return PendingPrompt{}, fmt.Errorf("commit append pending prompt: %w", err)
	}
	return p, nil
}

// UndeliveredPromptsMessage is the sentence a report carries when a turn ends without delivering the messages queued behind it.
func UndeliveredPromptsMessage(count int, reason string) string {
	return fmt.Sprintf("%d queued prompt(s) not delivered: %s", count, reason)
}

// pendingPromptsWatermarkTx reads a task's queue inside the caller's transaction: how many messages it holds, and the highest row id among them.
func pendingPromptsWatermarkTx(ctx context.Context, tx *sql.Tx, taskID string) (count int, maxID int64, err error) {
	if err := tx.QueryRowContext(ctx,
		`SELECT COUNT(*), COALESCE(MAX(id), 0) FROM task_pending_prompts WHERE task_id = ?`, taskID,
	).Scan(&count, &maxID); err != nil {
		return 0, 0, fmt.Errorf("read pending prompt watermark: %w", err)
	}
	return count, maxID, nil
}

// ListPendingPrompts returns a task's queued messages in delivery order.
func (s *Store) ListPendingPrompts(ctx context.Context, taskID string) ([]PendingPrompt, error) {
	return listPendingPromptsQ(ctx, s.db, "list pending prompts", taskID)
}

// PopPendingPrompt removes and returns the next queued message for a task, in delivery order.
func (s *Store) PopPendingPrompt(ctx context.Context, taskID string) (PendingPrompt, bool, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return PendingPrompt{}, false, fmt.Errorf("begin pop pending prompt: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	p, err := scanPendingPrompt(tx.QueryRowContext(ctx, `SELECT `+pendingPromptColumns+`
		FROM task_pending_prompts WHERE task_id = ? ORDER BY position ASC, id ASC LIMIT 1`, taskID))
	if errors.Is(err, sql.ErrNoRows) {
		return PendingPrompt{}, false, nil
	}
	if err != nil {
		return PendingPrompt{}, false, fmt.Errorf("read pending prompt head: %w", err)
	}
	if _, err := tx.ExecContext(ctx, `DELETE FROM task_pending_prompts WHERE id = ?`, p.ID); err != nil {
		return PendingPrompt{}, false, fmt.Errorf("pop pending prompt: %w", err)
	}
	if err := tx.Commit(); err != nil {
		return PendingPrompt{}, false, fmt.Errorf("commit pop pending prompt: %w", err)
	}
	return p, true, nil
}

// SetPendingPromptOrder rewrites a task's delivery order and returns the whole queue in the new order.
func (s *Store) SetPendingPromptOrder(ctx context.Context, taskID string, ids []int64) ([]PendingPrompt, error) {
	if strings.TrimSpace(taskID) == "" {
		return nil, fmt.Errorf("pending prompt task_id is required")
	}
	seen := make(map[int64]bool, len(ids))
	for _, id := range ids {
		if id <= 0 {
			return nil, fmt.Errorf("%w: id %d is not a row id", ErrPromptOrderInvalid, id)
		}
		if seen[id] {
			return nil, fmt.Errorf("%w: id %d appears twice", ErrPromptOrderInvalid, id)
		}
		seen[id] = true
	}

	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("begin reorder pending prompts: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	var taskExists int
	if err := tx.QueryRowContext(ctx,
		`SELECT COUNT(*) FROM tasks WHERE id = ?`, taskID).Scan(&taskExists); err != nil {
		return nil, fmt.Errorf("read pending prompt order task: %w", err)
	}
	if taskExists == 0 {
		return nil, fmt.Errorf("reorder pending prompts: %w", ErrNotFound)
	}

	existingIDs, err := queryAll(ctx, tx, "read pending prompt order", scanInt64,
		`SELECT id FROM task_pending_prompts WHERE task_id = ?`, taskID)
	if err != nil {
		return nil, err
	}
	queued := make(map[int64]bool, len(existingIDs))
	for _, id := range existingIDs {
		queued[id] = true
	}

	for _, id := range ids {
		if !queued[id] {
			return nil, fmt.Errorf("%w: id %d is not queued", ErrConflict, id)
		}
	}
	if len(ids) != len(queued) {
		return nil, fmt.Errorf("%w: the list is missing a queued message", ErrConflict)
	}

	for i, id := range ids {
		res, err := tx.ExecContext(ctx,
			`UPDATE task_pending_prompts SET position = ? WHERE id = ? AND task_id = ?`,
			int64(i+1), id, taskID)
		if err != nil {
			return nil, fmt.Errorf("write pending prompt position: %w", err)
		}
		changed, err := res.RowsAffected()
		if err != nil {
			return nil, fmt.Errorf("count pending prompt position: %w", err)
		}
		if changed != 1 {
			// The row left the queue after the read above. Roll back the
			// positions already written rather than answer with a half-order.
			return nil, fmt.Errorf("%w: id %d is not queued", ErrConflict, id)
		}
	}

	ordered, err := listPendingPromptsQ(ctx, tx, "read reordered pending prompts", taskID)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("commit reorder pending prompts: %w", err)
	}
	return ordered, nil
}

func listPendingPromptsQ(ctx context.Context, q queryRunner, op, taskID string) ([]PendingPrompt, error) {
	return queryAll(ctx, q, op, scanPendingPrompt,
		`SELECT `+pendingPromptColumns+` FROM task_pending_prompts WHERE task_id = ? ORDER BY position ASC, id ASC`,
		taskID)
}

// WithdrawPendingPrompt removes one queued message and writes the transcript note that says it will not be delivered, returning the event for the caller to publish.
func (s *Store) WithdrawPendingPrompt(ctx context.Context, taskID string, id int64) (*Event, bool, error) {
	if strings.TrimSpace(taskID) == "" {
		return nil, false, fmt.Errorf("pending prompt task_id is required")
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, false, fmt.Errorf("withdraw pending prompt: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	res, err := tx.ExecContext(ctx,
		`DELETE FROM task_pending_prompts WHERE id = ? AND task_id = ?`, id, taskID)
	if err != nil {
		return nil, false, fmt.Errorf("withdraw pending prompt: %w", err)
	}
	removed, err := res.RowsAffected()
	if err != nil {
		return nil, false, fmt.Errorf("withdraw pending prompt count: %w", err)
	}
	if removed == 0 {
		if err := tx.Commit(); err != nil {
			return nil, false, fmt.Errorf("withdraw pending prompt: %w", err)
		}
		return nil, false, nil
	}
	payload, _ := json.Marshal(map[string]any{
		"code":     "prompt_withdrawn",
		"message":  "A queued message was withdrawn before it was sent",
		"severity": "info",
	})
	ev, err := appendEventTx(ctx, tx, taskID, "notice", payload)
	if err != nil {
		return nil, false, err
	}
	if err := tx.Commit(); err != nil {
		return nil, false, fmt.Errorf("withdraw pending prompt: %w", err)
	}
	return &ev, true, nil
}

// DiscardPendingPrompts drops a task's whole queue and writes the transcript report that says how many messages went with it, returning the event for the caller to publish.
func (s *Store) DiscardPendingPrompts(ctx context.Context, taskID string) (*Event, error) {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, fmt.Errorf("discard pending prompts: %w", err)
	}
	defer func() { _ = tx.Rollback() }()

	res, err := tx.ExecContext(ctx, `DELETE FROM task_pending_prompts WHERE task_id = ?`, taskID)
	if err != nil {
		return nil, fmt.Errorf("clear pending prompts: %w", err)
	}
	changed, err := res.RowsAffected()
	if err != nil {
		return nil, fmt.Errorf("clear pending prompts count: %w", err)
	}
	if changed == 0 {
		if err := tx.Commit(); err != nil {
			return nil, fmt.Errorf("discard pending prompts: %w", err)
		}
		return nil, nil
	}
	payload, _ := json.Marshal(map[string]any{
		"message": fmt.Sprintf("%d queued prompt(s) discarded with the canceled task", changed),
		"count":   int(changed),
	})
	ev, err := appendEventTx(ctx, tx, taskID, "error", payload)
	if err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, fmt.Errorf("discard pending prompts: %w", err)
	}
	return &ev, nil
}

func nullableStringPtr(v sql.NullString) *string {
	if !v.Valid {
		return nil
	}
	s := v.String
	return &s
}
