import { describe, expect, it, jest } from "@jest/globals";
import {
  applyFolds,
  createMemoryFoldStore,
  filterGroups,
  foldStateKey,
  type ConversationRow,
  type DeviceGroup,
} from "./listModel";

const row = (id: string, title: string, agentId = "kin"): ConversationRow => ({
  id, title, agentId, at: 1, timeLabel: "t1", statusKey: "sessions.statusSucceeded",
  status: "succeeded", pending: 0, remote: false,
});

const groups = (): DeviceGroup[] => [
  {
    id: "dev-a", label: "Laptop", isSelf: true, online: true, count: 3,
    projects: [
      { key: "/work/alpha", label: "alpha", open: true, lastActivityAt: 1000, rows: [row("a1", "Fix the parser", "codex"), row("a2", "Write docs", "kin")] },
      { key: "/work/beta", label: "beta", open: false, lastActivityAt: 900, rows: [row("b1", "Parser follow-up", "kin")] },
    ],
  },
  {
    id: "dev-b", label: "Studio", isSelf: false, online: true, count: 1,
    projects: [{ key: "/work/gamma", label: "gamma", open: true, lastActivityAt: 800, rows: [row("g1", "Ship it", "kin")] }],
  },
];

describe("KIN-MOBILE-001 R3 list search", () => {
  it("KIN-MOBILE-001 R3: matches title and agent case-insensitively and updates group count", () => {
    const byTitle = filterGroups(groups(), "PARSER");
    expect(byTitle.map((d) => d.label)).toEqual(["Laptop"]);
    expect(byTitle[0]!.projects.map((p) => p.label)).toEqual(["alpha", "beta"]);
    expect(byTitle[0]!.projects.flatMap((p) => p.rows.map((r) => r.id))).toEqual(["a1", "b1"]);
    expect(byTitle[0]!.count).toBe(2);

    const byAgent = filterGroups(groups(), "CODEX");
    expect(byAgent[0]!.projects.flatMap((p) => p.rows.map((r) => r.id))).toEqual(["a1"]);
  });

  it("KIN-MOBILE-001 R3: opens folded matches without writing store, and handles blank/empty queries", () => {
    const store = createMemoryFoldStore({ [foldStateKey("dev-a", "/work/beta")]: false });
    const write = jest.spyOn(store, "write");
    const folded = applyFolds(groups(), store);

    const filtered = filterGroups(folded, "follow-up");
    expect(filtered[0]!.projects[0]!.open).toBe(true);
    expect(filtered[0]!.projects[0]!.rows.map((r) => r.id)).toEqual(["b1"]);
    expect(write).not.toHaveBeenCalled();
    expect(store.read()[foldStateKey("dev-a", "/work/beta")]).toBe(false);

    expect(filterGroups(folded, "   ")).toBe(folded);
    expect(filterGroups(folded, "")).toBe(folded);
    expect(filterGroups(folded, " \t\n ")).toBe(folded);
    expect(folded[0]!.projects[1]!.open).toBe(false);
    expect(filterGroups(folded, "zzz")).toEqual([]);
  });
});
