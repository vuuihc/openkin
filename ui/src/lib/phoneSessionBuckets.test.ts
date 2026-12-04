import { describe, expect, it } from "vitest";
import type { AgentSession, Task } from "../api/client";
import type { Machine } from "./devices";
import {
  archivedCwdFor,
  bucketKeyFor,
  filterProjectBuckets,
  groupProjectBucketsByDevice,
  IMPORTED_BUCKET_PREFIX,
  isBucketCollapsed,
  isImportedBucket,
  phoneProjectBuckets,
  PINNED_BUCKET,
  pinnedRowDeviceName,
  UNASSIGNED_PROJECT,
  withPinnedBucket,
  type PhoneBucketScope,
  type PhoneProjectRecord,
} from "./phoneSessionBuckets";

const COPY = { untitled: "Untitled", noProject: "No project", imported: "Imported sessions" };
const task = (id: string, cwd = "/work/alpha", created_at = 1, over: Partial<Task> = {}): Task => ({
  id, cwd, created_at, title: id, agent: "kin", prompt: "", status: "succeeded", tokens_in: 0, tokens_out: 0, event_epoch: 0, ...over,
});
const session = (id: string, cwd = "/work/alpha", over: Partial<AgentSession> = {}): AgentSession => ({
  id, cwd, agent_id: "claude-code", external_ref: id, title: id, status: "idle", first_seen_at: 0, last_seen_at: 0, updated_at: 0, linked: false, ...over,
});
const machine = (id: string, label: string, isSelf = false): Machine => ({ id, label, isSelf, online: true, roots: [], agents: [] });

type Opts = {
  self?: string;
  archived?: string[];
  scope?: PhoneBucketScope;
  projectFor?: (cwd: string | undefined) => PhoneProjectRecord | undefined;
  orders?: Readonly<Record<string, readonly string[]>>;
  localTitles?: Readonly<Record<string, string>>;
};
const buckets = (tasks: Task[], sessions: AgentSession[] = [], o: Opts = {}) =>
  phoneProjectBuckets(tasks, sessions, o.self ?? "self", COPY, o.archived ?? [], o.scope ?? "active", o.projectFor ?? (() => undefined), o.orders, o.localTitles ?? {});

const recordsFrom = (records: readonly { id?: string; name: string; roots: readonly string[] }[]) => {
  const byKey = new Map<string, PhoneProjectRecord>();
  for (const r of records) {
    const made: PhoneProjectRecord = { id: r.id ?? r.name, name: r.name, roots: r.roots };
    for (const root of r.roots) {
      const k = bucketKeyFor(root);
      if (k !== UNASSIGNED_PROJECT && !byKey.has(k)) byKey.set(k, made);
    }
  }
  return (cwd: string | undefined) => byKey.get(bucketKeyFor(cwd));
};

describe("phoneProjectBuckets", () => {
  it("groups by normalized project, splits imports per machine, and puts unassigned last", () => {
    const rows = buckets(
      [task("a", "/work/alpha", 10), task("b", "/work/alpha/", 20), task("c", "/work/beta", 30), task("loose", "", 100)],
      [session("s1", "/work/a", { updated_at: 1 }), session("s2", "/work/b", { updated_at: 2 }), session("s-other", "/work/c", { updated_at: 3, device_id: "other" })],
    );
    expect(rows.map((b) => b.key)).toEqual(["/work/beta", "/work/alpha", UNASSIGNED_PROJECT, IMPORTED_BUCKET_PREFIX + "other", IMPORTED_BUCKET_PREFIX + "self"]);
    expect(rows[1]!.rows.map((r) => r.key)).toEqual(["b", "a"]);
    expect(rows[2]!.label).toBe("No project");
    expect(rows[3]!.rows.map((r) => r.key)).toEqual(["s-other"]);
    expect(rows[4]!.rows.map((r) => r.key)).toEqual(["s2", "s1"]);
  });

  it("orders needs-you > running > terminal newest-first (by finished_at), in both scopes and pinned", () => {
    const feed = [
      task("done-early", "/work/alpha", 1, { finished_at: 90, status: "succeeded" }),
      task("failed", "/work/alpha", 85, { status: "failed" }),
      task("canceled", "/work/alpha", 80, { status: "canceled" }),
      task("queued", "/work/alpha", 10, { status: "queued" }),
      task("retrying", "/work/alpha", 30, { status: "retrying" }),
      task("run", "/work/alpha", 60, { status: "running" }),
      task("approve", "/work/alpha", 10, { status: "waiting_approval" }),
      task("input", "/work/alpha", 40, { status: "waiting_input" }),
    ];
    const expected = ["input", "approve", "run", "retrying", "queued", "done-early", "failed", "canceled"];
    expect(buckets(feed)[0]!.rows.map((r) => r.key)).toEqual(expected);
    expect(buckets(feed, [], { archived: ["/work/alpha"], scope: "archived" })[0]!.rows.map((r) => r.key)).toEqual(expected);
    const pinned = withPinnedBucket(buckets(feed), new Set(["done-early", "input"]), "Pinned");
    expect(pinned[0]!.key).toBe(PINNED_BUCKET);
    expect(pinned[0]!.rows.map((r) => r.key)).toEqual(["input", "done-early"]);
  });

  it("applies manual task orders per bucket and in the pinned bucket", () => {
    const out = buckets(
      [task("waiting", "/work/alpha", 10, { status: "waiting_input" }), task("finished", "/work/alpha", 90), task("beta-old", "/work/beta", 10), task("beta-new", "/work/beta", 20)],
      [],
      { orders: { "/work/alpha": ["finished", "waiting"] } },
    );
    expect(out.find((b) => b.key === "/work/alpha")!.rows.map((r) => r.key)).toEqual(["finished", "waiting"]);
    expect(out.find((b) => b.key === "/work/beta")!.rows.map((r) => r.key)).toEqual(["beta-new", "beta-old"]);
    const pinned = withPinnedBucket(out, new Set(["finished", "waiting"]), "Pinned", { [PINNED_BUCKET]: ["finished", "waiting"] });
    expect(pinned[0]!.rows.map((r) => r.key)).toEqual(["finished", "waiting"]);
  });

  it("formats remote flags, prompt fallback, opaque import titles, and local renames", () => {
    const rows = buckets(
      [task("here", "/work/a", 1, { executing_device_id: "self", title: "", prompt: "do it" }), task("there", "/work/a", 2, { executing_device_id: "node-1", title: "", prompt: "" }), task("legacy", "/work/a", 3, { title: "Fix the build" })],
      [session("s1", "/work/a", { title: "0192f0c4-1111-4222-8333-444455556666", project_label: "alpha", updated_at: 5 })],
      { localTitles: { legacy: "Ship the build", s1: "Renamed import" } },
    );
    const byKey = new Map(rows[0]!.rows.map((r) => [r.key, r]));
    expect(byKey.get("here")).toMatchObject({ remote: false, title: "do it" });
    expect(byKey.get("there")).toMatchObject({ remote: true, title: "Untitled" });
    expect(byKey.get("legacy")).toMatchObject({ remote: false, title: "Ship the build" });
    expect(filterProjectBuckets(rows, "ship the build").flatMap((b) => b.rows.map((r) => r.key))).toEqual(["legacy"]);
    expect(filterProjectBuckets(rows, "fix the build")).toEqual([]);
    const imported = rows.find((b) => isImportedBucket(b.key))!.rows[0]!;
    expect(imported.title).toContain("alpha");
    expect(imported.title).not.toBe("Renamed import");
  });

  it("names project records, preserves empty/archived names, avoids false merges, and groups multi-root records", () => {
    const lookup = recordsFrom([{ name: "Project Alpha", roots: ["/work/alpha"] }, { name: "Alpha Archive", roots: ["/work/alpha", "/work/archive"] }]);
    const active = buckets([task("a", "/work/alpha", 1), task("u", "/work/unlisted", 2)], [], { projectFor: lookup });
    expect(active.find((b) => b.key === "/work/alpha")!.label).toBe("Project Alpha");
    expect(active.find((b) => b.key === "/work/unlisted")!.label).toBe("unlisted");
    expect(buckets([], [], { archived: ["/work/alpha"], scope: "archived", projectFor: lookup })[0]!.label).toBe("Project Alpha");
    expect(buckets([task("r", "/work/alpha", 1, { archived_at: 5, executing_device_id: "nas-1" })], [], { scope: "archived", projectFor: lookup })[0]).toMatchObject({
      key: "/work/alpha\u0000device:nas-1",
      label: "Project Alpha",
    });

    const summarize = (feed: Task[]) => buckets(feed, [], { projectFor: lookup }).map((b) => ({ key: b.key, label: b.label, roots: b.roots, rows: b.rows.map((r) => r.key) }));
    const tAlpha = task("a", "/work/alpha", 1);
    const tArchive = task("b", "/work/archive", 2);
    expect(summarize([tAlpha, tArchive])).toEqual(summarize([tArchive, tAlpha]));

    const multi = recordsFrom([{ id: "p-alpha", name: "Project Alpha", roots: ["/work/alpha", "/work/aaa-config"] }]);
    const t1 = task("a", "/work/alpha", 10);
    const t2 = task("c", "/work/aaa-config", 20);
    for (const feed of [[t1], [t2], [t1, t2]]) {
      const res = buckets(feed, [], { projectFor: multi });
      expect(res).toHaveLength(1);
      expect(res[0]).toMatchObject({ key: "/work/alpha", cwd: "/work/alpha", roots: ["/work/alpha", "/work/aaa-config"], label: "Project Alpha" });
    }
    expect(buckets([t1, t2], [], { projectFor: multi })[0]!.rows.map((r) => r.key)).toEqual(["c", "a"]);
  });

  it.each([
    ["same ref and device", { session_ref: "sess-1", session_ref_device_id: "node-a" }, { external_ref: "sess-1", device_id: "node-a", title: "Drifted" }, []],
    ["empty device = self", { session_ref: " sess-1 " }, { external_ref: "sess-1", device_id: "self" }, []],
    ["different ref same device", { session_ref: "sess-1", session_ref_device_id: "node-a" }, { external_ref: "sess-2", device_id: "node-a" }, ["imported-1"]],
    ["same ref different device", { session_ref: "sess-1", session_ref_device_id: "node-a" }, { external_ref: "sess-1", device_id: "node-b" }, ["imported-1"]],
    ["shared title only", { title: "Plan", session_ref: "sess-1", session_ref_device_id: "node-a" }, { title: "Plan", external_ref: "sess-2", device_id: "node-a" }, ["imported-1"]],
    ["blank refs", { session_ref: "   " }, { external_ref: "" }, ["imported-1"]],
  ])("dedupes task vs imported session (%s)", (_name, tOver, sOver, wantImports) => {
    const rows = buckets([task("task-1", "/work/alpha", 10, tOver)], [session("imported-1", "/work/alpha", { updated_at: 20, ...sOver })]);
    expect(rows.find((b) => b.key === "/work/alpha")!.rows.map((r) => r.key)).toEqual(["task-1"]);
    expect(rows.filter((b) => isImportedBucket(b.key)).flatMap((b) => b.rows.map((r) => r.key))).toEqual(wantImports);
  });

  it("handles active/archived scopes, individual archives, and per-machine ownership on shared paths", () => {
    const tasks = [task("a", "/work/alpha", 10), task("b", "/work/beta", 20), task("loose", "", 30)];
    expect(buckets(tasks, [session("s1", "/work/alpha", { updated_at: 30 })], { archived: ["/Work/Alpha/", "__root__"] }).map((b) => b.key)).toEqual(["/work/beta"]);
    expect(buckets(tasks, [], { scope: "archived" })).toEqual([]);
    expect(buckets(tasks, [], { archived: ["/Work/Alpha/", "/work/gamma", "__root__"], scope: "archived" }).map((b) => [b.key, b.rows.map((r) => r.key)])).toEqual([
      ["/work/alpha", ["a"]],
      ["/work/gamma", []],
      [UNASSIGNED_PROJECT, ["loose"]],
    ]);

    const putAway = task("put-away", "/work/alpha", 10, { archived_at: 99 });
    const sibling = task("sibling", "/work/alpha", 20);
    expect(buckets([putAway, sibling])[0]!.rows.map((r) => r.key)).toEqual(["sibling"]);
    expect(buckets([putAway, sibling], [], { scope: "archived" })[0]!.rows.map((r) => r.key)).toEqual(["put-away"]);
    expect(buckets([putAway], [], { archived: ["/work/alpha"] })).toEqual([]);
    expect(buckets([putAway], [], { archived: ["/work/alpha"], scope: "archived" })[0]!.rows.map((r) => r.key)).toEqual(["put-away"]);
    expect(buckets([putAway], [session("s1", "/work/alpha", { updated_at: 40 })]).map((b) => b.key)).toEqual([IMPORTED_BUCKET_PREFIX + "self"]);

    const shared = [task("local", "/work/shared", 10), task("remote", "/work/shared", 20, { executing_device_id: "nas" })];
    const sessions = [session("local-s", "/work/shared", { updated_at: 1 }), session("remote-s", "/work/shared", { updated_at: 2, device_id: "nas" })];
    const active = buckets(shared, sessions, { archived: ["/work/shared"] });
    expect(active.find((b) => b.key === "/work/shared")!.rows.map((r) => r.key)).toEqual(["remote"]);
    expect(active.find((b) => isImportedBucket(b.key))!.rows.map((r) => r.key)).toEqual(["remote-s"]);
    const archived = buckets(shared, sessions, { archived: ["/work/shared"], scope: "archived" });
    expect(archived.find((b) => b.key === "/work/shared")!.rows.map((r) => r.key)).toEqual(["local"]);
    expect(archived.find((b) => isImportedBucket(b.key))!.rows.map((r) => r.key)).toEqual(["local-s"]);
    expect(groupProjectBucketsByDevice(active, [machine("self", "Here", true), machine("nas", "NAS")], "self").map((g) => g.id)).toEqual(["nas"]);

    const splitArchived = buckets([task("rpa", "/work/shared", 30, { archived_at: 99, executing_device_id: "nas" })], [], { archived: ["/work/shared"], scope: "archived" });
    const localBucket = splitArchived.find((b) => b.key === "/work/shared")!;
    const remoteBucket = splitArchived.find((b) => b.key !== "/work/shared")!;
    expect(localBucket.rows).toEqual([]);
    expect(archivedCwdFor(localBucket.key, ["/work/shared"])).toBe("/work/shared");
    expect(remoteBucket.rows.map((r) => r.key)).toEqual(["rpa"]);
    expect(archivedCwdFor(remoteBucket.key, ["/work/shared"])).toBeUndefined();
    expect(buckets(shared, [], { self: "", archived: ["/work/shared"] }).flatMap((b) => b.rows.map((r) => r.key))).toEqual(["remote"]);
    expect(buckets(shared, [], { self: "", archived: ["/work/shared"], scope: "archived" }).flatMap((b) => b.rows.map((r) => r.key))).toEqual(["local"]);
  });
});

describe("bucket helpers & groupProjectBucketsByDevice", () => {
  const none = new Set<string>();
  const machines = [machine("mac", "MacBook", true), machine("nas", "Studio"), machine("attic", "Attic")];

  it.each([
    [true, "imported\u0000mac", false, none, none, true],
    [true, "imported\u0000mac", false, none, new Set(["imported\u0000mac"]), false],
    [false, "/work/alpha", false, none, new Set(["/work/alpha"]), false],
    [false, "/work/alpha", false, new Set(["/work/alpha"]), none, true],
    [true, "imported\u0000mac", true, none, none, false],
    [false, "/work/alpha", true, new Set(["/work/alpha"]), none, false],
  ])("isBucketCollapsed(%s, searching=%s)", (imported, stateKey, searching, collapsed, openImported, want) => {
    expect(isBucketCollapsed({ imported, stateKey, searching, collapsed, openImported })).toBe(want);
  });

  it("computes archivedCwdFor, filterProjectBuckets, withPinnedBucket, and pinnedRowDeviceName", () => {
    expect(archivedCwdFor("/work/alpha", ["/Work/Alpha/"])).toBe("/Work/Alpha/");
    expect(archivedCwdFor(UNASSIGNED_PROJECT, ["", "__root__"])).toBe("__root__");
    expect(archivedCwdFor("/work/gamma", ["/work/alpha"])).toBeUndefined();
    expect(archivedCwdFor(UNASSIGNED_PROJECT, [""])).toBeUndefined();

    const rows = buckets(
      [task("a", "/work/alpha", 1, { title: "Fix the parser", agent: "codex", prompt: "fix login" }), task("b", "/work/beta", 2, { title: "Write docs" })],
      [session("s1", "/srv/zeta/alpha", { title: "session", updated_at: 1 })],
    );
    for (const [q, want] of [["parser", ["a"]], ["  PARSER ", ["a"]], ["codex", ["a"]], ["beta", ["b"]], ["login", ["a"]], ["zeta", ["s1"]], ["   ", ["b", "a", "s1"]]] as const) {
      expect(filterProjectBuckets(rows, q).flatMap((b) => b.rows.map((r) => r.key)), q).toEqual(want);
    }

    const built = buckets([task("t1", "/work/a", 2), task("t2", "/work/a", 1)], [session("s1", "/work/b", { updated_at: 1 })]);
    const empty = { key: "/work/empty", label: "empty", cwd: "/work/empty", rows: [], lastActivityAt: 0, createdAt: 1, hasActiveTask: false };
    expect(withPinnedBucket([empty], new Set(), "置顶").map((b) => b.key)).toEqual(["/work/empty"]);
    expect(withPinnedBucket(built, new Set(["t1", "s1"]), "置顶").map((b) => [b.key, b.rows.map((r) => r.key)])).toEqual([
      [PINNED_BUCKET, ["t1"]],
      ["/work/a", ["t2"]],
      [IMPORTED_BUCKET_PREFIX + "self", ["s1"]],
    ]);

    const row = (remote: boolean, deviceId?: string) => ({ key: "t1", at: 1, title: "P", agentId: "kin", remote, deviceId });
    expect(pinnedRowDeviceName(PINNED_BUCKET, row(true, "nas"), machines)).toBe("Studio");
    expect(pinnedRowDeviceName(PINNED_BUCKET, row(true, "nas-2"), machines)).toBe("nas-2");
    expect(pinnedRowDeviceName("/work/alpha", row(true, "nas"), machines)).toBe("");
    expect(pinnedRowDeviceName(PINNED_BUCKET, row(false, "mac"), machines)).toBe("");
    expect(pinnedRowDeviceName(PINNED_BUCKET, row(false), machines)).toBe("");
  });

  it("groups by device in sidebar vs activity order with self tiebreak and includeEmptyDevices", () => {
    const raw = withPinnedBucket(
      buckets(
        [task("pinned", "/work/alpha", 1), task("local-old", "/work/shared", 10), task("local-new", "/work/gamma", 70), task("remote-new", "/work/shared", 100, { executing_device_id: "nas" })],
        [session("s", "/work/alpha", { updated_at: 200, device_id: "mac" })],
        { self: "mac" },
      ),
      new Set(["pinned"]),
      "Pinned",
    );
    const groups = groupProjectBucketsByDevice(raw, machines, "mac");
    expect(groups.map((g) => g.id)).toEqual(["mac", "nas"]);
    expect(groups[0]!.buckets.map((b) => b.key)).toEqual(["/work/gamma", "/work/shared", IMPORTED_BUCKET_PREFIX + "mac"]);
    expect(groups[1]!.buckets.map((b) => b.rows.map((r) => r.key))).toEqual([["remote-new"]]);

    const byActivity = groupProjectBucketsByDevice(
      buckets([task("local", "/work/alpha", 300), task("remote", "/srv/beta", 2000, { executing_device_id: "nas" }), task("attic", "/srv/old", 50, { executing_device_id: "attic" })], [], { self: "mac" }),
      machines,
      "mac",
      { order: "activity" },
    );
    expect(byActivity.map((g) => g.id)).toEqual(["nas", "mac", "attic"]);
    expect(byActivity[0]!.lastActivityAt).toBe(2000);

    expect(
      groupProjectBucketsByDevice(buckets([task("l", "/a", 0), task("r", "/b", 0, { executing_device_id: "nas" })], [], { self: "mac" }), machines.slice(0, 2), "mac", { order: "activity" }).map((g) => g.id),
    ).toEqual(["mac", "nas"]);
    expect(
      groupProjectBucketsByDevice(buckets([task("l", "/a", 1)], [], { self: "mac" }), machines, "mac", { order: "activity", includeEmptyDevices: true }).find((g) => g.id === "attic"),
    ).toMatchObject({ buckets: [], count: 0, online: true, isSelf: false });
  });
});
