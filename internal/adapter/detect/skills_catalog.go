package detect

// DiscoverySpec describes one agent that may be present on the machine.
type DiscoverySpec struct {
	ID                string
	Name              string
	Bins              []string
	EnvBin            string
	HomeDirs          []string
	ConfigDirs        []string
	SessionRoots      []string
	SessionMode       string
	UnsupportedReason string
	SkillsDir         string
	Priority          int
	RunnableHint      bool
}

var discoveryCatalog = []DiscoverySpec{
	{
		ID:           "claude-code",
		Name:         "Claude Code",
		Bins:         []string{"claude"},
		EnvBin:       "KIN_CLAUDE_BIN",
		HomeDirs:     []string{".claude"},
		SessionRoots: []string{".claude/projects"},
		SessionMode:  "native",
		SkillsDir:    ".claude/skills",
		Priority:     10,
		RunnableHint: true,
	},
	{
		ID:           "codex",
		Name:         "Codex",
		Bins:         []string{"codex"},
		EnvBin:       "KIN_CODEX_BIN",
		HomeDirs:     []string{".codex"},
		SessionRoots: []string{".codex/sessions"},
		SessionMode:  "native",
		SkillsDir:    ".agents/skills",
		Priority:     20,
		RunnableHint: true,
	},
	{
		ID:           "claude-acp",
		Name:         "Claude Code (ACP)",
		Bins:         []string{"claude"},
		HomeDirs:     []string{".claude"},
		SkillsDir:    ".claude/skills",
		Priority:     25,
		RunnableHint: true,
	},
	{
		ID:           "codex-acp",
		Name:         "Codex (ACP)",
		Bins:         []string{"codex"},
		HomeDirs:     []string{".codex"},
		SkillsDir:    ".agents/skills",
		Priority:     26,
		RunnableHint: true,
	},
	{
		ID:           "antigravity-acp",
		Name:         "Antigravity (ACP)",
		Bins:         []string{"agy"},
		HomeDirs:     []string{".gemini/antigravity-cli"},
		SkillsDir:    ".agents/skills",
		Priority:     27,
		RunnableHint: true,
	},
	{
		ID:           "pi-acp",
		Name:         "Pi (ACP)",
		Bins:         []string{"pi"},
		HomeDirs:     []string{".pi"},
		SkillsDir:    ".pi/skills",
		Priority:     28,
		RunnableHint: true,
	},
	{
		ID:        "pi",
		Name:      "Pi",
		Bins:      []string{"pi"},
		EnvBin:    "KIN_PI_BIN",
		HomeDirs:  []string{".pi"},
		SkillsDir: ".pi/skills",
		Priority:  30,
	},
	{
		ID:        "antigravity",
		Name:      "Antigravity",
		HomeDirs:  []string{".gemini/antigravity"},
		SkillsDir: ".agents/skills",
		Priority:  40,
	},
	{
		ID:        "antigravity-cli",
		Name:      "Antigravity CLI",
		Bins:      []string{"agy"},
		HomeDirs:  []string{".gemini/antigravity-cli"},
		SkillsDir: ".agents/skills",
		Priority:  41,
	},
	{
		ID:        "cursor",
		Name:      "Cursor",
		Bins:      []string{"cursor", "cursor-agent"},
		EnvBin:    "KIN_CURSOR_BIN",
		HomeDirs:  []string{".cursor"},
		SkillsDir: ".agents/skills",
		Priority:  50,
	},
}

// SkillsDiscoveryCatalog returns the configured local agent discovery list.
func SkillsDiscoveryCatalog() []DiscoverySpec {
	out := make([]DiscoverySpec, len(discoveryCatalog))
	copy(out, discoveryCatalog)
	return out
}

// DiscoverySpecFor returns the declarative manifest for one known provider.
func DiscoverySpecFor(id string) (DiscoverySpec, bool) {
	for _, spec := range discoveryCatalog {
		if spec.ID == id {
			return spec, true
		}
	}
	return DiscoverySpec{}, false
}
