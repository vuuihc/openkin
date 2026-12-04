package server

import (
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"testing"

	"github.com/vuuihc/openkin/internal/adapter"
	authsvc "github.com/vuuihc/openkin/internal/auth"
	"github.com/vuuihc/openkin/internal/remote"
	"github.com/vuuihc/openkin/internal/store"
)

func captureStdout(t *testing.T, f func()) string {
	t.Helper()
	old := os.Stdout
	r, w, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	os.Stdout = w
	done := make(chan string, 1)
	go func() {
		var buf bytes.Buffer
		_, _ = io.Copy(&buf, r)
		done <- buf.String()
	}()
	f()
	os.Stdout = old
	_ = w.Close()
	return <-done
}

func emptyHub(t *testing.T) (dir, dbPath string) {
	t.Helper()
	dir = t.TempDir()
	t.Setenv(remote.StateDirEnv, dir)
	t.Setenv("KIN_DOMAIN", "")
	dbPath = filepath.Join(dir, "kin.db")
	st, err := store.Open(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	_ = st.Close()
	return dir, dbPath
}

func claimedHub(t *testing.T) *store.Store {
	t.Helper()
	_, dbPath := emptyHub(t)
	st, err := store.Open(dbPath)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.Close() })
	ctx := context.Background()
	accounts := authsvc.New(st, authsvc.Config{})
	code, err := accounts.IssueBootstrapCode(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := accounts.ClaimWithPassword(ctx, code, "owner@example.com", "hunter2hunter2", "Owner", authsvc.SessionMeta{}); err != nil {
		t.Fatal(err)
	}
	return st
}

func testHub(t *testing.T, domain string) *remote.Hub {
	t.Helper()
	hub, err := remote.NewHub(remote.HubConfig{Domain: domain, StateDir: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = hub.Close() })
	return hub
}

type stubRunner struct{}

func (stubRunner) Start(context.Context, adapter.TaskSpec) (adapter.RunHandle, error) {
	return nil, errors.New("stub runner")
}

type bypassingRunner struct{}

func (bypassingRunner) Start(context.Context, adapter.TaskSpec) (adapter.RunHandle, error) {
	return nil, errors.New("blocked by ceiling")
}

func (bypassingRunner) AutoApprovesAll(mode string) bool {
	m := adapter.NormalizePermissionMode(mode)
	return m == adapter.PermissionAcceptEdits || m == adapter.PermissionYOLO
}

type unattendedRunner struct{}

func (unattendedRunner) Start(context.Context, adapter.TaskSpec) (adapter.RunHandle, error) {
	return nil, errors.New("blocked by ceiling")
}

func (unattendedRunner) AutoApprovesAll(string) bool { return true }
