package store

import (
	"context"
	"database/sql"
	"fmt"
	"path/filepath"
	"testing"
)

func openTestStore(t *testing.T) *Store {
	t.Helper()
	s, err := Open(":memory:")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	return s
}

func openTempStore(t *testing.T) (*Store, string) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "kin.db")
	return reopenTestStore(t, path), path
}

func reopenTestStore(t *testing.T, path string) *Store {
	t.Helper()
	s, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = s.Close() })
	return s
}

func reopenAfterSQL(t *testing.T, s *Store, path, query string, args ...any) *Store {
	t.Helper()
	if _, err := s.DB().ExecContext(context.Background(), query, args...); err != nil {
		t.Fatal(err)
	}
	if err := s.Close(); err != nil {
		t.Fatal(err)
	}
	return reopenTestStore(t, path)
}

func openSQLite(path string) (*sql.DB, error) {
	db, err := sql.Open("sqlite", path)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	if _, err := db.Exec(`PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;`); err != nil {
		_ = db.Close()
		return nil, err
	}
	return db, nil
}

func ptr[T any](v T) *T { return &v }

func seedTask(t *testing.T, s *Store, id string, muts ...func(*Task)) Task {
	t.Helper()
	task := Task{
		ID: id, Title: id, Agent: "claude-code", Cwd: "/tmp",
		Prompt: "p", Status: "succeeded", CreatedAt: NowMilli(),
	}
	for _, mut := range muts {
		mut(&task)
	}
	if err := s.InsertTask(context.Background(), task); err != nil {
		t.Fatalf("seed task %s: %v", id, err)
	}
	return task
}

func seedRoutine(t *testing.T, s *Store, id string, muts ...func(*Routine)) Routine {
	t.Helper()
	r := Routine{
		ID: id, Cwd: "/work/app", Agent: "claude-code", Prompt: "go",
		IntervalSecs: 3600, Enabled: true, CreatedAt: 1, NextDueAt: 1, Title: "Nightly",
	}
	for _, mut := range muts {
		mut(&r)
	}
	if err := s.InsertRoutine(context.Background(), r); err != nil {
		t.Fatalf("seed routine %s: %v", id, err)
	}
	return r
}

func seedWorkspace(t *testing.T, s *Store, taskID string, gen int, muts ...func(*WorkspaceGeneration)) WorkspaceGeneration {
	t.Helper()
	now := NowMilli()
	ws := WorkspaceGeneration{
		ID: fmt.Sprintf("%s:g%d", taskID, gen), TaskID: taskID, Generation: gen,
		State: WorkspaceProvisioning, SourceRoot: "/repo", Scope: ".",
		CreatedAt: now, UpdatedAt: now,
	}
	for _, mut := range muts {
		mut(&ws)
	}
	if err := s.InsertWorkspace(context.Background(), ws); err != nil {
		t.Fatalf("seed workspace %s: %v", ws.ID, err)
	}
	return ws
}

func seedOwner(t *testing.T, s *Store) {
	t.Helper()
	if err := s.CreateUserWithIdentity(context.Background(),
		User{ID: "user-1", Email: "owner@example.com", Role: RoleOwner, CreatedAt: 1},
		UserIdentity{ID: "identity-1", UserID: "user-1", Provider: ProviderPassword,
			Subject: "owner@example.com", SecretHash: "hash", CreatedAt: 1},
	); err != nil {
		t.Fatal(err)
	}
}

func seedSession(t *testing.T, s *Store, id, tokenHash, userID string, createdAt, expiresAt int64) {
	t.Helper()
	if err := s.CreateAuthSession(context.Background(), AuthSession{
		ID: id, TokenHash: tokenHash, UserID: userID, CreatedAt: createdAt, ExpiresAt: expiresAt,
	}); err != nil {
		t.Fatal(err)
	}
}

func saveSessionDevice(t *testing.T, s *Store, id, install, token, sessionID string) {
	t.Helper()
	if _, err := s.SavePushDevice(context.Background(), PushDevice{
		ID: id, InstallID: install, Platform: "ios", Token: token,
		Environment: "sandbox", OwnerUserID: "user-1", OwnerSessionID: sessionID,
		CreatedAt: 1000, UpdatedAt: 1000,
	}); err != nil {
		t.Fatal(err)
	}
}

func schemaVersionOf(t *testing.T, s *Store) int {
	t.Helper()
	var v int
	if err := s.db.QueryRow(`PRAGMA user_version`).Scan(&v); err != nil {
		t.Fatalf("read user_version: %v", err)
	}
	return v
}

func tableExists(t *testing.T, s *Store, table string) bool {
	t.Helper()
	var count int
	if err := s.db.QueryRow(
		`SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?`, table).Scan(&count); err != nil {
		t.Fatalf("look up table %s: %v", table, err)
	}
	return count == 1
}

func tableColumns(t *testing.T, s *Store, table string) map[string]bool {
	t.Helper()
	rows, err := s.db.Query(`SELECT name FROM pragma_table_info(?)`, table)
	if err != nil {
		t.Fatalf("read columns of %s: %v", table, err)
	}
	defer rows.Close()
	out := map[string]bool{}
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			t.Fatalf("scan column of %s: %v", table, err)
		}
		out[name] = true
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("iterate columns of %s: %v", table, err)
	}
	return out
}

func failErrorEventWrites(t *testing.T, s *Store) {
	t.Helper()
	if _, err := s.DB().ExecContext(context.Background(), `
		CREATE TRIGGER injected_error_event_failure BEFORE INSERT ON events
		WHEN NEW.type = 'error'
		BEGIN SELECT RAISE(ABORT, 'injected failure'); END`); err != nil {
		t.Fatal(err)
	}
}

func taskHubSeq(t *testing.T, s *Store, taskID string) *int64 {
	t.Helper()
	var seq *int64
	if err := s.db.QueryRow(`SELECT hub_seq FROM tasks WHERE id = ?`, taskID).Scan(&seq); err != nil {
		t.Fatalf("read hub_seq of %s: %v", taskID, err)
	}
	return seq
}

func eventSeqs(t *testing.T, s *Store, taskID string) []int {
	t.Helper()
	rows, err := s.db.Query(`SELECT seq FROM events WHERE task_id = ? ORDER BY seq ASC`, taskID)
	if err != nil {
		t.Fatalf("read event seqs of %s: %v", taskID, err)
	}
	defer rows.Close()
	var out []int
	for rows.Next() {
		var seq int
		if err := rows.Scan(&seq); err != nil {
			t.Fatalf("scan event seq: %v", err)
		}
		out = append(out, seq)
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("iterate event seqs: %v", err)
	}
	return out
}

func sameIDs(got, want []string) bool {
	if len(got) != len(want) {
		return false
	}
	seen := make(map[string]bool, len(got))
	for _, id := range got {
		seen[id] = true
	}
	for _, id := range want {
		if !seen[id] {
			return false
		}
	}
	return true
}
