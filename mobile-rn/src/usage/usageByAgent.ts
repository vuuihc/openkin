import type { UsageRow } from "../providers/providersModel";

export type AgentUsage = {
  /** The exact `UsageRow.agent` the rows were grouped by. */
  agent: string;
  /** This agent's cost over the window; an unpriced row counts as zero. */
  cost: number;
  inputTokens: number;
  outputTokens: number;
  share: number;
};

export function usageByAgent(rows: readonly UsageRow[]): AgentUsage[] {
  const totals = new Map<
    string,
    { cost: number; inputTokens: number; outputTokens: number }
  >();

  for (const row of rows) {
    const entry = totals.get(row.agent) ?? {
      cost: 0,
      inputTokens: 0,
      outputTokens: 0,
    };
    const cost = row.cost_usd ?? 0;
    entry.cost += Number.isFinite(cost) ? cost : 0;
    entry.inputTokens += row.tokens_in;
    entry.outputTokens += row.tokens_out;
    totals.set(row.agent, entry);
  }

  let totalCost = 0;
  for (const entry of totals.values()) totalCost += entry.cost;

  return [...totals.entries()]
    .map(([agent, entry]) => ({
      agent,
      cost: entry.cost,
      inputTokens: entry.inputTokens,
      outputTokens: entry.outputTokens,
      share:
        totalCost > 0
          ? Math.min(1, Math.max(0, entry.cost / totalCost))
          : 0,
    }))
    .sort((a, b) => b.cost - a.cost || a.agent.localeCompare(b.agent));
}
