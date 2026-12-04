package main

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"testing"

	"github.com/vuuihc/openkin/internal/daemonlock"
)

func TestDaemonExitCode(t *testing.T) {
	if stateDirBusyExit != 75 {
		t.Fatalf("stateDirBusyExit = %d, want EX_TEMPFAIL 75", stateDirBusyExit)
	}
	for _, tc := range []struct {
		name string
		err  error
		want int
	}{
		{"held lock", daemonlock.ErrHeld, stateDirBusyExit},
		{"wrapped held lock", fmt.Errorf("serve: %w", &daemonlock.HeldError{StateDir: "/tmp/state", PID: 42}), stateDirBusyExit},
		{"busy supervisor", fmt.Errorf("supervise: %w", errStateDirBusy), stateDirBusyExit},
		{"anything else", errors.New("boom"), 1},
		{"nil", nil, 1},
	} {
		if got := daemonExitCode(tc.err); got != tc.want {
			t.Errorf("%s: daemonExitCode(%v) = %d, want %d", tc.name, tc.err, got, tc.want)
		}
	}
}

func TestExitsWith(t *testing.T) {
	for _, code := range []int{stateDirBusyExit, 1} {
		err := exec.Command("sh", "-c", "exit "+strconv.Itoa(code)).Run()
		if err == nil {
			t.Fatalf("sh -c 'exit %d' reported success", code)
		}
		if got := exitsWith(err, stateDirBusyExit); got != (code == stateDirBusyExit) {
			t.Errorf("exitsWith(exit %d, %d) = %v", code, stateDirBusyExit, got)
		}
	}
	if exitsWith(nil, stateDirBusyExit) {
		t.Error("exitsWith(nil) = true")
	}
}

func TestDaemonCommandsReportTheBusyExit(t *testing.T) {
	read := func(name string) string {
		t.Helper()
		b, err := os.ReadFile(name)
		if err != nil {
			t.Fatal(err)
		}
		return string(b)
	}
	main := read("main.go")
	for name, m := range map[string][2]string{"serve": {`case "serve":`, `case "supervise":`}, "supervise": {`case "supervise":`, `case "token":`}} {
		if s, e := strings.Index(main, m[0]), strings.Index(main, m[1]); s < 0 || e <= s || !strings.Contains(main[s:e], "os.Exit(daemonExitCode(err))") {
			t.Errorf("the %s case does not report the daemon exit code", name)
		}
	}
	if got := strings.Count(main, "os.Exit(daemonExitCode(err))"); got != 2 {
		t.Errorf("main.go reports the daemon exit code %d times, want 2", got)
	}
	sup := read("supervise.go")
	busy := strings.Index(sup, "if exitsWith(err, stateDirBusyExit) {")
	if busy < 0 || strings.Contains(sup, "!exitsWith(err, stateDirBusyExit)") {
		t.Fatal("supervise.go busy check missing or negated")
	}
	if restart := strings.LastIndex(sup, "if attempt == maxSuperviseRestarts"); restart < 0 || busy > restart {
		t.Errorf("the busy check at %d is not before the restart decision at %d", busy, restart)
	}
}
