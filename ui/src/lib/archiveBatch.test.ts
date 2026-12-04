import { describe, expect, it } from "vitest";
import type { Task } from "../api/client";
import { settleArchiveBatch } from "./archiveBatch";

const ok = (id: string): PromiseSettledResult<Task> => ({
  status: "fulfilled",
  value: { id, title: id, agent: "kin", cwd: "/work/alpha", prompt: "", status: "succeeded", tokens_in: 0, tokens_out: 0, created_at: 1, event_epoch: 0 },
});
const no = (reason: string): PromiseSettledResult<Task> => ({ status: "rejected", reason: new Error(reason) });

describe("settleArchiveBatch", () => {
  it.each([
    [["a", "b", "c"], [ok("a"), no("offline"), ok("c")], ["a", "c"], ["b"]],
    [["a", "b"], [no("gone"), ok("b")], ["b"], ["a"]],
    [["a", "b"], [ok("a")], ["a"], ["b"]],
    [["a", "b"], [no("x"), no("y")], [], ["a", "b"]],
  ])("settles %j", (ids, results, movedIds, failedIds) => {
    const out = settleArchiveBatch(ids, results);
    expect(out.moved.map((r) => r.id)).toEqual(movedIds);
    expect(out.failed).toEqual(failedIds);
  });
});
