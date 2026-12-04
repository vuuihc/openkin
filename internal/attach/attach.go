// Package attach reads the "Attached …:" block the composer appends to a prompt.
package attach

import (
	"regexp"
	"strings"
)

var blockRe = regexp.MustCompile(`(?is)(?:^|\n)Attached (?:image|file|files):\n((?:[ \t]*-[ \t].+\n?)*)`)

var lineRe = regexp.MustCompile(`(?m)^[ \t]*-[ \t]+(.+?):\s+(\S+)\s*$`)

// Entry is one file a prompt names: the label a person sees and the path an agent would open.
type Entry struct {
	Label string
	Path  string
}

// Split peels the attachment block from a prompt.
func Split(prompt string) (text string, entries []Entry) {
	loc := blockRe.FindStringSubmatchIndex(prompt)
	if loc == nil {
		return prompt, nil
	}
	var parts []string
	for _, piece := range []string{prompt[:loc[0]], peel(prompt[loc[2]:loc[3]], &entries), prompt[loc[1]:]} {
		if piece = strings.TrimSpace(piece); piece != "" {
			parts = append(parts, piece)
		}
	}
	return strings.Join(parts, "\n\n"), entries
}

func peel(block string, entries *[]Entry) string {
	var kept strings.Builder
	for _, line := range strings.SplitAfter(block, "\n") {
		if m := lineRe.FindStringSubmatch(line); m != nil {
			if path := strings.TrimSpace(m[2]); path != "" {
				*entries = append(*entries, Entry{Label: strings.TrimSpace(m[1]), Path: path})
				continue
			}
		}
		kept.WriteString(line)
	}
	return kept.String()
}
