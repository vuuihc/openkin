package claudecode

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"

	"github.com/vuuihc/openkin/internal/agent"
)

var claudeModelAliases = []struct {
	ID    string
	Label string
	Env   string
}{
	{ID: "opus", Label: "Opus", Env: "ANTHROPIC_DEFAULT_OPUS_MODEL"},
	{ID: "sonnet", Label: "Sonnet", Env: "ANTHROPIC_DEFAULT_SONNET_MODEL"},
	{ID: "haiku", Label: "Haiku", Env: "ANTHROPIC_DEFAULT_HAIKU_MODEL"},
}

type claudePickerOption struct {
	Model string `json:"model"`
	Label string `json:"label"`
}

func (o claudePickerOption) id() string { return strings.TrimSpace(o.Model) }

// claudeSettings is the parts of the CLI's settings files this adapter reads.
type claudeSettings struct {
	Env    map[string]string
	Picker []claudePickerOption
	Model  string
}

func readClaudeSettings() claudeSettings {
	out := claudeSettings{Env: map[string]string{}}
	dir := strings.TrimSpace(os.Getenv("CLAUDE_CONFIG_DIR"))
	if dir == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return out
		}
		dir = filepath.Join(home, ".claude")
	}
	for _, name := range []string{"settings.json", "settings.local.json"} {
		data, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			continue
		}
		var doc struct {
			Env         map[string]string `json:"env"`
			Model       string            `json:"model"`
			ModelPicker struct {
				Options []claudePickerOption `json:"options"`
			} `json:"modelPicker"`
		}
		if json.Unmarshal(data, &doc) != nil {
			continue
		}
		for key, value := range doc.Env {
			out.Env[key] = value
		}
		if len(doc.ModelPicker.Options) > 0 {
			out.Picker = doc.ModelPicker.Options
		}
		if strings.TrimSpace(doc.Model) != "" {
			out.Model = strings.TrimSpace(doc.Model)
		}
	}
	return out
}

func claudeModelList(lookup func(string) string) []agent.ModelOption {
	out := make([]agent.ModelOption, 0, len(claudeModelAliases))
	seen := make(map[string]struct{}, len(claudeModelAliases))
	for _, alias := range claudeModelAliases {
		id := strings.TrimSpace(lookup(alias.Env))
		if id == "" {
			id = alias.ID
		}
		if _, dup := seen[id]; dup {
			continue
		}
		seen[id] = struct{}{}
		label := alias.Label
		if id != alias.ID {
			// The alias is not what runs; the resolved id is the only honest
			// name for this entry.
			label = id
		}
		out = append(out, agent.ModelOption{ID: id, Label: label})
	}
	return out
}

func claudeModels(settings claudeSettings) []agent.ModelOption {
	out := make([]agent.ModelOption, 0, len(settings.Picker)+len(claudeModelAliases)+1)
	seen := make(map[string]struct{}, cap(out))
	add := func(id, label string) {
		id = strings.TrimSpace(id)
		if id == "" {
			return
		}
		if _, dup := seen[id]; dup {
			return
		}
		seen[id] = struct{}{}
		if strings.TrimSpace(label) == "" {
			label = id
		}
		out = append(out, agent.ModelOption{ID: id, Label: label})
	}
	lookup := claudeLookup(settings.Env)
	for _, option := range settings.Picker {
		add(option.id(), option.Label)
	}
	if len(settings.Picker) == 0 {
		for _, option := range claudeModelList(lookup) {
			add(option.ID, option.Label)
		}
	} else {
		// A gateway can rewire one alias without listing it in the picker; that
		// resolved id is still a model this machine will run.
		for _, alias := range claudeModelAliases {
			if id := strings.TrimSpace(lookup(alias.Env)); id != "" {
				add(id, id)
			}
		}
	}
	add(settings.Model, "")
	if len(out) == 0 {
		// A picker whose rows all lacked a model name says nothing; the ladder
		// is still true.
		return claudeModelList(lookup)
	}
	return out
}

func claudeLookup(settings map[string]string) func(string) string {
	return func(key string) string {
		if value, ok := os.LookupEnv(key); ok && strings.TrimSpace(value) != "" {
			return value
		}
		return settings[key]
	}
}
