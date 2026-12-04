package sessioncatalog

import "testing"

func TestClassifyClaudeRecord(t *testing.T) {
	for _, flag := range claudeRecordFlags {
		t.Run(flag.name, func(t *testing.T) {
			rec := map[string]any{flag.name: true}
			if got := ClassifyClaudeRecord(mapClaudeRecordField(rec)); got != flag.class || !isInternalClaudeRecord(rec) {
				t.Fatalf("true: got=%v internal=%v", got, isInternalClaudeRecord(rec))
			}
			rec[flag.name] = false
			if got := ClassifyClaudeRecord(mapClaudeRecordField(rec)); got != ClaudeRecordVisible || isInternalClaudeRecord(rec) {
				t.Fatalf("false: got=%v", got)
			}
		})
	}
	for _, tc := range []struct {
		name     string
		rec      map[string]any
		want     ClaudeRecordClass
		internal bool
	}{
		{"internal userType", map[string]any{"userType": "internal"}, ClaudeRecordInternal, true},
		{"compact beats meta", map[string]any{"isCompactSummary": true, "isMeta": true}, ClaudeRecordCompactSummary, true},
		{"ordinary assistant", map[string]any{"type": "assistant", "userType": "external"}, ClaudeRecordVisible, false},
	} {
		if got := ClassifyClaudeRecord(mapClaudeRecordField(tc.rec)); got != tc.want || isInternalClaudeRecord(tc.rec) != tc.internal {
			t.Fatalf("%s: got=%v want=%v", tc.name, got, tc.want)
		}
	}
}
