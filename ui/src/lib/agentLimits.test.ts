import { describe, expect, it } from "vitest";
import {
  agentLimitProgress,
  agentLimitStatus,
  combinedStatus,
  formatLimitLabel,
  quotaWait,
  waitParts,
} from "./agentLimits";
import { formatCost } from "../api/client";
import { formatTokenCount } from "./usage";

describe("agentLimits", () => {
  it("computes progress and clamps barPct at 100, returning null for missing/zero limits", () => {
    expect(agentLimitProgress(5, undefined)).toBeNull();
    expect(agentLimitProgress(5, 0)).toBeNull();
    expect(agentLimitProgress(5, 10)).toMatchObject({ ratio: 0.5, barPct: 50, status: "ok" });
    expect(agentLimitProgress(15, 10)).toMatchObject({ ratio: 1.5, barPct: 100, status: "over" });
  });

  it.each([
    [0, "ok"],
    [0.79, "ok"],
    [0.8, "warn"],
    [0.99, "warn"],
    [1.0, "over"],
    [1.5, "over"],
  ] as const)("agentLimitStatus(%s) -> %s", (ratio, want) => {
    expect(agentLimitStatus(ratio)).toBe(want);
  });

  it("formats spend/token labels and combines statuses by highest severity", () => {
    expect(formatLimitLabel(3.2, 10, "spend")).toBe(`${formatCost(3.2)} / ${formatCost(10)}`);
    expect(formatLimitLabel(120000, 500000, "tokens")).toBe(`${formatTokenCount(120000)} / ${formatTokenCount(500000)}`);
    expect([
      combinedStatus("ok", "ok"),
      combinedStatus("ok", "warn"),
      combinedStatus("warn", "ok"),
      combinedStatus("ok", "over"),
      combinedStatus("over", "warn"),
    ]).toEqual(["ok", "warn", "warn", "over", "over"]);
  });

  it("computes quotaWait and waitParts", () => {
    const periodStart = new Date(2026, 10, 11, 0, 0, 0).toISOString();
    const now = new Date(2026, 10, 11, 10, 12, 0).getTime();

    expect(quotaWait({ status: "over", period_start: periodStart }, now - 12 * 60_000, now)).toEqual({
      waiting: true,
      elapsedMs: 12 * 60_000,
      recoveryAt: new Date(2026, 10, 12, 0, 0, 0).getTime(),
    });
    expect(quotaWait({ status: "over", period_start: periodStart }, null, now)).toMatchObject({
      waiting: true,
      elapsedMs: null,
    });
    expect(quotaWait({ status: "warn", period_start: periodStart }, now, now)).toEqual({
      waiting: false,
      elapsedMs: null,
      recoveryAt: null,
    });
    expect(quotaWait(null, now, now).waiting).toBe(false);

    expect(waitParts(0)).toEqual({ hours: 0, minutes: 0 });
    expect(waitParts(12 * 60_000 + 59_000)).toEqual({ hours: 0, minutes: 12 });
    expect(waitParts((65 * 60 + 5) * 1000)).toEqual({ hours: 1, minutes: 5 });
  });
});
