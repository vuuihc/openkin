package server

import (
	"errors"
	"io/fs"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/api"
	"github.com/vuuihc/openkin/internal/daemonlock"
	"github.com/vuuihc/openkin/internal/remote"
	"github.com/vuuihc/openkin/internal/terminal"
)

func TestServeFlagsAndCheckoutRoot(t *testing.T) {
	for _, tc := range []struct {
		name  string
		args  []string
		check func(*testing.T, ServeFlags)
	}{
		{"defaults", nil, func(t *testing.T, f ServeFlags) {
			if f.Role != RoleStandalone {
				t.Fatalf("role=%q", f.Role)
			}
		}},
		{"lan port", []string{"--lan", "--port", "8888"}, func(t *testing.T, f ServeFlags) {
			if !f.LAN || f.Port != 8888 {
				t.Fatalf("%+v", f)
			}
		}},
		{"tailscale", []string{"--tailscale", "--ts-control-url", "https://hs.example"}, func(t *testing.T, f ServeFlags) {
			if !f.Tailscale || f.TSControlURL != "https://hs.example" {
				t.Fatalf("%+v", f)
			}
		}},
		{"relay+lan", []string{"--lan", "--relay", "wss://relay.example.com"}, func(t *testing.T, f ServeFlags) {
			if !f.LAN || f.RelayURL != "wss://relay.example.com" {
				t.Fatalf("%+v", f)
			}
		}},
		{"hub behind proxy", []string{"--role", "hub", "--domain", "Kin.Example.com", "--acme-email", "me@example.com", "--behind-proxy"}, func(t *testing.T, f ServeFlags) {
			if f.Role != RoleHub || f.Domain != "Kin.Example.com" || !f.BehindProxy {
				t.Fatalf("%+v", f)
			}
		}},
	} {
		f, err := ParseServeFlags(tc.args)
		if err != nil {
			t.Fatalf("%s: %v", tc.name, err)
		}
		tc.check(t, f)
	}

	for _, bad := range [][]string{
		{"--funnel"}, {"--tailscale", "--funnel", "--ts-control-url", "https://example.com"},
		{"--role", "hub"}, {"--domain", "kin.example.com"}, {"--role", "node"},
	} {
		if _, err := ParseServeFlags(bad); err == nil {
			t.Errorf("ParseServeFlags(%v) expected error", bad)
		}
	}

	if m := networkMode(ServeFlags{RelayURL: "wss://r"}); !strings.Contains(m, "relay") || !strings.Contains(m, "loopback") {
		t.Fatalf("networkMode=%q", m)
	}
	if m := networkMode(ServeFlags{LAN: true, RelayURL: "wss://r"}); !strings.Contains(m, "relay") || !strings.Contains(m, "lan") {
		t.Fatalf("networkMode=%q", m)
	}

	stateDir := filepath.Join(string(filepath.Separator), "state", "kin")
	for _, tc := range []struct{ declared, want string }{
		{"", filepath.Join(stateDir, "checkouts")}, {"  ", filepath.Join(stateDir, "checkouts")},
		{"off", ""}, {"OFF", ""}, {stateDir + "/clones", stateDir + "/clones"},
	} {
		if got, err := resolveCheckoutRoot(stateDir, tc.declared); err != nil || got != tc.want {
			t.Fatalf("resolveCheckoutRoot(%q)=(%q,%v) want %q", tc.declared, got, err, tc.want)
		}
	}
	if got, err := resolveCheckoutRoot(stateDir, "clones"); err != nil || !filepath.IsAbs(got) {
		t.Fatalf("relative=(%q,%v)", got, err)
	}
}

func TestServeLockStaticAndTerminal(t *testing.T) {
	t.Run("refuses held lock and releases on bind failure", func(t *testing.T) {
		dir := t.TempDir()
		t.Setenv(remote.StateDirEnv, dir)
		holder, err := daemonlock.Acquire(dir)
		if err != nil {
			t.Fatal(err)
		}
		occ, _ := net.Listen("tcp", "127.0.0.1:0")
		defer occ.Close()
		port := occ.Addr().(*net.TCPAddr).Port

		done := make(chan error, 1)
		go func() { done <- ServeWith("test", ServeFlags{Port: port}) }()
		select {
		case serveErr := <-done:
			var held *daemonlock.HeldError
			if !errors.Is(serveErr, daemonlock.ErrHeld) || !errors.As(serveErr, &held) || held.StateDir != dir {
				t.Fatalf("serveErr=%v", serveErr)
			}
		case <-time.After(10 * time.Second):
			t.Fatal("ServeWith hung despite held lock")
		}
		holder.Close()
		for _, f := range []string{"kin.db", "token"} {
			if _, err := os.Stat(filepath.Join(dir, f)); !errors.Is(err, fs.ErrNotExist) {
				t.Errorf("%s exists: %v", f, err)
			}
		}

		dir2 := t.TempDir()
		t.Setenv(remote.StateDirEnv, dir2)
		t.Setenv("KIN_PORT", strconv.Itoa(port))
		go func() { done <- ServeWith("test", ServeFlags{Port: port}) }()
		select {
		case serveErr := <-done:
			if serveErr == nil {
				t.Fatal("expected listen error")
			}
		case <-time.After(60 * time.Second):
			t.Fatal("ServeWith hung on listen failure")
		}
		lock, err := daemonlock.Acquire(dir2)
		if err != nil {
			t.Fatalf("lock not released: %v", err)
		}
		_ = lock.Close()
	})

	for _, tc := range []struct {
		path       string
		serveIndex bool
		want       string
	}{
		{"/assets/index-DnLkFirt.js", false, "public, max-age=31536000, immutable"},
		{"/assets/index-DiEZdwgh.css", false, "public, max-age=31536000, immutable"},
		{"/", true, "no-cache"}, {"/index.html", true, "no-cache"}, {"/sessions", true, "no-cache"},
		{"/manifest.webmanifest", false, "no-cache"}, {"/icons/icon-192.png", false, ""},
	} {
		if got := staticCacheControl(tc.path, tc.serveIndex); got != tc.want {
			t.Errorf("staticCacheControl(%q,%v)=%q want %q", tc.path, tc.serveIndex, got, tc.want)
		}
	}

	mgr := newTerminalManager(func() []terminal.Profile { return []terminal.Profile{{ID: "sh", Name: "sh", Executable: "/bin/sh"}} })
	srv := &api.Server{Terminals: mgr}
	if srv.Terminals != mgr || mgr.Close() != nil {
		t.Fatal("terminal manager mismatch")
	}
	if _, err := srv.Terminals.Create(terminal.CreateRequest{ProfileID: "sh", Cwd: t.TempDir(), Cols: 80, Rows: 24}); !errors.Is(err, terminal.ErrClosed) {
		t.Fatalf("after Close err=%v", err)
	}
}
