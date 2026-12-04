import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "@jest/globals";
import { routeForPush, toHref, type PushContext, type PushRoute } from "./route";

const HUB = "https://kin.example.com";
const OTHER = "https://other.example.com";

const push = (kind: string, id: string, url: string): unknown => ({
  aps: { alert: { title: "Fixture", body: "Fixture" }, "thread-id": id },
  kin: { kind, id, url },
});

function context(pairedOrigin: string | null = HUB): PushContext & { claimed: Set<string> } {
  const claimed = new Set<string>();
  return {
    claimed,
    pairedOrigin,
    seen: (key) => (claimed.has(key) ? true : (claimed.add(key), false)),
  };
}

const KIND_ROUTES: ReadonlyArray<{ kind: string; id: string; url: string; route: PushRoute }> = [
  { kind: "approval", id: "appr-1", url: `${HUB}/tasks/task-1?focus=appr-1`, route: { kind: "thread", taskId: "task-1", focus: { approvalId: "appr-1" } } },
  { kind: "question", id: "ques-1", url: `${HUB}/tasks/task-1?focus=ques-1`, route: { kind: "thread", taskId: "task-1", focus: { questionId: "ques-1" } } },
  { kind: "quota", id: "task-1", url: `${HUB}/tasks/task-1`, route: { kind: "thread", taskId: "task-1" } },
  { kind: "worker", id: "wrkr-1", url: `${HUB}/tasks/task-9`, route: { kind: "thread", taskId: "task-9" } },
  { kind: "task", id: "task-1", url: `${HUB}/tasks/task-1`, route: { kind: "thread", taskId: "task-1" } },
  { kind: "routine", id: "task-2", url: `${HUB}/tasks/task-2`, route: { kind: "thread", taskId: "task-2" } },
  { kind: "routine", id: "routine-1", url: `${HUB}/routines`, route: { kind: "list" } },
];

describe("KIN-MOBILE-001 R7 push routing", () => {
  it.each(KIND_ROUTES)("KIN-MOBILE-001 R7: $kind routes where the node intends", (row) => {
    expect(routeForPush(push(row.kind, row.id, row.url), context())).toEqual(row.route);
  });

  it("KIN-MOBILE-001 R7: the table covers every kind notify.go sends", () => {
    const source = fs.readFileSync(path.resolve(__dirname, "../../../internal/notify/notify.go"), "utf8");
    const emitted = new Set<string>();
    const pattern = /Kind:\s*"([a-z]+)"/g;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(source)) !== null) emitted.add(match[1]);
    expect([...emitted].sort()).toEqual([...new Set(KIND_ROUTES.map((r) => r.kind))].sort());
  });

  it("KIN-MOBILE-001 R7: validates origins, schemes, relative paths, and pairing state", () => {
    expect(routeForPush(push("task", "task-1", `${OTHER}/tasks/task-9`), context())).toEqual({ kind: "thread", taskId: "task-1" });
    expect(routeForPush(push("approval", "appr-1", `${OTHER}/tasks/task-9?focus=appr-1`), context())).toEqual({ kind: "list" });
    expect(routeForPush(push("worker", "wrkr-1", `//${OTHER.slice("https://".length)}/tasks/task-9`), context())).toEqual({ kind: "list" });
    expect(routeForPush(push("worker", "wrkr-1", `${HUB}/tasks/task-1`), context("not a url"))).toEqual({ kind: "list" });
    expect(routeForPush(push("worker", "wrkr-1", "file:///tasks/task-1"), context("file:///tmp"))).toEqual({ kind: "list" });
    expect(routeForPush(push("worker", "wrkr-1", "/tasks/task-1"), context())).toEqual({ kind: "thread", taskId: "task-1" });
    expect(routeForPush(push("task", "task-1", `${HUB}/tasks/task-1`), context(null))).toEqual({ kind: "ignore", reason: "unpaired" });
    expect(routeForPush(null, context(null))).toEqual({ kind: "ignore", reason: "unpaired" });
  });

  it("KIN-MOBILE-001 R7: malformed or unroutable payloads land on list without throwing", () => {
    for (const value of [
      undefined, null, "approval", 42, [], {}, { aps: {} }, { kin: null }, { kin: [] }, { kin: {} },
      { kin: { kind: 42, id: "task-1", url: `${HUB}/tasks/task-1` } },
      { kin: { kind: "task", id: 7, url: `${HUB}/tasks/task-1` } },
      { kin: { kind: "task", id: "task-1", url: 7 } },
      push("build", "build-1", `${HUB}/tasks/task-1`),
      push("approval", "appr-1", `${HUB}/sessions`),
    ]) {
      expect(() => routeForPush(value, context())).not.toThrow();
      expect(routeForPush(value, context())).toEqual({ kind: "list" });
    }
  });

  it("KIN-MOBILE-001 R7: deduplicates per (kind, id) and isolates cross-Hub stale taps", () => {
    const ctx = context();
    const tap = push("approval", "appr-1", `${HUB}/tasks/task-1?focus=appr-1`);
    expect(routeForPush(tap, ctx)).toEqual({ kind: "thread", taskId: "task-1", focus: { approvalId: "appr-1" } });
    expect(routeForPush(tap, ctx)).toEqual({ kind: "ignore", reason: "duplicate" });
    expect(ctx.claimed.has("approval:appr-1")).toBe(true);
    expect(routeForPush(push("question", "appr-1", `${HUB}/tasks/task-1?focus=appr-1`), ctx).kind).toBe("thread");

    const otherCtx = context(OTHER);
    expect(routeForPush(tap, otherCtx)).toEqual({ kind: "list" });
    expect(routeForPush(push("approval", "appr-2", `${OTHER}/tasks/task-2?focus=appr-2`), otherCtx)).toEqual({
      kind: "thread", taskId: "task-2", focus: { approvalId: "appr-2" },
    });
  });

  it("KIN-MOBILE-001 R7: routing a tap is synchronous with no network fetch", () => {
    const original = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (() => { calls += 1; throw new Error("the tap path must not fetch"); }) as typeof fetch;
    try {
      const route = routeForPush(push("approval", "appr-1", `${HUB}/tasks/task-1?focus=appr-1`), context());
      expect(route).not.toBeInstanceOf(Promise);
      expect(toHref(route)).toBe("/thread/task-1?focus=appr-1");
      expect(calls).toBe(0);
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe("KIN-MOBILE-001 R7 hrefs", () => {
  it.each([
    [{ kind: "thread", taskId: "task-1", focus: { approvalId: "appr-1" } }, "/thread/task-1?focus=appr-1"],
    [{ kind: "thread", taskId: "task-1", focus: { questionId: "ques-1" } }, "/thread/task-1?focus=ques-1"],
    [{ kind: "thread", taskId: "task-1" }, "/thread/task-1"],
    [{ kind: "thread", taskId: "a/b c" }, "/thread/a%2Fb%20c"],
    [{ kind: "list" }, "/list"],
    [{ kind: "ignore", reason: "duplicate" }, null],
    [{ kind: "ignore", reason: "unpaired" }, null],
  ] as const)("KIN-MOBILE-001 R7: toHref(%j) -> %j", (route, expected) => {
    expect(toHref(route)).toBe(expected);
  });
});
