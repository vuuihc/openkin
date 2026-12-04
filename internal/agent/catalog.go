package agent

import "strings"

// Transport names how a plugin reaches its agent.
const (
	TransportNative = "native"
	TransportACP    = "acp"
	TransportCLI    = "cli"
)

var families = map[string]string{
	"claude-code":     "claude",
	"claude-acp":      "claude",
	"codex":           "codex",
	"codex-acp":       "codex",
	"antigravity":     "antigravity",
	"antigravity-acp": "antigravity",
	"pi":              "pi",
	"pi-acp":          "pi",
}

// Family is the product an agent id drives, for grouping duplicates.
func Family(id string) string {
	id = strings.ToLower(strings.TrimSpace(id))
	if family, ok := families[id]; ok {
		return family
	}
	return id
}

// Transport classifies how an agent is driven.
func Transport(id string, kind Kind) string {
	id = strings.ToLower(strings.TrimSpace(id))
	if strings.HasSuffix(id, "-acp") {
		return TransportACP
	}
	if kind == KindBuiltin {
		return TransportNative
	}
	switch id {
	case "claude-code", "codex", "rawpty":
		return TransportNative
	default:
		return TransportCLI
	}
}
