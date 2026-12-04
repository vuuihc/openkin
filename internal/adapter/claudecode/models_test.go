package claudecode

import (
	"os"
	"path/filepath"
	"testing"
)

func TestClaudeModelsAndSettings(t *testing.T) {
	for _, tc := range []struct {
		name string
		env  map[string]string
		want []string
	}{
		{"defaults", nil, []string{"opus", "sonnet", "haiku"}},
		{"collapsed alias", map[string]string{"ANTHROPIC_DEFAULT_OPUS_MODEL": "codex/gpt-6.1-sol", "ANTHROPIC_DEFAULT_SONNET_MODEL": "codex/gpt-6.1-sol", "ANTHROPIC_DEFAULT_HAIKU_MODEL": "codex/gpt-6.1-sol"}, []string{"codex/gpt-6.1-sol"}},
		{"distinct ordered", map[string]string{"ANTHROPIC_DEFAULT_OPUS_MODEL": "a/one", "ANTHROPIC_DEFAULT_SONNET_MODEL": "b/two", "ANTHROPIC_DEFAULT_HAIKU_MODEL": "a/one"}, []string{"a/one", "b/two"}},
	} {
		t.Run("list/"+tc.name, func(t *testing.T) {
			models := claudeModelList(func(k string) string { return tc.env[k] })
			if len(models) != len(tc.want) {
				t.Fatalf("models=%+v want=%v", models, tc.want)
			}
			for i, w := range tc.want {
				if models[i].ID != w {
					t.Fatalf("models[%d]=%+v want %s", i, models[i], w)
				}
			}
		})
	}

	writeFiles := func(t *testing.T, files map[string]string) {
		t.Helper()
		for _, k := range []string{"ANTHROPIC_DEFAULT_OPUS_MODEL", "ANTHROPIC_DEFAULT_SONNET_MODEL", "ANTHROPIC_DEFAULT_HAIKU_MODEL"} {
			t.Setenv(k, "")
		}
		dir := t.TempDir()
		t.Setenv("CLAUDE_CONFIG_DIR", dir)
		for name, body := range files {
			if err := os.WriteFile(filepath.Join(dir, name), []byte(body), 0o600); err != nil {
				t.Fatal(err)
			}
		}
	}

	t.Run("settings env local override and process precedence", func(t *testing.T) {
		writeFiles(t, map[string]string{
			"settings.json":       `{"env":{"ANTHROPIC_DEFAULT_HAIKU_MODEL":"base/haiku","KEEP":"base"}}`,
			"settings.local.json": `{"env":{"ANTHROPIC_DEFAULT_HAIKU_MODEL":"local/haiku"}}`,
		})
		env := readClaudeSettings().Env
		if env["ANTHROPIC_DEFAULT_HAIKU_MODEL"] != "local/haiku" || env["KEEP"] != "base" {
			t.Fatalf("env=%+v", env)
		}
		t.Setenv("ANTHROPIC_DEFAULT_HAIKU_MODEL", "process/haiku")
		if got := claudeLookup(env)("ANTHROPIC_DEFAULT_HAIKU_MODEL"); got != "process/haiku" {
			t.Fatalf("lookup=%q", got)
		}
		os.Unsetenv("ANTHROPIC_DEFAULT_HAIKU_MODEL")
		if got := claudeLookup(env)("ANTHROPIC_DEFAULT_HAIKU_MODEL"); got != "local/haiku" {
			t.Fatalf("lookup=%q", got)
		}
	})

	t.Run("ignores unreadable settings", func(t *testing.T) {
		writeFiles(t, map[string]string{
			"settings.json":       `not json`,
			"settings.local.json": `{"env":{"ANTHROPIC_DEFAULT_OPUS_MODEL":"ok/opus"}}`,
		})
		if env := readClaudeSettings().Env; env["ANTHROPIC_DEFAULT_OPUS_MODEL"] != "ok/opus" {
			t.Fatalf("env=%+v", env)
		}
	})

	for _, tc := range []struct {
		name  string
		files map[string]string
		want  []struct{ id, label string }
	}{
		{
			"cli picker",
			map[string]string{"settings.json": `{"model":"gw/big","modelPicker":{"options":[{"model":"gw/big","label":"Big · gw"},{"model":"gw/small","label":"Small · gw"}]},"env":{"ANTHROPIC_DEFAULT_OPUS_MODEL":"gw/big","ANTHROPIC_DEFAULT_SONNET_MODEL":"gw/big","ANTHROPIC_DEFAULT_HAIKU_MODEL":"gw/big"}}`},
			[]struct{ id, label string }{{"gw/big", "Big · gw"}, {"gw/small", "Small · gw"}},
		},
		{
			"unlisted default and alias targets",
			map[string]string{"settings.json": `{"model":"gw/default-only","modelPicker":{"options":[{"model":"gw/picked","label":"Picked"}]},"env":{"ANTHROPIC_DEFAULT_OPUS_MODEL":"gw/alias-only"}}`},
			[]struct{ id, label string }{{"gw/picked", ""}, {"gw/alias-only", ""}, {"gw/default-only", ""}},
		},
		{
			"pinned alias keeps ladder",
			map[string]string{"settings.json": `{"model":"sonnet"}`},
			[]struct{ id, label string }{{"opus", ""}, {"sonnet", ""}, {"haiku", ""}},
		},
		{
			"local picker wins",
			map[string]string{
				"settings.json":       `{"modelPicker":{"options":[{"model":"base/one","label":"Base"}]}}`,
				"settings.local.json": `{"modelPicker":{"options":[{"model":"local/one","label":"Local"}]}}`,
			},
			[]struct{ id, label string }{{"local/one", "Local"}},
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			writeFiles(t, tc.files)
			models := claudeModels(readClaudeSettings())
			if len(models) != len(tc.want) {
				t.Fatalf("models=%+v want=%+v", models, tc.want)
			}
			for i, w := range tc.want {
				if models[i].ID != w.id || (w.label != "" && models[i].Label != w.label) {
					t.Fatalf("models[%d]=%+v want=%+v", i, models[i], w)
				}
			}
		})
	}
}
