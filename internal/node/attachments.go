package node

import (
	"os"
	"path/filepath"
	"strings"

	"github.com/vuuihc/openkin/internal/attach"
	"github.com/vuuihc/openkin/internal/remote/worker"
)

func hubAttachments(prompt, uploadsDir string) []worker.Attachment {
	dir := strings.TrimSpace(uploadsDir)
	if dir == "" || prompt == "" {
		return nil
	}
	dir = filepath.Clean(dir)
	_, entries := attach.Split(prompt)
	if len(entries) == 0 {
		return nil
	}
	out := make([]worker.Attachment, 0, len(entries))
	seen := make(map[string]bool, len(entries))
	for _, entry := range entries {
		if len(out) == worker.MaxAttachments {
			break
		}
		// Clean for the containment check; keep the raw text for the rewrite,
		// which replaces exactly what the prompt contains.
		path := filepath.Clean(entry.Path)
		if seen[path] || filepath.Dir(path) != dir {
			continue
		}
		name := filepath.Base(path)
		if !worker.SafeAttachmentName(name) {
			continue
		}
		info, err := os.Stat(path)
		if err != nil || !info.Mode().IsRegular() {
			continue
		}
		seen[path] = true
		out = append(out, worker.Attachment{Path: entry.Path, Stored: name})
	}
	return out
}
