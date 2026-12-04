import { describe, expect, it } from "vitest";
import type { UsageRow } from "../api/client";
import {
  cacheCoverageLabel,
  cacheRateLabel,
  cacheState,
  contextFill,
  costSourceLabelKey,
  formatTokenCount,
  primaryCostSource,
  summarizeUsage,
} from "./usage";

const row = (partial: Partial<UsageRow> = {}): UsageRow => ({
  date: "2026-11-10",
  agent: "claude-code",
  tasks: 2,
  tokens_in: 100,
  tokens_out: 50,
  cost_usd: 0.25,
  request_count: 3,
  reasoning_output_tokens: 0,
  cache_read_tokens: 40,
  cache_write_tokens: 0,
  cache_eligible_input_tokens: 100,
  cache_hit_rate: 0.4,
  cache_coverage: 1,
  cache_status: "reported",
  ...partial,
});

describe("usage formatting & cost helpers", () => {
  it("formats token counts, cache states/coverage, and dominant cost sources", () => {
    expect([formatTokenCount(999), formatTokenCount(1_250), formatTokenCount(1_250_000)]).toEqual(["999", "1.3k", "1.25M"]);

    expect(cacheState("reported", 0)).toBe("reported");
    expect(cacheRateLabel("reported", 0)).toBe("0%");
    expect(cacheState("unknown", null)).toBe("unknown");
    expect(cacheRateLabel("unknown", null)).toBe("—");
    expect(cacheState("unsupported", null)).toBe("unsupported");
    expect(cacheState("mixed", 0.42)).toBe("mixed");
    expect(cacheRateLabel("mixed", 0.42)).toBe("42%");

    expect([cacheCoverageLabel(null), cacheCoverageLabel(1), cacheCoverageLabel(0), cacheCoverageLabel(0.625)]).toEqual([
      null,
      null,
      "0%",
      "63%",
    ]);

    expect(
      primaryCostSource([
        { cost_source: "provider", cost_usd: 0.01, request_count: 1 },
        { cost_source: "price_table", cost_usd: 0.05, request_count: 2 },
      ]),
    ).toBe("price_table");
    expect([costSourceLabelKey("price_table"), costSourceLabelKey("provider"), costSourceLabelKey("unknown")]).toEqual([
      "costEstimated",
      "costProvider",
      null,
    ]);
  });
});

describe("contextFill & summarizeUsage", () => {
  it.each([
    [50_000, 200_000, { tokens: 50_000, window: 200_000, ratio: 0.25, percent: 25, level: "ok" }],
    [158_000, 200_000, { tokens: 158_000, window: 200_000, ratio: 0.79, percent: 79, level: "ok" }],
    [159_999, 200_000, { tokens: 159_999, window: 200_000, ratio: 159_999 / 200_000, percent: 80, level: "warn" }],
    [188_000, 200_000, { tokens: 188_000, window: 200_000, ratio: 0.94, percent: 94, level: "warn" }],
    [190_000, 200_000, { tokens: 190_000, window: 200_000, ratio: 0.95, percent: 95, level: "full" }],
    [260_000, 200_000, { tokens: 260_000, window: 200_000, ratio: 1, percent: 130, level: "full" }],
  ])("contextFill(%d, %d)", (tokens, win, want) => {
    expect(contextFill({ tokens }, win)).toEqual(want);
  });

  it("returns null from contextFill when tokens or window are missing or invalid", () => {
    for (const [usage, win] of [
      [{ tokens: 1000 }, 0],
      [{ tokens: 1000 }, null],
      [{ tokens: 1000 }, undefined],
      [{ tokens: 0 }, 200_000],
      [{}, 200_000],
      [null, 200_000],
      [undefined, 200_000],
      [{ tokens: -5 }, 200_000],
      [{ tokens: Number.NaN }, 200_000],
    ] as const) {
      expect(contextFill(usage, win)).toBeNull();
    }
  });

  it("summarizes empty, aggregated daily, and mixed-cache rows", () => {
    expect(summarizeUsage([])).toMatchObject({ empty: true, cost: 0, byDay: [] });
    expect(summarizeUsage(null).empty).toBe(true);

    const totals = summarizeUsage([
      row({ date: "2026-11-10", cost_usd: 0.25, tasks: 2 }),
      row({ date: "2026-11-09", cost_usd: 0.5, tasks: 1, agent: "codex" }),
      row({ date: "2026-11-10", cost_usd: 0.25, tasks: 3, agent: "codex" }),
    ]);
    expect(totals).toMatchObject({
      empty: false,
      tasks: 6,
      tokens: 450,
      cacheRead: 120,
      cacheEligible: 300,
      cacheStatus: "reported",
      byDay: [["2026-11-09", 0.5], ["2026-11-10", 0.5]],
    });
    expect(totals.cost).toBeCloseTo(1);
    expect(summarizeUsage([row({ cache_status: "reported" }), row({ cache_status: "unsupported", agent: "codex" })]).cacheStatus).toBe("mixed");
  });
});
