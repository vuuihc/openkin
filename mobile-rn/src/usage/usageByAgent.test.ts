import { describe, expect, it } from "@jest/globals";
import type { UsageRow } from "../providers/providersModel";
import { usageByAgent } from "./usageByAgent";

const row = (overrides: Partial<UsageRow> = {}): UsageRow => ({
  date: "2026-11-20", agent: "planner", tasks: 2, tokens_in: 1000, tokens_out: 500, cost_usd: 0.03,
  request_count: 4, reasoning_output_tokens: 0, cache_read_tokens: 300, cache_write_tokens: 0,
  cache_eligible_input_tokens: 1200, cache_hit_rate: 0.25, cache_coverage: 1, cache_status: "reported",
  ...overrides,
});

describe("KIN-MOBILE-002 R6 usage by agent", () => {
  it("KIN-MOBILE-002 R6: groups by agent, sums cost and tokens, and sorts by spend", () => {
    const folded = usageByAgent([
      row({ agent: "codex", cost_usd: 0.01, tokens_in: 100, tokens_out: 50 }),
      row({ agent: "claude", cost_usd: 0.03, tokens_in: 200, tokens_out: 100 }),
      row({ agent: "claude", cost_usd: 0.06, tokens_in: 300, tokens_out: 150 }),
      row({ agent: "planner", cost_usd: 0.02, tokens_in: 10, tokens_out: 5 }),
    ]);
    expect(folded.map((e) => e.agent)).toEqual(["claude", "planner", "codex"]);
    expect(folded[0]!.cost).toBeCloseTo(0.09, 10);
    expect(folded[0]!).toMatchObject({ inputTokens: 500, outputTokens: 250 });
    expect(folded[0]!.share).toBeCloseTo(0.75, 10);
    expect(folded[1]!.share).toBeCloseTo(1 / 6, 10);
    expect(folded[2]!.share).toBeCloseTo(1 / 12, 10);
  });

  it("KIN-MOBILE-002 R6: handles null cost as zero and breaks equal-spend ties alphabetically", () => {
    const zeroed = usageByAgent([
      row({ agent: "codex", cost_usd: null, tokens_in: 10, tokens_out: 5 }),
      row({ agent: "claude", cost_usd: null, tokens_in: 20, tokens_out: 15 }),
    ]);
    expect(zeroed.map((e) => e.agent)).toEqual(["claude", "codex"]);
    for (const e of zeroed) expect(e).toMatchObject({ cost: 0, share: 0 });

    expect(
      usageByAgent([row({ agent: "zeta", cost_usd: 0.02 }), row({ agent: "alpha", cost_usd: 0.02 }), row({ agent: "mike", cost_usd: 0.02 })])
        .map((e) => e.agent),
    ).toEqual(["alpha", "mike", "zeta"]);
  });
});
