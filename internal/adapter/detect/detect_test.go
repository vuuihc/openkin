package detect

import (
	"os"
	"path/filepath"
	"testing"
)

func TestScanMarksInstalledAndDefault(t *testing.T) {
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

	list := Scan("")
	byID := make(map[string]Info, len(list))
	for _, item := range list {
		byID[item.ID] = item
	}
	if claude := byID["claude-code"]; !claude.Installed || !claude.Available || !claude.Default {
		t.Fatalf("unexpected claude-code: %+v", claude)
	}
	if codex := byID["codex"]; !codex.Installed {
		t.Fatalf("unexpected codex: %+v", codex)
	}
	if agy := byID["antigravity-acp"]; agy.Installed {
		t.Fatalf("expected antigravity-acp missing: %+v", agy)
	}

	listCodex := Scan("codex")
	for _, item := range listCodex {
		if item.ID == "codex" && !item.Default {
			t.Fatalf("expected codex default")
		}
		if item.ID == "claude-code" && item.Default {
			t.Fatalf("claude should not be default when pref=codex")
		}
	}
}

func TestSkillsCatalogAndPresence(t *testing.T) {
	cat := SkillsDiscoveryCatalog()
	want := map[string]bool{
		"claude-code":     false,
		"codex":           false,
		"claude-acp":      false,
		"codex-acp":       false,
		"antigravity-acp": false,
		"pi-acp":          false,
		"cursor":          false,
	}
	for _, entry := range cat {
		if _, ok := want[entry.ID]; ok {
			want[entry.ID] = true
		}
	}
	for id, found := range want {
		if !found {
			t.Fatalf("missing %s in discovery catalog", id)
		}
	}

	home := t.TempDir()
	if err := os.MkdirAll(filepath.Join(home, ".cursor"), 0o755); err != nil {
		t.Fatal(err)
	}
	oldHome := HomeDir
	HomeDir = func() (string, error) { return home, nil }
	t.Cleanup(func() { HomeDir = oldHome })

	oldLook := LookPath
	LookPath = func(string) (string, error) { return "", os.ErrNotExist }
	t.Cleanup(func() { LookPath = oldLook })

	if !IsLocallyPresent("cursor") {
		t.Fatal("IsLocallyPresent(cursor) = false")
	}
	if IsLocallyPresent("definitely-not-an-agent-xyz") {
		t.Fatal("unexpected presence")
	}
	claudeSpec, ok := DiscoverySpecFor("claude-code")
	if !ok || claudeSpec.SessionMode != "native" || len(claudeSpec.SessionRoots) != 1 {
		t.Fatalf("unexpected claude-code spec: %+v ok=%v", claudeSpec, ok)
	}
}
