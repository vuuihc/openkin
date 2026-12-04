import { describe, expect, it } from "vitest";
import type { PhoneProjectBucket } from "./phoneSessionBuckets";
import { sortSessionBuckets } from "./sessionBucketOrder";

const bucket = (key: string, over: Partial<PhoneProjectBucket> = {}): PhoneProjectBucket => ({
  key,
  label: key,
  cwd: key.startsWith("/") ? key : "",
  rows: [],
  lastActivityAt: 0,
  createdAt: 0,
  hasActiveTask: false,
  ...over,
});

const keys = (buckets: PhoneProjectBucket[], opts: Partial<Parameters<typeof sortSessionBuckets>[1]> = {}) =>
  sortSessionBuckets(buckets, { sortMode: "active", pinned: [], lastInteracted: {}, ...opts }).map((b) => b.key);

describe("sortSessionBuckets", () => {
  it("puts unassigned and imported last regardless of activity clock", () => {
    expect(
      keys([
        bucket("imported\u0000mac", { lastActivityAt: 999 }),
        bucket("__unassigned__", { lastActivityAt: 500 }),
        bucket("/work/alpha", { lastActivityAt: 1 }),
      ]),
    ).toEqual(["/work/alpha", "__unassigned__", "imported\u0000mac"]);
  });

  it("prioritizes pins (unless archived), active tasks, lastInteracted, and created mode", () => {
    const list = [
      bucket("/work/alpha", { lastActivityAt: 100, createdAt: 300 }),
      bucket("/work/beta", { lastActivityAt: 200, createdAt: 200 }),
      bucket("/work/gamma", { lastActivityAt: 300, createdAt: 100 }),
    ];
    expect(keys(list, { pinned: ["/work/gamma", "/work/beta"] })).toEqual(["/work/gamma", "/work/beta", "/work/alpha"]);
    expect(keys(list, { pinned: ["/work/alpha"], archived: true })).toEqual(["/work/gamma", "/work/beta", "/work/alpha"]);
    expect(keys(list, { sortMode: "created" })).toEqual(["/work/alpha", "/work/beta", "/work/gamma"]);
    expect(keys([bucket("/work/idle", { lastActivityAt: 300 }), bucket("/work/run", { lastActivityAt: 100, hasActiveTask: true })])).toEqual([
      "/work/run",
      "/work/idle",
    ]);
    expect(keys([bucket("/work/old", { lastActivityAt: 100 }), bucket("/work/touched", { lastActivityAt: 50 })], { lastInteracted: { "/work/touched": 1000 } })).toEqual([
      "/work/touched",
      "/work/old",
    ]);
  });
});
