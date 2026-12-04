import { describe, expect, expectTypeOf, it } from "vitest";
import type { components } from "./generated/openapi";

type Task = components["schemas"]["Task"];
type TaskEvent = components["schemas"]["TaskEvent"];
type TaskEventPayload = components["schemas"]["TaskEventPayload"];
type Approval = components["schemas"]["Approval"];
type CreateTaskRequest = components["schemas"]["CreateTaskRequest"];

type IsWidened<T> = string extends T ? true : false;
type IsUnknown<T> = unknown extends T ? true : false;

const DOCUMENTED_PAYLOAD_KEYS = [
  "agent", "speaker", "source", "phase", "model", "role", "visibility",
  "execution_id", "run_execution_id", "execution_agent", "execution_step", "execution_model",
  "provider_id", "provider", "team", "fallback_from", "workspace_id", "workspace_access", "workspace_generation",
  "content", "text", "partial", "message_id", "index", "sidechain", "interrupted",
  "tool_use_id", "id", "name", "tool_name", "input", "summary", "output", "status", "ok", "parent_tool_use_id", "item",
  "approval_id", "kind", "payload", "question_id", "response", "answered_via", "decision", "decided_via", "decided_at",
  "is_error", "session_ref", "usage", "tokens_in", "tokens_out", "cost_usd", "total_cost_usd",
  "message", "error", "result", "raw", "title", "severity", "entries", "event_seq", "reason",
  "from_seq", "to_seq", "base_tree", "head_tree", "total", "files", "forked_from", "fork_from_seq",
  "line", "from_agent", "to_agent", "reset_at", "window", "replaces_seq",
] as const;

type DocumentedPayloadKeys = (typeof DOCUMENTED_PAYLOAD_KEYS)[number];
type OpaquePayloadKeys = "input" | "error" | "result" | "raw";
type PresenceCheckedPayloadKeys = Exclude<DocumentedPayloadKeys, OpaquePayloadKeys>;
type MissingPayloadKeys = {
  [K in PresenceCheckedPayloadKeys]: IsUnknown<TaskEventPayload[K]> extends true ? K : never;
}[PresenceCheckedPayloadKeys];

describe("published enums", () => {
  it("keeps every task status and treats the set as closed", () => {
    const coverage: Record<Task["status"], true> = {
      queued: true, running: true, waiting_approval: true, waiting_input: true,
      succeeded: true, failed: true, canceled: true, retrying: true,
    };
    const isClosed: IsWidened<Task["status"]> = false;
    expect(Object.keys(coverage).sort()).toEqual(
      ["canceled", "failed", "queued", "retrying", "running", "succeeded", "waiting_approval", "waiting_input"],
    );
    expect(isClosed).toBe(false);
  });

  it("keeps the permission, workspace, and approval decision sets closed", () => {
    const permission: Record<NonNullable<Task["permission_mode"]>, true> = { default: true, accept_edits: true, yolo: true };
    const workspace: Record<NonNullable<Task["workspace_mode"]>, true> = { shared: true, worktree: true };
    const requested: Record<NonNullable<CreateTaskRequest["workspace_mode"]>, true> = { auto: true, shared: true, worktree: true };
    const approval: Record<Approval["decision"], true> = { pending: true, approved: true, denied: true, expired: true };
    const closed: [
      IsWidened<NonNullable<Task["permission_mode"]>>,
      IsWidened<NonNullable<Task["workspace_mode"]>>,
      IsWidened<Approval["decision"]>,
    ] = [false, false, false];
    expect(Object.keys(permission)).toHaveLength(3);
    expect(Object.keys(workspace)).toEqual(["shared", "worktree"]);
    expect(Object.keys(requested)).toEqual(["auto", "shared", "worktree"]);
    expect(Object.keys(approval)).toHaveLength(4);
    expect(closed).toEqual([false, false, false]);
  });
});

describe("TaskEvent payload contract", () => {
  it("keeps the payload an object and declares all 76 documented keys", () => {
    const payloadDeclared: IsUnknown<TaskEvent["payload"]> = false;
    const contentDeclared: IsUnknown<TaskEventPayload["content"]> = false;
    const allDeclared: [MissingPayloadKeys] extends [never] ? true : false = true;
    expect([payloadDeclared, contentDeclared, allDeclared]).toEqual([false, false, true]);
    expect(new Set(DOCUMENTED_PAYLOAD_KEYS).size).toBe(76);
  });

  it("keeps the message delta, checkpoint, and route shapes", () => {
    expectTypeOf<TaskEventPayload["content"]>().not.toBeUnknown();
    expectTypeOf<TaskEventPayload["partial"]>().toEqualTypeOf<boolean | undefined>();
    expectTypeOf<TaskEventPayload["reason"]>().toEqualTypeOf<string | undefined>();
    expectTypeOf<TaskEventPayload["workspace_access"]>().toEqualTypeOf<
      "pending_isolation" | "source_read_only" | "writable" | "shared" | undefined
    >();
  });
});
