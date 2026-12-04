import { describe, expect, it } from "vitest";
import type { TaskEvent, WorkerStep } from "../../api/client";
import { WORKER_STATUS_UNPLANNED, workerActivity } from "./workerActivity";

type Payload = Record<string, unknown>;
const ev = (seq: number, type: string, payload: Payload): TaskEvent => ({ task_id: "t1", event_epoch: 0, seq, ts: seq, type, payload });
const step = (index: number, patch: Partial<WorkerStep> = {}): WorkerStep => ({
  task_id: "t1", execution_id: "exec-1", step_index: index, role: "research", agent: "claude", access: "read", status: "running", attempt: 1, created_at: 1, updated_at: 1, ...patch,
});
const workerTool = (seq: number, stepNum: number, payload: Payload) =>
  ev(seq, "tool_use", { execution_id: "exec-1", execution_step: stepNum, execution_agent: "claude", execution_model: "sonnet", ...payload });
const workerRes = (seq: number, stepNum: number, payload: Payload) =>
  ev(seq, "tool_result", { execution_id: "exec-1", execution_step: stepNum, execution_agent: "claude", execution_model: "sonnet", ...payload });

describe("workerActivity", () => {
  it("groups worker steps 1-based, excludes host calls, merges tool call/result status, and handles orphan/repeated/run_id steps", () => {
    const rows = workerActivity(
      [
        ev(1, "tool_use", { execution_id: "turn-1", name: "bash" }),
        workerTool(2, 1, { tool_use_id: "a", name: "read_file", input: { path: "x" } }),
        workerRes(3, 1, { tool_use_id: "a", name: "read_file", output: "contents" }),
        workerTool(4, 1, { tool_use_id: "b", name: "bash", summary: "first" }),
        workerTool(5, 1, { tool_use_id: "b", summary: "again" }),
        workerRes(6, 1, { tool_use_id: "b", ok: false, output: "1 failed" }),
        workerTool(7, 2, { tool_use_id: "c", name: "bash" }),
        workerTool(8, 4, { tool_use_id: "d", name: "bash" }),
        ev(9, "message", { execution_id: "exec-1", execution_step: 1, text: "ignored" }),
      ],
      [step(1, { role: "second" }), step(0, { role: "first", result_summary: "3 findings", attempt: 2 })],
    );
    expect(rows.map((r) => [r.role ?? "orphan", r.total, r.unplanned])).toEqual([
      ["second", 1, false],
      ["first", 2, false],
      ["orphan", 1, true],
    ]);
    const first = rows[1]!;
    expect(first).toMatchObject({ resultSummary: "3 findings", attempt: 2 });
    expect(first.activity[0]).toMatchObject({ name: "read_file", status: "done", summary: "read", output: "contents", seq: 2, input: { path: "x" } });
    expect(first.activity[1]).toMatchObject({ name: "bash", status: "error", seq: 4, summary: "again" });
    expect(rows[2]).toMatchObject({ executionId: "exec-1", stepIndex: 3, agent: "claude", status: WORKER_STATUS_UNPLANNED, unplanned: true });
    expect(rows[2]!.role).toBeUndefined();
    expect(rows[2]!.access).toBeUndefined();
    expect(rows[2]!.attempt).toBeUndefined();
  });

  it("creates lines from orphan results, marks unplanned failures, separates executionIds, and tails long runs", () => {
    expect(workerActivity([workerRes(7, 2, { tool_use_id: "a", name: "bash", ok: false })], [])[0]).toMatchObject({
      status: "failed",
      activity: [{ name: "bash", status: "error", seq: 7 }],
    });

    const multiExec = workerActivity(
      [
        workerTool(1, 1, { tool_use_id: "a", name: "read_file" }),
        ev(2, "tool_use", { execution_id: "attempt-2", run_execution_id: "turn-1", execution_step: 1, tool_use_id: "b", name: "bash" }),
      ],
      [step(0), step(0, { execution_id: "turn-1", agent: "codex", access: "write", status: "succeeded" })],
    );
    expect(multiExec.map((r) => [r.executionId, r.activity[0]?.name])).toEqual([["exec-1", "read_file"], ["turn-1", "bash"]]);

    const tail = workerActivity(
      Array.from({ length: 9 }, (_, i) => workerTool(i + 1, 1, { tool_use_id: `t${i}`, name: `tool_${i}` })),
      [step(0)],
      { maxLines: 3 },
    )[0]!;
    expect(tail.activity.map((l) => l.name)).toEqual(["tool_6", "tool_7", "tool_8"]);
    expect(tail.total).toBe(9);
  });

  it("accumulates usage across retries and nested shapes, avoids double-counting result totals, and marks absent tokens unknown", () => {
    const u = (seq: number, p: Payload) => ev(seq, "usage", { run_execution_id: "exec-1", execution_step: 1, ...p });
    expect(workerActivity([u(1, { execution_id: "a1", input_tokens: 10, output_tokens: 2 }), u(2, { execution_id: "a2", usage: { prompt_tokens: 8, completion_tokens: 4 } })], [step(0)])[0]).toMatchObject({
      tokensIn: 18, tokensOut: 6, tokensKnown: true,
    });
    const res = ev(2, "result", { run_execution_id: "exec-1", execution_step: 1, tokens_in: 7, tokens_out: 1 });
    expect(workerActivity([res], [step(0)])[0]).toMatchObject({ tokensIn: 7, tokensOut: 1, tokensKnown: true });
    expect(workerActivity([u(0, { input_tokens: 10, output_tokens: 2 }), res], [step(0)])[0]).toMatchObject({ tokensIn: 10, tokensOut: 2 });
    expect(workerActivity([u(0, { execution_id: "a1", input_tokens: 10, output_tokens: 2 }), ev(1, "result", { execution_id: "a2", run_execution_id: "exec-1", execution_step: 1, tokens_in: 7, tokens_out: 1 })], [step(0)])[0]).toMatchObject({
      tokensIn: 17, tokensOut: 3, tokensKnown: true,
    });
    expect(workerActivity([u(1, {})], [step(0)])[0]).toMatchObject({ tokensIn: 0, tokensOut: 0, tokensKnown: false });
  });
});
