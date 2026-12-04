import { describe, expect, it } from "vitest";
import {
  readAgentPagePrefs,
  readConnectedFamilies,
  readQuotaWaitSince,
  writeAgentPagePrefs,
  writeConnectedFamilies,
  writeQuotaWaitSince,
} from "./agentPageState";

function memory(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
  };
}

const hostile = {
  getItem: (): string | null => { throw new Error("access denied"); },
  setItem: (): void => { throw new Error("access denied"); },
};

describe("agentPageState", () => {
  it("distinguishes unset vs empty connected families and survives malformed/hostile storage", () => {
    const store = memory();
    expect(readConnectedFamilies(store)).toBeNull();
    writeConnectedFamilies([], store);
    expect(readConnectedFamilies(store)).toEqual([]);
    writeConnectedFamilies(["claude", "codex"], store);
    expect(readConnectedFamilies(store)).toEqual(["claude", "codex"]);

    expect(readConnectedFamilies(memory({ "kin_agents_connected:v1": "{" }))).toBeNull();
    expect(readConnectedFamilies(memory({ "kin_agents_connected:v1": '"claude"' }))).toBeNull();
    expect(readConnectedFamilies(memory({ "kin_agents_connected:v1": '["claude", 3, "  ", null, "codex"]' }))).toEqual(["claude", "codex"]);
    expect(readConnectedFamilies(hostile)).toBeNull();
    expect(() => writeConnectedFamilies(["claude"], hostile)).not.toThrow();
  });

  it("round-trips valid agent page prefs and drops invalid/corrupt values", () => {
    const store = memory();
    writeAgentPagePrefs({ days: 30, sortKey: "tokens", sortDir: "asc" }, store);
    expect(readAgentPagePrefs(store)).toEqual({ days: 30, sortKey: "tokens", sortDir: "asc" });

    expect(readAgentPagePrefs(memory({ "kin_agents_prefs:v1": JSON.stringify({ days: 45, sortKey: "costPerTask", sortDir: "sideways" }) }))).toEqual({});
    expect(readAgentPagePrefs(memory({ "kin_agents_prefs:v1": "nope" }))).toEqual({});
    expect(readAgentPagePrefs(hostile)).toEqual({});
  });

  it("keys quota waits by agent+period, ignores bad entries, and evicts oldest watches first", () => {
    const store = memory();
    const at = Date.UTC(2026, 10, 11, 8, 0, 0);
    writeQuotaWaitSince("codex", "2026-11-11T00:00:00.000Z", at, store);
    expect(readQuotaWaitSince("codex", "2026-11-11T00:00:00.000Z", store)).toBe(at);
    expect(readQuotaWaitSince("codex", "2026-11-12T00:00:00.000Z", store)).toBeNull();
    expect(readQuotaWaitSince("claude-code", "2026-11-11T00:00:00.000Z", store)).toBeNull();
    expect(readQuotaWaitSince("codex", "p", memory({ "kin_agents_quota_wait:v1": '{"codex|p": "soon"}' }))).toBeNull();
    expect(readQuotaWaitSince("codex", "p", hostile)).toBeNull();

    const evicted = memory();
    const base = Date.UTC(2026, 10, 1);
    writeQuotaWaitSince("long-waiter", "p0", base, evicted);
    for (let i = 1; i <= 39; i++) writeQuotaWaitSince(`agent-${i}`, `p${i}`, base + i * 60_000, evicted);
    writeQuotaWaitSince("long-waiter", "p0", base + 39 * 60_000 + 1, evicted);
    for (let i = 40; i <= 45; i++) writeQuotaWaitSince(`agent-${i}`, `p${i}`, base + i * 60_000, evicted);

    expect(readQuotaWaitSince("long-waiter", "p0", evicted)).toBe(base + 39 * 60_000 + 1);
    expect(readQuotaWaitSince("agent-45", "p45", evicted)).toBe(base + 45 * 60_000);
    expect(readQuotaWaitSince("agent-7", "p7", evicted)).toBe(base + 7 * 60_000);
    expect(readQuotaWaitSince("agent-6", "p6", evicted)).toBeNull();
  });
});
