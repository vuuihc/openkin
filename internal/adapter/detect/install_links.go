package detect

// InstallURL returns the official install/homepage URL for a discovery
// catalog id, or "" when unknown.
func InstallURL(id string) string {
	return installURLs[id]
}

var installURLs = map[string]string{
	"claude-code":     "https://docs.anthropic.com/en/docs/claude-code",
	"claude-acp":      "https://docs.anthropic.com/en/docs/claude-code",
	"codex":           "https://github.com/openai/codex",
	"codex-acp":       "https://github.com/openai/codex",
	"antigravity":     "https://antigravity.google",
	"antigravity-cli": "https://antigravity.google",
	"antigravity-acp": "https://antigravity.google",
	"pi":              "https://github.com/badlogic/pi-mono",
	"pi-acp":          "https://github.com/badlogic/pi-mono",
	"cursor":          "https://cursor.com",
}
