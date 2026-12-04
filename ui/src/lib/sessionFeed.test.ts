import { describe, expect, it } from "vitest";
import type { Task } from "../api/client";
import { sessionFeedTasks } from "./sessionFeed";

const task = (p: Partial<Task> & Pick<Task, "id">): Task => ({
  title: p.id,
  agent: "kin",
  cwd: "/work/alpha",
  prompt: "",
  status: "succeeded",
  tokens_in: 0,
  tokens_out: 0,
  created_at: 1,
  event_epoch: 0,
  ...p,
});
const ids = (rows: readonly Task[]) => rows.map((r) => r.id);

describe("sessionFeedTasks", () => {
  const putAway = task({ id: "put-away", archived_at: 99 });
  const live = [task({ id: "kept", status: "running", routine_id: "r1" }), task({ id: "done", routine_id: "r2" }), putAway];
  const feed = [putAway, task({ id: "archived-run", status: "running", routine_id: "r1", archived_at: 9 }), task({ id: "restored" })];

  it.each([
    ["active", undefined, undefined, ["kept", "done"]],
    ["archived", undefined, undefined, ["kept", "done", "put-away", "archived-run"]],
    ["active", "running", undefined, ["kept"]],
    ["archived", "running", undefined, ["kept", "archived-run"]],
    ["active", undefined, "r1", ["kept"]],
    ["archived", undefined, "r1", ["kept", "archived-run"]],
    ["active", undefined, "", ["kept", "done"]],
  ] as const)("scope=%s status=%s routine=%s", (scope, status, routineId, want) => {
    expect(ids(sessionFeedTasks(live, feed, scope, status, routineId))).toEqual(want);
  });
});
