//go:build darwin || linux

package server

import (
	"bytes"
	"context"
	"fmt"
	"os"
	"os/exec"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"
)

var stampShape = regexp.MustCompile(`^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3} `)

func stampCount(s string) int { return strings.Count(s, time.Now().Format("2006-")) }

type lockedBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (l *lockedBuffer) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.buf.Write(p)
}

func TestTimestampWriterAndStderr(t *testing.T) {
	if os.Getenv("KIN_TIMESTAMP_CHILD") != "" {
		timestampStderr()
		fmt.Fprintf(os.Stderr, "kin: node: connected\npartial that")
		fmt.Fprintf(os.Stderr, " completes\n")
		flushTimestampStderr()
		if _, err := fmt.Fprintf(os.Stderr, "kin: after flush\n"); err != nil {
			os.Exit(3)
		}
		return
	}

	var out bytes.Buffer
	w := newTimestampWriter(&out)
	w.Write([]byte("kin: node: conn"))
	w.Write([]byte("ected\n\nkin: node: done\n"))
	got := out.String()
	if !strings.Contains(got, " kin: node: connected\n") || stampCount(got) != 2 {
		t.Fatalf("partial/blank=%q", got)
	}

	var lbuf lockedBuffer
	lw := newTimestampWriter(&lbuf)
	var wg sync.WaitGroup
	for g := 0; g < 4; g++ {
		wg.Add(1)
		go func(g int) {
			defer wg.Done()
			for i := 0; i < 50; i++ {
				fmt.Fprintf(lw, "g%d %d\n", g, i)
			}
		}(g)
	}
	wg.Wait()
	for _, line := range strings.Split(strings.TrimSuffix(lbuf.buf.String(), "\n"), "\n") {
		if !stampShape.MatchString(line) {
			t.Fatalf("bad concurrent line: %q", line)
		}
	}

	logPath := t.TempDir() + "/node.log"
	f, err := os.Create(logPath)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, os.Args[0], "-test.run", "^"+t.Name()+"$")
	cmd.Env = append(os.Environ(), "KIN_TIMESTAMP_CHILD=1")
	cmd.Stderr = f
	if err := cmd.Run(); err != nil {
		t.Fatalf("child: %v", err)
	}
	_ = f.Close()
	data, _ := os.ReadFile(logPath)
	text := string(data)
	if stampCount(text) != 2 || !strings.Contains(text, "kin: node: connected") || !strings.Contains(text, "partial that completes") ||
		strings.Index(text, "kin: node: connected") > strings.Index(text, "partial that completes") || strings.Contains(text, "kin: after flush") {
		t.Fatalf("stderr log=%q", text)
	}
}
