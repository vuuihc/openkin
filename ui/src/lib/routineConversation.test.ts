import { describe, expect, it } from "vitest";
import type { Task } from "../api/client";
import {
  conversationModeOf,
  DEFAULT_CONVERSATION_MODE,
  nextRunConversation,
  previousConversation,
} from "./routineConversation";

const task = (over: Partial<Task> = {}): Task =>
  ({
    id: "run-2",
    title: "run",
    agent: "claude-code",
    cwd: "/work/alpha",
    prompt: "go",
    status: "succeeded",
    created_at: 2,
    ...over,
  }) as Task;

describe("routineConversation", () => {
  it("resolves conversationModeOf with continue fallback", () => {
    expect(DEFAULT_CONVERSATION_MODE).toBe("continue");
    for (const raw of [undefined, {}, { conversation_mode: "" }, { conversation_mode: "other" }]) {
      expect(conversationModeOf(raw)).toBe("continue");
    }
    expect(conversationModeOf({ conversation_mode: "fresh" })).toBe("fresh");
  });

  it("resumes previous session in continue mode, clears in fresh/empty/blank mode", () => {
    const prev = task({ id: "run-1", routine_id: "r1", session_ref: " sess-1 " });
    const picked = previousConversation([prev], { id: "r1", agent: "claude-code" });
    expect(nextRunConversation("continue", picked, "/work/alpha")).toEqual({ sessionRef: "sess-1", cwd: "/work/alpha" });
    expect(nextRunConversation("fresh", picked, "/work/alpha")).toEqual({ sessionRef: null, cwd: "/work/alpha" });
    expect(nextRunConversation("continue", previousConversation([], { id: "r1", agent: "claude-code" }), "/work/alpha")).toEqual({
      sessionRef: null,
      cwd: "/work/alpha",
    });
    expect(nextRunConversation("continue", task({ session_ref: "   " }), "/work/alpha")).toEqual({
      sessionRef: null,
      cwd: "/work/alpha",
    });
  });

  it("picks newest resumable run (including failed/canceled) and stops on mismatched newest run or missing routine", () => {
    const routine = { id: "r1", agent: "claude-code", cwd: "/work/alpha", model: "m1" };
    const runs = [
      task({ id: "other-routine", routine_id: "r2", session_ref: "sess-other" }),
      task({ id: "newest", routine_id: "r1", session_ref: "sess-newest", model: "m1" }),
      task({ id: "older", routine_id: "r1", session_ref: "sess-older", model: "m1" }),
    ];
    expect(previousConversation(runs, routine)?.id).toBe("newest");

    const older = task({ id: "older", routine_id: "r1", session_ref: "sess-older", model: "m1" });
    for (const refused of [
      task({ id: "foreign", routine_id: "r1", session_ref: "s", session_ref_device_id: "node-a", model: "m1" }),
      task({ id: "wrong-agent", routine_id: "r1", agent: "codex", session_ref: "s", model: "m1" }),
      task({ id: "no-session", routine_id: "r1", model: "m1" }),
      task({ id: "elsewhere", routine_id: "r1", cwd: "/work/beta", session_ref: "s", model: "m1" }),
      task({ id: "other-model", routine_id: "r1", session_ref: "s", model: "m2" }),
      task({ id: "running", routine_id: "r1", session_ref: "s", model: "m1", status: "running" }),
    ]) {
      expect(previousConversation([refused, older], routine), refused.id).toBeUndefined();
    }

    for (const status of ["failed", "canceled"] as const) {
      expect(previousConversation([task({ id: status, routine_id: "r1", session_ref: "s", status })], { id: "r1", agent: "claude-code", cwd: "/work/alpha", model: "" })?.id).toBe(status);
    }
    expect(previousConversation([task({ routine_id: "r1", session_ref: "s" })], undefined)).toBeUndefined();
    expect(previousConversation([task({ routine_id: "r1", session_ref: "s" })], { id: "", agent: "claude-code" })).toBeUndefined();
  });
});
