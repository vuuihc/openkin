package store

import (
	"context"
	"encoding/json"
	"testing"
	"time"
)

func usageRec(taskID string, seq int, ts int64, agent string, muts ...func(*UsageRecord)) UsageRecord {
	r := UsageRecord{
		TaskID: taskID, EventSeq: seq, OccurredAt: ts, Agent: agent,
		CacheStatus: CacheStatusUnknown, InputSemantics: InputSemanticsUnknown, CostSource: CostSourceUnknown,
	}
	for _, mut := range muts {
		mut(&r)
	}
	return r
}

func TestAgentLimitsRoundTripAndValidation(t *testing.T) {
	ctx, s := context.Background(), openTestStore(t)

	if got, err := s.GetAgentLimits(ctx); err != nil || len(got) != 0 {
		t.Fatalf("empty GetAgentLimits = %v, %v", got, err)
	}

	limits := map[string]AgentLimit{
		"claude-code": {SpendUSDDaily: ptr(10.0), TokensDaily: ptr(int64(500000))},
		"codex":       {},
	}
	if err := s.SetAgentLimits(ctx, limits); err != nil {
		t.Fatalf("SetAgentLimits: %v", err)
	}
	got, err := s.GetAgentLimits(ctx)
	if err != nil || len(got) != 2 {
		t.Fatalf("GetAgentLimits = %v, %v", got, err)
	}
	cl := got["claude-code"]
	if cl.SpendUSDDaily == nil || *cl.SpendUSDDaily != 10.0 || cl.TokensDaily == nil || *cl.TokensDaily != 500000 {
		t.Fatalf("claude-code limit = %+v", cl)
	}
	if got["codex"].SpendUSDDaily != nil || got["codex"].TokensDaily != nil {
		t.Fatalf("codex should have no limits: %+v", got["codex"])
	}

	for _, tc := range []struct {
		name string
		lim  AgentLimit
	}{
		{"negative spend", AgentLimit{SpendUSDDaily: ptr(-1.0)}},
		{"negative tokens", AgentLimit{TokensDaily: ptr(int64(-100))}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if err := s.SetAgentLimits(ctx, map[string]AgentLimit{"bad-agent": tc.lim}); err == nil {
				t.Fatalf("expected validation error for %s", tc.name)
			}
		})
	}
}

func TestAgentLimitStatuses(t *testing.T) {
	ctx := context.Background()
	now := time.Now()
	todayStart := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, time.Local)
	todayMS := todayStart.Add(12 * time.Hour).UnixMilli()
	yesterdayMS := todayStart.Add(-12 * time.Hour).UnixMilli()
	prevMS := todayStart.Add(-time.Millisecond).UnixMilli()

	t.Run("aggregation day boundary and zero usage", func(t *testing.T) {
		s := openTestStore(t)
		for _, tc := range []struct {
			id, agent string
			ts        int64
			rec       UsageRecord
		}{
			{"01LIMIT01", "claude-code", todayMS, usageRec("01LIMIT01", 1, todayMS, "claude-code", func(r *UsageRecord) {
				r.InputTokens, r.OutputTokens, r.CostUSD, r.CostSource = ptr(300), ptr(100), ptr(0.05), CostSourceProvider
			})},
			{"01LIMIT02", "codex", yesterdayMS, usageRec("01LIMIT02", 1, yesterdayMS, "codex", func(r *UsageRecord) {
				r.InputTokens, r.CostUSD, r.CostSource = ptr(1000000), ptr(9.99), CostSourceProvider
			})},
			{"01LIMIT03", "grok", todayMS, usageRec("01LIMIT03", 1, todayMS, "grok", func(r *UsageRecord) {
				r.InputTokens = ptr(50)
			})},
			{"01LIMIT04", "boundary-agent", prevMS, usageRec("01LIMIT04", 1, prevMS, "boundary-agent", func(r *UsageRecord) {
				r.CostUSD, r.CostSource = ptr(50.0), CostSourceProvider
			})},
		} {
			seedTask(t, s, tc.id, func(tk *Task) { tk.Agent, tk.CreatedAt = tc.agent, tc.ts })
			if err := s.InsertUsageRecord(ctx, tc.rec); err != nil {
				t.Fatal(err)
			}
		}
		if err := s.SetAgentLimits(ctx, map[string]AgentLimit{
			"claude-code":    {SpendUSDDaily: ptr(0.10), TokensDaily: ptr(int64(1000))},
			"boundary-agent": {SpendUSDDaily: ptr(10.0)},
			"no-usage-agent": {SpendUSDDaily: ptr(5.0)},
		}); err != nil {
			t.Fatal(err)
		}

		statuses, err := s.AgentLimitStatuses(ctx)
		if err != nil {
			t.Fatal(err)
		}
		byAgent := map[string]AgentLimitStatus{}
		for _, st := range statuses {
			byAgent[st.Agent] = st
		}

		cl := byAgent["claude-code"]
		if cl.UsedSpendUSD < 0.049 || cl.UsedSpendUSD > 0.051 || cl.UsedTokens != 400 || cl.Status != "ok" {
			t.Fatalf("claude-code = %+v", cl)
		}
		if gr := byAgent["grok"]; gr.LimitSpendUSD != nil || gr.LimitTokens != nil || gr.Status != "ok" {
			t.Fatalf("grok = %+v", gr)
		}
		if _, ok := byAgent["codex"]; ok {
			t.Fatalf("yesterday's codex usage leaked into today: %+v", byAgent["codex"])
		}
		if b := byAgent["boundary-agent"]; b.UsedSpendUSD != 0 || b.Status != "ok" {
			t.Fatalf("boundary-agent = %+v", b)
		}
		if nu := byAgent["no-usage-agent"]; nu.UsedSpendUSD != 0 || nu.Status != "ok" {
			t.Fatalf("no-usage-agent = %+v", nu)
		}
	})

	t.Run("thresholds and severity max", func(t *testing.T) {
		s := openTestStore(t)
		rows := []struct {
			id, agent string
			cost      float64
			inTok     *int
			lim       AgentLimit
			want      string
		}{
			{"01THR01", "agent-79", 7.9, nil, AgentLimit{SpendUSDDaily: ptr(10.0)}, "ok"},
			{"01THR02", "agent-80", 8.0, nil, AgentLimit{SpendUSDDaily: ptr(10.0)}, "warn"},
			{"01THR03", "agent-100", 10.0, nil, AgentLimit{SpendUSDDaily: ptr(10.0)}, "over"},
			{"01THR04", "mixed-agent", 5.0, ptr(450), AgentLimit{SpendUSDDaily: ptr(10.0), TokensDaily: ptr(int64(500))}, "warn"},
		}
		limits := map[string]AgentLimit{}
		for i, row := range rows {
			seedTask(t, s, row.id, func(tk *Task) { tk.Agent, tk.CreatedAt = row.agent, todayMS })
			if err := s.InsertUsageRecord(ctx, usageRec(row.id, i+1, todayMS, row.agent, func(r *UsageRecord) {
				r.CostUSD, r.InputTokens, r.CostSource = ptr(row.cost), row.inTok, CostSourceProvider
			})); err != nil {
				t.Fatal(err)
			}
			limits[row.agent] = row.lim
		}
		if err := s.SetAgentLimits(ctx, limits); err != nil {
			t.Fatal(err)
		}
		statuses, err := s.AgentLimitStatuses(ctx)
		if err != nil {
			t.Fatal(err)
		}
		byAgent := map[string]AgentLimitStatus{}
		for _, st := range statuses {
			byAgent[st.Agent] = st
		}
		for _, row := range rows {
			if got := byAgent[row.agent].Status; got != row.want {
				t.Fatalf("%s status = %q, want %q", row.agent, got, row.want)
			}
		}
	})
}

func TestUsageLedgerMigrations(t *testing.T) {
	ctx := context.Background()

	t.Run("v4 adds usage_records and keeps tasks", func(t *testing.T) {
		s, path := openTempStore(t)
		seedTask(t, s, "01USAGEV4", func(tk *Task) { tk.Agent = "codex" })
		up := reopenAfterSQL(t, s, path, `
			DROP TABLE usage_records;
			ALTER TABLE tasks DROP COLUMN workspace_mode;
			ALTER TABLE tasks DROP COLUMN workspace_source_root;
			ALTER TABLE tasks DROP COLUMN workspace_root;
			ALTER TABLE tasks DROP COLUMN execution_cwd;
			ALTER TABLE tasks DROP COLUMN workspace_scope;
			ALTER TABLE tasks DROP COLUMN workspace_base_oid;
			ALTER TABLE tasks DROP COLUMN workspace_branch;
			DROP TABLE IF EXISTS task_checkpoints;
			PRAGMA user_version = 4;`)
		if got := schemaVersionOf(t, up); got != schemaVersion {
			t.Fatalf("version = %d, want %d", got, schemaVersion)
		}
		if !tableExists(t, up, "usage_records") {
			t.Fatal("usage_records missing")
		}
		if _, err := up.GetTask(ctx, "01USAGEV4"); err != nil {
			t.Fatalf("existing task unreadable: %v", err)
		}
	})

	t.Run("v14 preserves usage rows with zero epoch", func(t *testing.T) {
		s, path := openTempStore(t)
		task := seedTask(t, s, "01USAGEV14", func(tk *Task) { tk.Agent = "codex" })
		if err := s.InsertUsageRecord(ctx, usageRec(task.ID, 1, NowMilli(), "codex", func(r *UsageRecord) {
			r.InputTokens, r.InputSemantics = ptr(7), InputSemanticsTotalIncludesCache
		})); err != nil {
			t.Fatal(err)
		}
		up := reopenAfterSQL(t, s, path, `
			ALTER TABLE usage_records RENAME TO usage_records_v15;
			CREATE TABLE usage_records (
			  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
			  event_seq INTEGER NOT NULL, occurred_at INTEGER NOT NULL, agent TEXT NOT NULL,
			  provider TEXT, model TEXT, input_tokens INTEGER, output_tokens INTEGER,
			  reasoning_output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER,
			  cost_usd REAL, cost_source TEXT NOT NULL, cache_status TEXT NOT NULL,
			  input_semantics TEXT NOT NULL, PRIMARY KEY (task_id, event_seq)
			);
			INSERT INTO usage_records SELECT task_id, event_seq, occurred_at, agent, provider, model,
			  input_tokens, output_tokens, reasoning_output_tokens, cache_read_tokens, cache_write_tokens,
			  cost_usd, cost_source, cache_status, input_semantics FROM usage_records_v15;
			DROP TABLE usage_records_v15;
			ALTER TABLE tasks DROP COLUMN event_epoch;
			PRAGMA user_version = 14;`)
		records, err := up.ListUsageRecords(ctx, task.ID)
		if err != nil {
			t.Fatal(err)
		}
		if len(records) != 1 || records[0].EventEpoch != 0 || records[0].InputTokens == nil || *records[0].InputTokens != 7 {
			t.Fatalf("migrated usage = %+v", records)
		}
	})
}

func TestUsageRecordsPersistValidateAndCascade(t *testing.T) {
	ctx, s := context.Background(), openTestStore(t)
	task := seedTask(t, s, "01USAGE01", func(tk *Task) { tk.Agent = "codex" })

	reported := usageRec(task.ID, 1, NowMilli(), "codex", func(r *UsageRecord) {
		r.InputTokens, r.CacheReadTokens = ptr(100), ptr(0)
		r.CacheStatus, r.InputSemantics = CacheStatusReported, InputSemanticsTotalIncludesCache
	})
	unknown := usageRec(task.ID, 2, NowMilli(), "rawpty")
	for _, rec := range []UsageRecord{reported, unknown} {
		if err := s.InsertUsageRecord(ctx, rec); err != nil {
			t.Fatal(err)
		}
	}
	got, err := s.ListUsageRecords(ctx, task.ID)
	if err != nil || len(got) != 2 {
		t.Fatalf("records = %+v, err=%v", got, err)
	}
	if got[0].CacheReadTokens == nil || *got[0].CacheReadTokens != 0 || got[0].CacheStatus != CacheStatusReported {
		t.Fatalf("reported zero cache not preserved: %+v", got[0])
	}
	if got[1].CacheReadTokens != nil || got[1].CacheStatus != CacheStatusUnknown {
		t.Fatalf("unknown cache not preserved: %+v", got[1])
	}

	for _, tc := range []struct {
		name string
		rec  UsageRecord
	}{
		{"duplicate key", reported},
		{"negative tokens", usageRec(task.ID, 3, NowMilli(), "codex", func(r *UsageRecord) { r.InputTokens = ptr(-1) })},
		{"invalid cache status", usageRec(task.ID, 3, NowMilli(), "codex", func(r *UsageRecord) { r.CacheStatus = "invalid" })},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if err := s.InsertUsageRecord(ctx, tc.rec); err == nil {
				t.Fatalf("%s accepted", tc.name)
			}
		})
	}

	if _, err := s.DB().ExecContext(ctx, `DELETE FROM tasks WHERE id = ?`, task.ID); err != nil {
		t.Fatal(err)
	}
	var count int
	if err := s.DB().QueryRowContext(ctx, `SELECT COUNT(*) FROM usage_records WHERE task_id = ?`, task.ID).Scan(&count); err != nil || count != 0 {
		t.Fatalf("usage records after cascade = %d, err=%v", count, err)
	}
}

func TestAppendUsageEventAtomicAndRetryEpochs(t *testing.T) {
	ctx, s := context.Background(), openTestStore(t)
	task := seedTask(t, s, "01USAGEATOMIC", func(tk *Task) { tk.Agent, tk.Status = "codex", "running" })

	rec := usageRec("", 0, 0, "codex", func(r *UsageRecord) {
		r.InputTokens, r.OutputTokens, r.CacheReadTokens = ptr(100), ptr(10), ptr(80)
		r.CacheStatus, r.InputSemantics = CacheStatusReported, InputSemanticsTotalIncludesCache
	})
	ev, gotTask, err := s.AppendUsageEvent(ctx, task.ID, "usage", json.RawMessage(`{"input_tokens":100}`), rec)
	if err != nil || ev.Type != "usage" || ev.Seq != 1 || gotTask.TokensIn != 100 || gotTask.TokensOut != 10 {
		t.Fatalf("AppendUsageEvent ev=%+v task=%+v err=%v", ev, gotTask, err)
	}
	bad := rec
	bad.InputTokens = ptr(-1)
	if _, _, err := s.AppendUsageEvent(ctx, task.ID, "usage", json.RawMessage(`{"input_tokens":-1}`), bad); err == nil {
		t.Fatal("invalid usage accepted")
	}
	if events, err := s.ListEvents(ctx, task.ID, 0); err != nil || len(events) != 1 {
		t.Fatalf("failed transaction left events=%+v err=%v", events, err)
	}

	if err := s.TruncateEventsFrom(ctx, task.ID, 1); err != nil {
		t.Fatal(err)
	}
	rec2 := usageRec("", 0, 0, "codex", func(r *UsageRecord) {
		r.InputTokens, r.InputSemantics = ptr(10), InputSemanticsTotalIncludesCache
	})
	if _, _, err := s.AppendUsageEvent(ctx, task.ID, "usage", json.RawMessage(`{"input_tokens":10}`), rec2); err != nil {
		t.Fatal(err)
	}
	records, err := s.ListUsageRecords(ctx, task.ID)
	if err != nil || len(records) != 2 || records[0].EventEpoch != 0 || records[1].EventEpoch != 1 {
		t.Fatalf("usage epochs = %+v, err=%v", records, err)
	}
	if updated, err := s.GetTask(ctx, task.ID); err != nil || updated.EventEpoch != 1 || updated.TokensIn != 110 {
		t.Fatalf("task after retry = %+v, err=%v", updated, err)
	}
}

func TestUsageSummariesAndTaskUsage(t *testing.T) {
	ctx, s := context.Background(), openTestStore(t)
	now := time.Now().UTC()
	today := time.Date(now.Year(), now.Month(), now.Day(), 12, 0, 0, 0, time.UTC).UnixMilli()
	yesterday := today - 24*60*60*1000

	seedTask(t, s, "01USUM01", func(tk *Task) { tk.Agent, tk.CreatedAt = "codex", today })
	seedTask(t, s, "01USUM02", func(tk *Task) { tk.Agent, tk.CreatedAt = "codex", today })
	seedTask(t, s, "01USUM03", func(tk *Task) { tk.Agent, tk.TokensIn, tk.TokensOut, tk.CreatedAt = "codex", 50, 5, today })

	if err := s.InsertUsageRecord(ctx, usageRec("01USUM01", 1, yesterday, "codex", func(r *UsageRecord) {
		r.Model, r.InputTokens, r.OutputTokens, r.CacheReadTokens = ptr("gpt-5-codex"), ptr(100), ptr(10), ptr(80)
		r.CacheStatus, r.InputSemantics, r.CostSource = CacheStatusReported, InputSemanticsTotalIncludesCache, CostSourcePriceTable
	})); err != nil {
		t.Fatal(err)
	}
	if err := s.InsertUsageRecord(ctx, usageRec("01USUM02", 1, yesterday, "codex", func(r *UsageRecord) {
		r.InputTokens = ptr(40)
	})); err != nil {
		t.Fatal(err)
	}

	rows, err := s.UsageSummary(ctx, 2)
	if err != nil {
		t.Fatal(err)
	}
	var ledger, legacy *UsageRow
	for i := range rows {
		switch rows[i].Date {
		case time.UnixMilli(yesterday).UTC().Format("2006-01-02"):
			ledger = &rows[i]
		case time.UnixMilli(today).UTC().Format("2006-01-02"):
			legacy = &rows[i]
		}
	}
	if ledger == nil || ledger.TokensIn != 140 || ledger.CacheReadTokens != 80 || ledger.RequestCount != 2 ||
		ledger.CacheHitRate == nil || *ledger.CacheHitRate != 0.8 || ledger.CacheEligibleInputTokens != 100 ||
		ledger.CacheCoverage == nil || *ledger.CacheCoverage < 0.71 || *ledger.CacheCoverage > 0.72 ||
		ledger.CacheStatus != CacheStatusMixed {
		t.Fatalf("ledger = %+v", ledger)
	}
	if legacy == nil || legacy.TokensIn != 50 || legacy.CacheHitRate != nil || legacy.CacheStatus != CacheStatusUnknown {
		t.Fatalf("legacy = %+v", legacy)
	}
	tu, err := s.TaskUsage(ctx, "01USUM01")
	if err != nil || tu.CacheHitRate == nil || *tu.CacheHitRate != 0.8 || len(tu.ModelSubtotals) != 1 || tu.ModelSubtotals[0].Model != "gpt-5-codex" {
		t.Fatalf("TaskUsage = %+v, err=%v", tu, err)
	}
}

func TestTaskUsageContext(t *testing.T) {
	ctx := context.Background()
	cases := []struct {
		name      string
		agent     string
		taskModel *string
		tokensIn  int
		records   []UsageRecord
		wantTok   int64
		wantModel string
	}{
		{
			name: "latest request not sum", agent: "claude-code", taskModel: ptr("claude-sonnet-4-6"),
			records: []UsageRecord{
				usageRec("t", 1, NowMilli(), "claude-code", func(r *UsageRecord) {
					r.Model, r.InputTokens, r.OutputTokens, r.CacheReadTokens = ptr("claude-sonnet-4-6"), ptr(100), ptr(10), ptr(1000)
					r.CacheStatus, r.InputSemantics = CacheStatusReported, InputSemanticsUncachedOnly
				}),
				usageRec("t", 2, NowMilli(), "claude-code", func(r *UsageRecord) {
					r.Model, r.InputTokens, r.OutputTokens, r.CacheReadTokens = ptr("claude-sonnet-4-6"), ptr(200), ptr(10), ptr(2000)
					r.CacheStatus, r.InputSemantics = CacheStatusReported, InputSemanticsUncachedOnly
				}),
				usageRec("t", 3, NowMilli(), "codex", func(r *UsageRecord) {
					r.Model, r.InputTokens = ptr("gpt-5-codex"), ptr(50_000)
				}),
				usageRec("t", 4, NowMilli(), "claude-code", func(r *UsageRecord) {
					r.Model, r.OutputTokens = ptr("claude-sonnet-4-6"), ptr(10)
				}),
				usageRec("t", 5, NowMilli(), "claude-code", func(r *UsageRecord) {
					r.Model, r.Provider, r.InputTokens, r.InputSemantics = ptr("claude-sonnet-4-6"), ptr("controller"), ptr(99_999), InputSemanticsUncachedOnly
				}),
			},
			wantTok: 2200, wantModel: "claude-sonnet-4-6",
		},
		{
			name: "falls back to pinned model", agent: "codex", taskModel: ptr("gpt-5-codex"),
			records: []UsageRecord{
				usageRec("t", 1, NowMilli(), "codex", func(r *UsageRecord) {
					r.InputTokens, r.InputSemantics = ptr(700), InputSemanticsTotalIncludesCache
				}),
			},
			wantTok: 700, wantModel: "gpt-5-codex",
		},
		{
			name: "empty without input counts", agent: "codex", tokensIn: 500,
			wantTok: 0, wantModel: "",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			s := openTestStore(t)
			seedTask(t, s, "t", func(tk *Task) {
				tk.Agent, tk.Status, tk.Model, tk.TokensIn = tc.agent, "running", tc.taskModel, tc.tokensIn
			})
			for _, rec := range tc.records {
				if err := s.InsertUsageRecord(ctx, rec); err != nil {
					t.Fatal(err)
				}
			}
			usage, err := s.TaskUsage(ctx, "t")
			if err != nil {
				t.Fatal(err)
			}
			if usage.Context.Tokens != tc.wantTok || usage.Context.Model != tc.wantModel {
				t.Fatalf("context = %+v, want %d on %q", usage.Context, tc.wantTok, tc.wantModel)
			}
			if tc.name == "latest request not sum" && usage.TokensIn == usage.Context.Tokens {
				t.Fatalf("context %d equals session total %d", usage.Context.Tokens, usage.TokensIn)
			}
		})
	}
}
