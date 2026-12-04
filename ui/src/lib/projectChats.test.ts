import { describe, expect, it, vi } from "vitest";
import type { AgentSession, Task } from "../api/client";
import { latestImportAt, loadProjectChats, projectChatRows, projectNewChatTarget, projectRoots } from "./projectChats";

const task = (id: string, created_at: number, over: Partial<Task> = {}): Task => ({
  id, created_at, title: id, agent: "kin", cwd: "/work/alpha", prompt: "", status: "succeeded", tokens_in: 0, tokens_out: 0, event_epoch: 0, ...over,
});
const session = (id: string, over: Partial<AgentSession> = {}): AgentSession => ({
  id, agent_id: "claude-code", external_ref: id, title: id, cwd: "/work/alpha", status: "idle", first_seen_at: 0, last_seen_at: 0, updated_at: 0, linked: false, ...over,
});
const COPY = { untitled: "Untitled chat" };

describe("projectChatRows", () => {
  it("merges tasks and deduplicated sessions newest-first, separating task vs session even on matching id", () => {
    const rows = projectChatRows(
      [task("a", 10), task("same", 30, { finished_at: 40 })],
      [session("s1", { updated_at: 20 }), session("s1", { updated_at: 20 }), session("same", { updated_at: 25 })],
      COPY,
      "self",
    );
    expect(rows.map((r) => [r.key, r.at, Boolean(r.task), Boolean(r.session)])).toEqual([
      ["same", 40, true, false], ["same", 25, false, true], ["s1", 20, false, true], ["a", 10, true, false],
    ]);
  });

  it("resolves titles, opaque imports, remote flags, limit, and default 100 cap", () => {
    const rows = projectChatRows(
      [task("renamed", 50, { title: "Old" }), task("blank-rename", 40, { title: "", prompt: "fix build" }), task("empty", 30, { title: "", prompt: "" }), task("here", 20, { executing_device_id: "self" })],
      [session("there", { title: "0123456789abcdef0123456789abcdef", external_ref: "0123456789abcdef0123456789abcdef", project_label: "alpha", updated_at: 10, device_id: "other" })],
      COPY,
      "self",
      100,
      { renamed: "New name", "blank-rename": "   " },
    );
    expect(rows.map((r) => [r.key, r.title, r.remote])).toEqual([
      ["renamed", "New name", false],
      ["blank-rename", "fix build", false],
      ["empty", "Untitled chat", false],
      ["here", "here", false],
      ["there", expect.stringContaining("Claude Code"), true],
    ]);
    expect(rows[4]!.title).toContain("alpha");
    expect(projectChatRows([task("t1", 10), task("t2", 30)], [session("s1", { updated_at: 20 })], COPY, "self", 2).map((r) => r.key)).toEqual(["t2", "s1"]);
    expect(projectChatRows(Array.from({ length: 101 }, (_, i) => task(`t${i}`, i)), [], COPY, "self")).toHaveLength(100);
  });
});

describe("projectNewChatTarget, projectRoots & latestImportAt", () => {
  it.each([
    [{ roots: [" /work/alpha "] }, { kind: "cwd", href: "/new?cwd=%2Fwork%2Falpha" }],
    [{ roots: ["/work/alpha-config", "/work/alpha"] }, { kind: "picker", href: "/new" }],
    [{ roots: [] }, { kind: "no-root" }],
    [{}, { kind: "no-root" }],
    [null, { kind: "no-root" }],
  ])("projectNewChatTarget(%o)", (project, want) => {
    expect(projectNewChatTarget(project)).toEqual(want);
  });

  it("normalizes projectRoots and computes latestImportAt", () => {
    expect(projectRoots({ roots: [" /work/a ", "", "  ", "/work/b"] })).toEqual(["/work/a", "/work/b"]);
    expect([projectRoots({ roots: [] }), projectRoots(null)]).toEqual([[], []]);
    expect(latestImportAt([session("old", { first_seen_at: 10 }), session("new", { first_seen_at: 30 }), session("zero", { first_seen_at: 0 })])).toBe(30);
    expect([latestImportAt([]), latestImportAt([session("s", { first_seen_at: 0 })])]).toEqual([null, null]);
  });
});

describe("loadProjectChats", () => {
  const load = (over: Partial<Parameters<typeof loadProjectChats>[0]>) =>
    loadProjectChats({
      projectId: "p1",
      roots: ["/work/a"],
      feed: { tasks: async () => [], sessions: async () => [] },
      copy: { untitled: "Untitled chat", loadFailed: "Could not load" },
      selfDeviceId: "self",
      ...over,
    });

  it("merges feeds, handles partial root failures, and surfaces task/malformed errors", async () => {
    const full = await load({
      roots: ["/work/a", "/work/b"],
      feed: {
        tasks: async () => [task("t1", 50)],
        sessions: async (root) => [session(`s-${root}`, { cwd: root, updated_at: 20, first_seen_at: 40 })],
      },
    });
    expect(full).toMatchObject({ projectId: "p1", partial: false, error: null, lastImportAt: 40 });
    expect(full!.rows.map((r) => r.key)).toEqual(["t1", "s-/work/a", "s-/work/b"]);

    const partial = await load({
      roots: ["/work/a", "/work/b"],
      feed: {
        tasks: async () => [task("t1", 10)],
        sessions: async (root) => {
          if (root === "/work/b") throw new Error("unreachable");
          return [session("s-a", { cwd: root, updated_at: 20 })];
        },
      },
    });
    expect(partial?.rows.map((r) => r.key)).toEqual(["s-a", "t1"]);
    expect([partial?.partial, partial?.error]).toEqual([true, null]);

    for (const [tasksFn, wantError] of [
      [async () => { throw new Error("task feed down"); }, "task feed down"],
      [async () => { throw "nope"; }, "Could not load"],
      [async () => [{ ...task("t1", 10), title: 42 } as unknown as Task], "Could not load"],
    ] as const) {
      expect(await load({ feed: { tasks: tasksFn, sessions: async () => [session("s1", { updated_at: 20 })] } })).toMatchObject({
        error: wantError, rows: [], partial: false,
      });
    }
  });

  it("drops superseded reads after tasks or sessions await and checks isCurrent twice", async () => {
    for (const stage of ["tasks", "sessions"] as const) {
      let current = true;
      const outcome = await load({
        feed: {
          tasks: async () => { if (stage === "tasks") current = false; return [task("t1", 10)]; },
          sessions: async () => { if (stage === "sessions") current = false; return [session("s1", { updated_at: 20 })]; },
        },
        isCurrent: () => current,
      });
      expect(outcome).toBeNull();
    }

    const isCurrent = vi.fn(() => true);
    await load({ isCurrent });
    expect(isCurrent).toHaveBeenCalledTimes(2);
  });
});
