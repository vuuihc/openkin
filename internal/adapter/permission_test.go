package adapter

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

type noopAdapter struct{}

func (noopAdapter) Start(context.Context, TaskSpec) (RunHandle, error) { return nil, nil }

func TestPermissionAndCwdValidation(t *testing.T) {
	for in, want := range map[string]string{
		"": PermissionDefault, "default": PermissionDefault, "weird": PermissionDefault,
		"accept_edits": PermissionAcceptEdits, "acceptEdits": PermissionAcceptEdits, "accept-edits": PermissionAcceptEdits,
		"yolo": PermissionYOLO, "bypass": PermissionYOLO, "bypassPermissions": PermissionYOLO, "dangerously-skip-permissions": PermissionYOLO,
	} {
		if got := NormalizePermissionMode(in); got != want {
			t.Fatalf("NormalizePermissionMode(%q)=%q want %q", in, got, want)
		}
	}
	for mode, want := range map[string]bool{
		PermissionDefault: false, "": false, PermissionAcceptEdits: false, "acceptEdits": false,
		PermissionYOLO: true, "bypassPermissions": true, "dangerously-skip-permissions": true,
	} {
		if got := AutoApprovesAll(noopAdapter{}, mode); got != want {
			t.Fatalf("AutoApprovesAll(%q)=%v want %v", mode, got, want)
		}
	}

	dir := t.TempDir()
	f, err := os.CreateTemp(dir, "file")
	if err != nil {
		t.Fatal(err)
	}
	f.Close()
	wrapped := WithCwdValidation(noopAdapter{})
	for _, tc := range []struct {
		name, cwd string
		wantErr   bool
	}{
		{"valid dir", dir, false},
		{"missing", filepath.Join(dir, "nonexistent"), true},
		{"file", f.Name(), true},
	} {
		if _, err := wrapped.Start(context.Background(), TaskSpec{Cwd: tc.cwd}); (err != nil) != tc.wantErr {
			t.Fatalf("%s: err=%v wantErr=%v", tc.name, err, tc.wantErr)
		}
	}
}

func TestRateLimitDetection(t *testing.T) {
	for _, tc := range []struct {
		in   string
		want bool
	}{
		{"rate limited (HTTP 429)", true},
		{"You've hit your usage limit. Try again in 30 minutes.", true},
		{"HTTP 429 Too Many Requests", true},
		{"quota exceeded for this organization", true},
		{"connection reset by peer", false},
		{"model does not exist", false},
		{"", false},
	} {
		if _, ok := DetectRateLimitMessage(tc.in); ok != tc.want {
			t.Fatalf("DetectRateLimitMessage(%q)=%v want %v", tc.in, ok, tc.want)
		}
	}

	if info, ok := DetectRateLimitMessage("rate limited " + strings.Repeat("x", 400)); !ok || len([]rune(info.Message)) > 250 {
		t.Fatalf("shortening failed: ok=%v len=%d", ok, len([]rune(info.Message)))
	}

	rfc := "2026-07-25T12:00:00Z"
	wantRFC, _ := time.Parse(time.RFC3339, rfc)
	if got := ParseRateLimitReset(`reset_at=1710000000`); got != 1710000000 {
		t.Fatalf("unix sec=%d", got)
	}
	if got := ParseRateLimitReset(`resetsAt: 1710000000000`); got != 1710000000 {
		t.Fatalf("unix ms=%d", got)
	}
	if got := ParseRateLimitReset("resets at " + rfc); got != wantRFC.Unix() {
		t.Fatalf("rfc3339=%d want %d", got, wantRFC.Unix())
	}
	before := time.Now().Unix()
	if got := ParseRateLimitReset("try again in 5 minutes"); got < before+4*60 || got > time.Now().Unix()+6*60 {
		t.Fatalf("relative=%d", got)
	}

	rawStruct, _ := json.Marshal(map[string]any{"kind": "rate_limited", "message": "Claude 5h limit", "reset_at": 1710000000, "provider": "claude"})
	if info, ok := DetectRateLimitPayload(rawStruct); !ok || info.Kind != RateLimitKind || info.ResetAt != 1710000000 || info.Provider != "claude" {
		t.Fatalf("structured=%+v ok=%v", info, ok)
	}
	for _, tc := range []struct {
		status string
		want   bool
	}{{"rejected", true}, {"allowed", false}, {"allowed_warning", false}} {
		raw, _ := json.Marshal(map[string]any{"type": "rate_limit_event", "rate_limit_info": map[string]any{"status": tc.status, "resetsAt": float64(1710000000), "window": "5h"}})
		info, ok := DetectRateLimitPayload(raw)
		if ok != tc.want || (ok && (info.ResetAt != 1710000000 || info.Window != "5h" || info.Provider != "claude")) {
			t.Fatalf("status=%q ok=%v info=%+v", tc.status, ok, info)
		}
	}

	if out := EnrichErrorPayload(map[string]any{"message": "HTTP 429 rate limited"}); out["kind"] != RateLimitKind {
		t.Fatalf("enrich=%v", out)
	}
	if out := EnrichErrorPayload(map[string]any{"message": "plain failure"}); out["kind"] != nil {
		t.Fatalf("unexpected kind=%v", out)
	}
}
