package worker

import (
	"strings"
	"testing"
)

func TestSafeNamesAndTaskIDs(t *testing.T) {
	for name, want := range map[string]bool{
		"ab12cd34ef56.png": true, "ab12cd34ef56": true, "notes.md": true,
		"shot (1).png": true, "说明.md": true, strings.Repeat("a", 128): true,
		"": false, ".": false, "..": false, "../secret": false, "a/b.png": false,
		`a\b.png`: false, "a..b.png": false, "a\x00.png": false, "a\nb.png": false,
		"文档/说明.md": false, strings.Repeat("a", 129): false,
	} {
		if got := SafeAttachmentName(name); got != want {
			t.Fatalf("SafeAttachmentName(%q) = %v, want %v", name, got, want)
		}
	}
	for id, want := range map[string]bool{
		"01J8ZQ6Q2K7YV0J9W1X2Y3Z4AB": true, "task-1": true, "task_1.run": true,
		"": false, ".": false, "..": false, "../task": false, "a/b": false,
		"a b": false, "任务": false, strings.Repeat("a", 129): false,
	} {
		if got := SafeTaskID(id); got != want {
			t.Fatalf("SafeTaskID(%q) = %v, want %v", id, got, want)
		}
	}
}
