package node

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"github.com/vuuihc/openkin/internal/attach"
	"github.com/vuuihc/openkin/internal/remote/worker"
)

func imagePrompt(path string) string {
	return "what is this?\n\nAttached image:\n- shot.png: " + path
}

func TestFetcherSuccessPrefixReuseAndMtime(t *testing.T) {
	now := time.Date(2026, 10, 29, 12, 0, 0, 0, time.UTC)
	for _, prefix := range []string{"", "/kin"} {
		t.Run("prefix="+prefix, func(t *testing.T) {
			up := newUploadServer(t, "device-token")
			up.prefix = prefix
			up.put("ab12.png", []byte("png-bytes"))
			f := newFetcher(t, up, func(f *AttachmentFetcher) { f.Now = func() time.Time { return now } })

			hubPath := "/state/uploads/ab12.png"
			taskID := "01J8ZQ6Q2K7YV0J9W1X2Y3Z4AB"
			attachments := []worker.Attachment{{Path: hubPath, Stored: "ab12.png"}}
			prompt := f.Rewrite(context.Background(), taskID, imagePrompt(hubPath), attachments)

			local := filepath.Join(f.dir, taskID, "ab12.png")
			if !strings.Contains(prompt, local) || strings.Contains(prompt, hubPath) || strings.Contains(prompt, "(not transferred") {
				t.Fatalf("prompt = %q", prompt)
			}
			data, err := os.ReadFile(local)
			if err != nil || string(data) != "png-bytes" {
				t.Fatalf("stored=(%q,%v)", data, err)
			}
			// Second fetch reuses cached copy without hitting the hub again.
			f.Rewrite(context.Background(), taskID, imagePrompt(hubPath), attachments)
			if up.requests() != 1 {
				t.Fatalf("hits = %d, want 1", up.requests())
			}
			info, err := os.Stat(filepath.Join(f.dir, taskID))
			if err != nil || info.ModTime().Sub(now) > time.Second || now.Sub(info.ModTime()) > time.Second {
				t.Fatalf("mtime = %v (%v)", info.ModTime(), err)
			}
		})
	}
}

func TestFetcherRefusalsAndSafety(t *testing.T) {
	for _, tc := range []struct {
		name     string
		token    string
		taskID   string
		stored   string
		hubPath  string
		want     string
		wantHits int
	}{
		{
			name: "401 wrong token", token: "wrong", taskID: "task-1", stored: "ab12.png",
			hubPath: "/hub/ab12.png", want: "the hub answered 401 Unauthorized", wantHits: 1,
		},
		{
			name: "404 missing", token: "device-token", taskID: "task-1", stored: "gone.png",
			hubPath: "/state/uploads/gone.png", want: "- shot.png: (not transferred to this computer: the hub answered 404 Not Found", wantHits: 1,
		},
		{
			name: "unsafe stored path", token: "device-token", taskID: "task-1", stored: "../../kin.db",
			hubPath: "/state/uploads/../../kin.db", want: `which is not a single safe path element`, wantHits: 0,
		},
		{
			name: "unsafe task id", token: "device-token", taskID: "../../elsewhere", stored: "ab12.png",
			hubPath: "/hub/ab12.png", want: "the task id is not safe to store files under", wantHits: 0,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			up := newUploadServer(t, "device-token")
			up.put("ab12.png", []byte("x"))
			up.put("../../kin.db", []byte("evil"))
			f := newFetcher(t, up, func(f *AttachmentFetcher) { f.token = tc.token })

			got := f.Rewrite(context.Background(), tc.taskID, imagePrompt(tc.hubPath), []worker.Attachment{
				{Path: tc.hubPath, Stored: tc.stored},
			})
			if !strings.Contains(got, tc.want) || strings.Contains(got, tc.hubPath) {
				t.Fatalf("got = %q, want %q", got, tc.want)
			}
			if up.requests() != tc.wantHits {
				t.Fatalf("hits = %d, want %d", up.requests(), tc.wantHits)
			}
			for _, p := range []string{
				filepath.Join(f.dir, "task-1", tc.stored),
				filepath.Join(f.dir, "kin.db"),
				filepath.Join(filepath.Dir(f.dir), "kin.db"),
			} {
				if _, err := os.Stat(p); !os.IsNotExist(err) {
					t.Fatalf("unexpected file left at %s: %v", p, err)
				}
			}
		})
	}

	// Failure notes are never re-parsed as attachments and clip UTF-8 cleanly.
	for _, reason := range []string{"EOF", "timeout", "404", "the hub answered 404 Not Found", ""} {
		note := notTransferred(reason)
		text, entries := attach.Split("look\n\nAttached image:\n- shot.png: " + note)
		if len(entries) != 0 || !strings.Contains(text, note) {
			t.Fatalf("reason %q -> entries=%v text=%q", reason, entries, text)
		}
	}
	if long := notTransferred(strings.Repeat("图", 300)); !utf8.ValidString(long) {
		t.Fatalf("invalid UTF-8: %q", long)
	}
}

func TestFetcherBoundsSweepAndHubURL(t *testing.T) {
	// Per-file bound enforced for both sized and chunked responses.
	for _, chunked := range []bool{false, true} {
		up := newUploadServer(t, "device-token")
		up.put("ab12.png", []byte("ninebytes"))
		up.chunked = chunked
		f := newFetcher(t, up, func(f *AttachmentFetcher) { f.MaxFile = 8 })
		got := f.Rewrite(context.Background(), "task-1", imagePrompt("/hub/ab12.png"), []worker.Attachment{
			{Path: "/hub/ab12.png", Stored: "ab12.png"},
		})
		if !strings.Contains(got, "over the 8 this machine will take for one file") {
			t.Fatalf("chunked=%v got=%q", chunked, got)
		}
		if _, err := os.Stat(filepath.Join(f.dir, "task-1", "ab12.png")); !os.IsNotExist(err) {
			t.Fatalf("oversize file kept: %v", err)
		}
	}

	// Turn budget across multiple files.
	up := newUploadServer(t, "device-token")
	up.put("aa11.png", []byte("123456"))
	up.put("bb22.png", []byte("123456"))
	f := newFetcher(t, up, func(f *AttachmentFetcher) { f.MaxTotal = 10 })
	got := f.Rewrite(context.Background(), "task-1", "two\n\nAttached files:\n- one.png: /hub/aa11.png\n- two.png: /hub/bb22.png", []worker.Attachment{
		{Path: "/hub/aa11.png", Stored: "aa11.png"},
		{Path: "/hub/bb22.png", Stored: "bb22.png"},
	})
	if !strings.Contains(got, filepath.Join(f.dir, "task-1", "aa11.png")) ||
		!strings.Contains(got, "the rest of this turn's attachment budget is 4 bytes and it is 6") {
		t.Fatalf("turn budget got = %q", got)
	}

	// Sweep removes stale task directories while preserving fresh ones.
	now := time.Date(2026, 10, 29, 12, 0, 0, 0, time.UTC)
	fSweep := newFetcher(t, up, func(f *AttachmentFetcher) {
		f.Now = func() time.Time { return now }
		f.Keep = 24 * time.Hour
	})
	old, fresh := filepath.Join(fSweep.dir, "old-task"), filepath.Join(fSweep.dir, "fresh-task")
	for _, dir := range []string{old, fresh} {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	oldTime := now.Add(-48 * time.Hour)
	if err := os.Chtimes(old, oldTime, oldTime); err != nil {
		t.Fatal(err)
	}
	fSweep.Sweep()
	if _, err := os.Stat(old); !os.IsNotExist(err) {
		t.Fatalf("stale dir survived: %v", err)
	}
	if _, err := os.Stat(fresh); err != nil {
		t.Fatalf("fresh dir removed: %v", err)
	}

	// Constructor URL/dir validation and ws->http mapping.
	for _, hub := range []string{"", "ftp://hub", "https://"} {
		if _, err := NewAttachmentFetcher(hub, "t", t.TempDir()); err == nil {
			t.Fatalf("accepted bad hub %q", hub)
		}
	}
	if _, err := NewAttachmentFetcher("https://kin.example.com", "t", ""); err == nil {
		t.Fatal("accepted empty dir")
	}
	wss, err := NewAttachmentFetcher("wss://kin.example.com/prefix/", "t", t.TempDir())
	if err != nil || wss.base != "https://kin.example.com/prefix" {
		t.Fatalf("wss=(%+v, %v)", wss, err)
	}
}
