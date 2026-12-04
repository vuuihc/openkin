package adapter

import (
	"os"
	"path/filepath"
	"testing"
)

func TestCapabilityFileLifecycleAndEnv(t *testing.T) {
	for _, tc := range []struct{ dir, tok string }{{"", "tok"}, {t.TempDir(), ""}} {
		if _, err := WriteCapabilityFile(tc.dir, tc.tok); err == nil {
			t.Fatalf("expected error for dir=%q tok=%q", tc.dir, tc.tok)
		}
	}

	path, err := WriteCapabilityFile(t.TempDir(), "test-token-value")
	if err != nil || path == "" {
		t.Fatalf("write: path=%q err=%v", path, err)
	}
	if data, err := os.ReadFile(path); err != nil || string(data) != "test-token-value" {
		t.Fatalf("read=%q err=%v", data, err)
	}
	RemoveCapabilityFile(path)
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatal("expected removed file")
	}
	RemoveCapabilityFile(filepath.Join(t.TempDir(), "nonexistent"))

	if env := CapabilityFileEnv("/path/to/token"); env == nil || env[EnvKinExecutionToken] != "/path/to/token" {
		t.Fatalf("env=%v", env)
	}
	if env := CapabilityFileEnv(""); env != nil {
		t.Fatalf("expected nil env, got %v", env)
	}
}
