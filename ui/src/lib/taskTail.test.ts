import { describe, expect, it } from "vitest";
import type { Task } from "../api/client";
import { mergeTaskTail } from "./taskTail";

const task = (id: string, over: Partial<Task> = {}): Task => ({
  id,
  title: id,
  agent: "kin",
  cwd: "/tmp",
  prompt: "",
  status: "succeeded",
  tokens_in: 0,
  tokens_out: 0,
  created_at: 1,
  event_epoch: 0,
  ...over,
});

describe("mergeTaskTail", () => {
  it("returns live array unchanged when tail is empty and preserves live order", () => {
    const live = [task("c"), task("b")];
    expect(mergeTaskTail(live, [], () => undefined)).toBe(live);
    expect(mergeTaskTail(live, [task("b"), task("a")], () => undefined).map((t) => t.id)).toEqual(["c", "b", "a"]);
  });

  it("prefers newer store copies, falls back to page copy, and drops deleted rows", () => {
    const merged = mergeTaskTail(
      [task("a")],
      [task("b"), task("c"), task("gone")],
      (id) => (id === "b" ? task("b", { status: "running" }) : id === "gone" ? null : undefined),
    );
    expect(merged.map((t) => [t.id, t.status])).toEqual([["a", "succeeded"], ["b", "running"], ["c", "succeeded"]]);
  });
});
