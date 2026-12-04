package detect

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func stubHome(t *testing.T) string {
	t.Helper()
	home := t.TempDir()
	old := HomeDir
	HomeDir = func() (string, error) { return home, nil }
	t.Cleanup(func() { HomeDir = old })
	return home
}

func TestScanCatalogAndInstallURLs(t *testing.T) {
	dir := t.TempDir()
	for _, name := range []string{"claude", "codex"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte("#!/bin/sh\n"), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	t.Setenv("PATH", dir)
	for _, k := range []string{"KIN_CLAUDE_BIN", "KIN_CODEX_BIN"} {
		t.Setenv(k, "")
	}
	oldLook := LookPath
	LookPath = func(file string) (string, error) {
		p := filepath.Join(dir, file)
		if _, err := os.Stat(p); err == nil {
			return p, nil
		}
		return "", os.ErrNotExist
	}
	t.Cleanup(func() { LookPath = oldLook })

	byID := map[string]Info{}
	for _, item := range Scan("") {
		byID[item.ID] = item
	}
	if c := byID["claude-code"]; !c.Installed || !c.Available || !c.Default {
		t.Fatalf("claude-code=%+v", c)
	}
	if !byID["codex"].Installed || byID["antigravity-acp"].Installed {
		t.Fatalf("codex=%+v agy=%+v", byID["codex"], byID["antigravity-acp"])
	}
	for _, item := range Scan("codex") {
		if (item.ID == "codex" && !item.Default) || (item.ID == "claude-code" && item.Default) {
			t.Fatalf("unexpected default for codex pref: %+v", item)
		}
	}

	cat := SkillsDiscoveryCatalog()
	valid := map[string]bool{}
	for _, sp := range cat {
		valid[sp.ID] = true
		if InstallURL(sp.ID) == "" {
			t.Errorf("catalog entry %q missing InstallURL", sp.ID)
		}
	}
	for _, id := range []string{"claude-code", "codex", "claude-acp", "codex-acp", "antigravity-acp", "pi-acp", "cursor"} {
		if !valid[id] {
			t.Fatalf("missing %s in discovery catalog", id)
		}
	}
	for id := range installURLs {
		if !valid[id] {
			t.Errorf("installURLs key %q matches no catalog id", id)
		}
	}
	if InstallURL("definitely-not-an-agent") != "" || InstallURL("") != "" {
		t.Fatal("expected empty InstallURL for unknown/empty")
	}

	home := stubHome(t)
	if err := os.MkdirAll(filepath.Join(home, ".cursor"), 0o755); err != nil {
		t.Fatal(err)
	}
	LookPath = func(string) (string, error) { return "", os.ErrNotExist }
	if !IsLocallyPresent("cursor") || IsLocallyPresent("definitely-not-an-agent-xyz") {
		t.Fatal("unexpected IsLocallyPresent")
	}
	if sp, ok := DiscoverySpecFor("claude-code"); !ok || sp.SessionMode != "native" || len(sp.SessionRoots) != 1 {
		t.Fatalf("claude-code spec=%+v ok=%v", sp, ok)
	}
}

func TestManagementAuthVersionAndCache(t *testing.T) {
	home := stubHome(t)
	cred := filepath.Join(home, ".claude", ".credentials.json")
	if err := os.MkdirAll(filepath.Dir(cred), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(cred, []byte(`{"token":"x"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if st, det := CheckAuth("claude-code"); st != "signed_in" || det != cred {
		t.Fatalf("claude auth=%q %q", st, det)
	}
	if st, _ := CheckAuth("codex"); st != "not_signed_in" {
		t.Fatalf("codex auth=%q", st)
	}
	if st, det := CheckAuth("no-such-agent"); st != "unknown" || det != "" {
		t.Fatalf("unknown auth=%q %q", st, det)
	}

	oldRun := RunVersion
	t.Cleanup(func() { RunVersion = oldRun })

	RunVersion = func(ctx context.Context, binary, flag string) (string, error) {
		if binary != "/bin/fake" || flag != "--version" {
			t.Fatalf("binary=%q flag=%q", binary, flag)
		}
		return "fake 1.2.3", nil
	}
	if got, err := CheckVersion(context.Background(), "/bin/fake", ""); err != nil || got != "fake 1.2.3" {
		t.Fatalf("CheckVersion=%q err=%v", got, err)
	}

	RunVersion = func(ctx context.Context, _, _ string) (string, error) { <-ctx.Done(); return "", ctx.Err() }
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	if _, err := CheckVersion(ctx, "/bin/slow", "--version"); err == nil {
		t.Fatal("expected timeout error")
	}

	calls := 0
	RunVersion = func(context.Context, string, string) (string, error) { calls++; return "v9", nil }
	rows := ScanManagement([]Info{
		{ID: "claude-code", Binary: "/usr/bin/claude", Installed: true, Available: true},
		{ID: "cursor", Installed: false},
	})
	if len(rows) != 2 || rows[0].InstallCmd == "" || rows[0].Version != "v9" || rows[1].Version != "" {
		t.Fatalf("rows=%+v", rows)
	}

	calls = 0
	c := NewManagementCache(50 * time.Millisecond)
	agents := []Info{{ID: "codex", Binary: "/bin/codex", Installed: true}}
	key := ManagementCacheKey(agents)
	_ = c.Get(key, agents)
	_ = c.Get(key, agents)
	if calls != 1 {
		t.Fatalf("calls=%d want 1", calls)
	}
	c.Invalidate()
	_ = c.Get(key, agents)
	if calls != 2 {
		t.Fatalf("calls=%d want 2", calls)
	}
	time.Sleep(60 * time.Millisecond)
	_ = c.Get(key, agents)
	if calls != 3 {
		t.Fatalf("calls=%d want 3", calls)
	}
}
