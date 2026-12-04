import { describe, expect, it } from "vitest";
import type { TaskEvent } from "../api/client";
import { runningSubagentCount } from "./subagents";

let seq = 0;
const ev = (type: string, payload: Record<string, unknown>): TaskEvent =>
  ({ task_id: "task-1", event_epoch: 0, seq: ++seq, ts: 1_700_000_000_000 + seq, type, payload }) as TaskEvent;
const call = (id: string, sidechain?: boolean) =>
  ev("tool_use", { tool_use_id: id, name: "task", ...(sidechain ? { sidechain } : {}) });
const result = (id: string) => ev("tool_result", { tool_use_id: id, name: "task", ok: true });
const hostStarted = () => ev("task_started", { session_id: "s1", visibility: { user: true, task: true } });
const workerStarted = (agent: string) =>
  ev("task_started", { session_id: "w1", agent, speaker: agent, visibility: { user: false, task: true } });

describe("runningSubagentCount", () => {
  it("tracks open sidechain calls, ignores non-sidechain/idless/duplicate results, and resets only on host start", () => {
    const c1 = call("t1", true);
    const c2 = call("t2", true);
    const c3 = call("t3", true);
    expect(runningSubagentCount([c1])).toBe(1);
    expect(runningSubagentCount([c1, result("t1")])).toBe(0);
    expect(runningSubagentCount([c1, c2, c3])).toBe(3);
    expect(runningSubagentCount([c1, c2, c3, result("t2")])).toBe(2);
    expect(runningSubagentCount([c1, c2, result("t1"), result("t1")])).toBe(1);

    expect(runningSubagentCount([call("host"), result("host")])).toBe(0);
    expect(runningSubagentCount([ev("message", { text: "w", role: "assistant" }), call("a"), result("a")])).toBe(0);
    expect(runningSubagentCount([ev("tool_use", { sidechain: true })])).toBe(0);

    const nextTurn = [c1, hostStarted()];
    expect(runningSubagentCount(nextTurn)).toBe(0);
    expect(runningSubagentCount([...nextTurn, call("fresh", true)])).toBe(1);
    expect(runningSubagentCount([hostStarted(), c1, workerStarted("codex")])).toBe(1);
  });
});
