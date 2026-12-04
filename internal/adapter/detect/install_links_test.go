package detect

import "testing"

func TestInstallURLKnownAndUnknown(t *testing.T) {
	for _, id := range []string{"claude-code", "codex", "claude-acp", "codex-acp", "antigravity-acp", "pi-acp", "pi", "cursor"} {
		if InstallURL(id) == "" {
			t.Fatalf("InstallURL(%s) empty", id)
		}
	}
	if got := InstallURL("definitely-not-an-agent"); got != "" {
		t.Fatalf("got %q", got)
	}
	if got := InstallURL(""); got != "" {
		t.Fatalf("empty id got %q", got)
	}
}

func TestInstallURLNoDeadKeys(t *testing.T) {
	valid := map[string]bool{}
	for _, sp := range SkillsDiscoveryCatalog() {
		valid[sp.ID] = true
	}
	for id := range installURLs {
		if !valid[id] {
			t.Errorf("installURLs key %q matches no catalog id", id)
		}
	}
	for _, sp := range SkillsDiscoveryCatalog() {
		if InstallURL(sp.ID) == "" {
			t.Errorf("catalog entry %q missing InstallURL", sp.ID)
		}
	}
}
