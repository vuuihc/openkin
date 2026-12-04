package api

import (
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/vuuihc/openkin/internal/store"
)

func strPtr(v string) *string { return &v }
func intPtr(v int) *int       { return &v }
func f64Ptr(v float64) *float64 {
	return &v
}

func TestUsageSummaryAndLimits(t *testing.T) {
	t.Run("requires auth and aggregates only within window", func(t *testing.T) {
		s, token := newTestServer(t)
		h := s.Handler()
		mustStatus(t, doHTTP(t, h, http.MethodGet, "/api/usage/summary", "", nil), http.StatusUnauthorized)
		mustStatus(t, doHTTP(t, h, http.MethodGet, "/api/usage/summary?days=bad", token, nil), http.StatusBadRequest)

		now := time.Now().UTC()
		records := []struct {
			id      string
			agent   string
			when    time.Time
			in, out int
			cost    float64
		}{
			{"u1", "claude-code", now, 100, 50, 0.01},
			{"u2", "claude-code", now, 200, 75, 0.02},
			{"u3", "codex", now.AddDate(0, 0, -1), 300, 100, 0.03},
			{"u4", "claude-code", now.AddDate(0, 0, -40), 999, 999, 9.99},
			{"u5", "codex", now.AddDate(0, 0, -40), 999, 999, 9.99},
		}
		for i, r := range records {
			seedTask(t, s.Store, r.id, func(tk *store.Task) {
				tk.Agent = r.agent
				tk.CreatedAt = r.when.UnixMilli()
			})
			if err := s.Store.InsertUsageRecord(t.Context(), store.UsageRecord{
				TaskID: r.id, EventEpoch: 1, EventSeq: i + 1, OccurredAt: r.when.UnixMilli(),
				Agent: r.agent, InputTokens: intPtr(r.in), OutputTokens: intPtr(r.out),
				CostUSD: f64Ptr(r.cost), CostSource: store.CostSourceProvider,
				CacheStatus: store.CacheStatusReported, InputSemantics: store.InputSemanticsUncachedOnly,
			}); err != nil {
				t.Fatal(err)
			}
		}

		rows := doJSON[[]store.UsageRow](t, h, http.MethodGet, "/api/usage/summary?days=30", token, nil, http.StatusOK)
		var tasks int
		var tokensIn int64
		for _, row := range rows {
			tasks += row.Tasks
			tokensIn += row.TokensIn
		}
		if tasks != 3 || tokensIn != 600 {
			t.Fatalf("summary rows = %+v (tasks=%d, in=%d)", rows, tasks, tokensIn)
		}
	})

	t.Run("limits endpoint and agent_limits setting validation", func(t *testing.T) {
		s, token := newTestServer(t)
		h := s.Handler()
		mustStatus(t, doHTTP(t, h, http.MethodGet, "/api/usage/limits", "", nil), http.StatusUnauthorized)

		emptyRec := doHTTP(t, h, http.MethodGet, "/api/usage/limits", token, nil)
		mustStatus(t, emptyRec, http.StatusOK)
		if strings.TrimSpace(emptyRec.Body.String()) != "[]" {
			t.Fatalf("empty limits = %s, want []", emptyRec.Body.String())
		}

		seedTask(t, s.Store, "t-lim", func(tk *store.Task) { tk.Agent = "claude-code" })
		if err := s.Store.InsertUsageRecord(t.Context(), store.UsageRecord{
			TaskID: "t-lim", EventEpoch: 1, EventSeq: 1, OccurredAt: time.Now().UnixMilli(),
			Agent: "claude-code", InputTokens: intPtr(5000), OutputTokens: intPtr(1000),
			CostUSD: f64Ptr(2.5), CostSource: store.CostSourceProvider,
			CacheStatus: store.CacheStatusReported, InputSemantics: store.InputSemanticsUncachedOnly,
		}); err != nil {
			t.Fatal(err)
		}
		limit := 1.0
		if err := s.Store.SetAgentLimits(t.Context(), map[string]store.AgentLimit{"claude-code": {SpendUSDDaily: &limit}}); err != nil {
			t.Fatal(err)
		}
		statuses := doJSON[[]store.AgentLimitStatus](t, h, http.MethodGet, "/api/usage/limits", token, nil, http.StatusOK)
		if len(statuses) != 1 || statuses[0].Status != "over" {
			t.Fatalf("statuses = %+v", statuses)
		}

		// Settings round-trip and validation.
		validLimits := `{"claude-code":{"spend_usd_daily":12.5}}`
		putOut := doJSON[map[string]any](t, h, http.MethodPut, "/api/settings", token, map[string]string{"agent_limits": validLimits}, http.StatusOK)
		if putOut["agent_limits"] != validLimits {
			t.Fatalf("PUT agent_limits = %+v", putOut)
		}
		getOut := doJSON[map[string]any](t, h, http.MethodGet, "/api/settings", token, nil, http.StatusOK)
		if getOut["agent_limits"] != validLimits {
			t.Fatalf("GET agent_limits = %+v", getOut)
		}
		for _, bad := range []string{"not-json", `{"bad":{"spend_usd_daily":-1}}`} {
			mustStatus(t, doHTTP(t, h, http.MethodPut, "/api/settings", token, map[string]string{"agent_limits": bad}), http.StatusBadRequest)
		}
	})
}

func TestTaskUsageContextWindowAndPriceTable(t *testing.T) {
	s, token := newTestServer(t)
	h := s.Handler()

	mustStatus(t, doHTTP(t, h, http.MethodGet, "/api/tasks/missing/usage", token, nil), http.StatusNotFound)

	seedTask(t, s.Store, "t-cache")
	if err := s.Store.InsertUsageRecord(t.Context(), store.UsageRecord{
		TaskID: "t-cache", EventEpoch: 1, EventSeq: 1, OccurredAt: time.Now().UnixMilli(),
		Agent: "claude-code", Model: strPtr("gpt-5-codex"),
		InputTokens: intPtr(100), OutputTokens: intPtr(20), CacheReadTokens: intPtr(0),
		CostSource: store.CostSourceProvider, CacheStatus: store.CacheStatusReported,
		InputSemantics: store.InputSemanticsUncachedOnly,
	}); err != nil {
		t.Fatal(err)
	}
	if err := s.Store.InsertUsageRecord(t.Context(), store.UsageRecord{
		TaskID: "t-cache", EventEpoch: 1, EventSeq: 2, OccurredAt: time.Now().UnixMilli(),
		Agent: "claude-code", Model: strPtr("gpt-5-codex"),
		InputTokens: intPtr(1234), OutputTokens: intPtr(10),
		CostSource: store.CostSourceProvider, CacheStatus: store.CacheStatusReported,
		InputSemantics: store.InputSemanticsUncachedOnly,
	}); err != nil {
		t.Fatal(err)
	}

	type taskUsageResp struct {
		store.TaskUsage
		ContextWindow int64 `json:"context_window"`
	}
	got := doJSON[taskUsageResp](t, h, http.MethodGet, "/api/tasks/t-cache/usage", token, nil, http.StatusOK)
	if got.TokensIn != 1334 || got.CacheStatus != store.CacheStatusReported || got.CacheHitRate == nil || *got.CacheHitRate != 0 {
		t.Fatalf("usage = %+v", got)
	}
	if got.ContextWindow != 272_000 || got.Context.Tokens != 1234 {
		t.Fatalf("context = %+v window=%d", got.Context, got.ContextWindow)
	}

	// Unlisted model starts with 0 window, picks up custom price_table ctx, then reverts when ctx omitted.
	seedTask(t, s.Store, "t-unlisted")
	if err := s.Store.InsertUsageRecord(t.Context(), store.UsageRecord{
		TaskID: "t-unlisted", EventEpoch: 1, EventSeq: 1, OccurredAt: time.Now().UnixMilli(),
		Agent: "claude-code", Model: strPtr("some-unlisted-model"),
		InputTokens: intPtr(10), CostSource: store.CostSourceUnknown,
		CacheStatus: store.CacheStatusUnknown, InputSemantics: store.InputSemanticsUnknown,
	}); err != nil {
		t.Fatal(err)
	}
	if w := doJSON[taskUsageResp](t, h, http.MethodGet, "/api/tasks/t-unlisted/usage", token, nil, http.StatusOK).ContextWindow; w != 0 {
		t.Fatalf("unlisted window = %d, want 0", w)
	}
	mustStatus(t, doHTTP(t, h, http.MethodPut, "/api/settings", token, map[string]string{"price_table": `{"some-unlisted-model":{"in":1,"out":2,"ctx":9000}}`}), http.StatusOK)
	if w := doJSON[taskUsageResp](t, h, http.MethodGet, "/api/tasks/t-unlisted/usage", token, nil, http.StatusOK).ContextWindow; w != 9000 {
		t.Fatalf("custom window = %d, want 9000", w)
	}
	mustStatus(t, doHTTP(t, h, http.MethodPut, "/api/settings", token, map[string]string{"price_table": `{"some-unlisted-model":{"in":1,"out":2}}`}), http.StatusOK)
	if w := doJSON[taskUsageResp](t, h, http.MethodGet, "/api/tasks/t-unlisted/usage", token, nil, http.StatusOK).ContextWindow; w != 0 {
		t.Fatalf("no-ctx window = %d, want 0", w)
	}
	mustStatus(t, doHTTP(t, h, http.MethodPut, "/api/settings", token, map[string]string{"price_table": "not-json"}), http.StatusBadRequest)
	mustStatus(t, doHTTP(t, h, http.MethodPut, "/api/settings", token, map[string]string{"price_table": ""}), http.StatusOK)
	settings := doJSON[map[string]any](t, h, http.MethodGet, "/api/settings", token, nil, http.StatusOK)
	ptRaw, _ := settings["price_table"].(string)
	if _, err := store.ParsePriceTable(ptRaw); err != nil {
		t.Fatalf("default price_table invalid: %v", err)
	}
}
