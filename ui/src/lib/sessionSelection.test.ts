import { describe, expect, it } from "vitest";
import type { Task } from "../api/client";
import type { PhoneProjectBucket, PhoneSessionRow } from "./phoneSessionBuckets";
import { rowSelectable, selectableTaskIds } from "./sessionSelection";

const row = (id: string, archived = false): PhoneSessionRow => ({
  key: id,
  at: 1,
  title: id,
  agentId: "kin",
  remote: false,
  task: {
    id,
    title: id,
    agent: "kin",
    cwd: "/work/alpha",
    prompt: "",
    status: "succeeded",
    tokens_in: 0,
    tokens_out: 0,
    created_at: 1,
    event_epoch: 0,
    ...(archived ? { archived_at: 9 } : {}),
  } as Task,
});

const imported = (id: string): PhoneSessionRow => ({
  key: id,
  at: 1,
  title: id,
  agentId: "claude",
  remote: false,
  session: { id } as unknown as PhoneSessionRow["session"],
});

const bucket = (rows: PhoneSessionRow[]): PhoneProjectBucket => ({
  key: "/work/alpha",
  label: "alpha",
  cwd: "/work/alpha",
  createdAt: 0,
  hasActiveTask: false,
  rows,
  lastActivityAt: 1,
});

describe("sessionSelection", () => {
  it("selects live or archived tasks in active scope, only archived tasks in archived scope, and never imports", () => {
    expect([rowSelectable(row("live"), "active"), rowSelectable(row("away", true), "active")]).toEqual([true, true]);
    expect([rowSelectable(row("away", true), "archived"), rowSelectable(row("live"), "archived")]).toEqual([true, false]);
    expect([rowSelectable(imported("s1"), "active"), rowSelectable(imported("s1"), "archived")]).toEqual([false, false]);

    expect(selectableTaskIds([bucket([row("a"), row("b", true), imported("s")]), bucket([row("c")])], "active")).toEqual(["a", "b", "c"]);
    expect(selectableTaskIds([bucket([row("away", true), row("project-chat")])], "archived")).toEqual(["away"]);
  });
});
