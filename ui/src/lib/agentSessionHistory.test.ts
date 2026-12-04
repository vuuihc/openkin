import { describe, expect, it } from "vitest";
import type { AgentSessionHistoryItem } from "../api/client";
import { buildChatItems, groupIntoTurns, mergeProcessRuns } from "../components/chat/transcriptProjection";
import {
  agentSessionHistoryToTaskEvents,
  agentSessionTurnStart,
  countAgentSessionUserTurns,
  mergeAgentSessionMessageChunks,
} from "./agentSessionHistory";

const item = (
  message_id: string,
  role: AgentSessionHistoryItem["role"],
  text: string,
  kind: AgentSessionHistoryItem["kind"] = "message",
): AgentSessionHistoryItem => ({
  agent_id: "claude-code",
  external_ref: "session-1",
  message_id,
  kind,
  role,
  text,
  occurred_at: 1,
  source_rev: "rev-1",
});

describe("agentSessionHistoryToTaskEvents", () => {
  it("projects multi-turn history and mid-turn process steps into transcript items and turns", () => {
    const events = agentSessionHistoryToTaskEvents(
      [
        item("u1", "user", "Draw a diagram"),
        item("a1", "assistant", "I will inspect"),
        item("r1", "assistant", "thinking", "reasoning"),
        item("t1", "tool", "call draw", "tool_call"),
        item("t1", "tool", "draw complete", "tool_result"),
        item("a2", "assistant", "# Result\n\nDone"),
        item("u2", "user", "Make it larger"),
        item("a3", "assistant", "## Updated\n\nDone"),
      ],
      "agent-session-1",
      "claude-code",
    );
    const chatItems = mergeProcessRuns(buildChatItems(events, "claude-code", undefined, true));
    expect(chatItems.map((e) => e.kind)).toEqual(["message", "progress", "message", "message", "message"]);
    expect(chatItems[0]).toMatchObject({ kind: "message", speaker: "user" });
    if (chatItems[1]?.kind !== "progress") throw new Error("expected progress");
    expect(chatItems[1].steps.map((e) => e.kind)).toEqual(["note", "note", "tool"]);
    expect(chatItems[2]).toMatchObject({ kind: "message", speaker: "claude-code", text: "# Result\n\nDone" });
    expect(chatItems[4]).toMatchObject({ kind: "message", speaker: "claude-code", text: "## Updated\n\nDone" });

    const midTurn = agentSessionHistoryToTaskEvents(
      [item("u1", "user", "Draw"), item("r1", "assistant", "thinking", "reasoning"), item("t1", "tool", "call", "tool_call")],
      "agent-session-1",
      "claude-code",
    );
    const turns = groupIntoTurns(mergeProcessRuns(buildChatItems(midTurn, "claude-code", undefined, true)), "claude-code");
    expect(turns).toHaveLength(2);
    expect(turns[1]?.kind).toBe("agent");
    if (turns[1]?.kind !== "agent") throw new Error("expected agent turn");
    expect(turns[1].items).toMatchObject([{ kind: "progress" }]);
  });

  it("emits truncated notice right after cut message only when truncatedNotice is set", () => {
    const cut: AgentSessionHistoryItem = { ...item("a1", "assistant", "Stops"), truncated: true };
    const withNotice = agentSessionHistoryToTaskEvents([item("u1", "user", "Q"), cut], "s1", "claude-code", { truncatedNotice: "cut off" });
    expect(withNotice.map((e) => e.type)).toEqual(["message", "message", "notice", "result"]);
    expect(withNotice[2]?.payload).toMatchObject({ message: "cut off" });

    expect(agentSessionHistoryToTaskEvents([cut], "s1", "claude-code").some((e) => e.type === "notice")).toBe(false);
    expect(agentSessionHistoryToTaskEvents([item("a1", "assistant", "Whole")], "s1", "claude-code", { truncatedNotice: "cut off" }).some((e) => e.type === "notice")).toBe(false);
  });
});

describe("mergeAgentSessionMessageChunks & turn budget", () => {
  it("merges same-message chunks, keeps separate turns, and preserves truncated", () => {
    const merged = mergeAgentSessionMessageChunks([
      item("user-1:0", "user", "first"),
      item("user-1:1", "user", "second"),
      item("user-2", "user", "new turn"),
    ]);
    expect(merged.map((m) => m.text)).toEqual(["first\n\nsecond", "new turn"]);

    const cutMerged = mergeAgentSessionMessageChunks([
      item("a1:0", "assistant", "part 1"),
      { ...item("a1:1", "assistant", "part 2"), truncated: true },
    ]);
    expect(cutMerged).toHaveLength(1);
    expect(cutMerged[0]!.truncated).toBe(true);
  });

  it("counts user turns ignoring tools/chunks and finds Nth-newest turn start", () => {
    const chunked = [
      item("u1", "user", "One"),
      item("t1", "tool", "call", "tool_call"),
      item("u2:0", "user", "Two, part one"),
      item("u2:1", "user", "Two, part two"),
      item("a2", "assistant", "Answer"),
    ];
    expect(countAgentSessionUserTurns(chunked)).toBe(2);
    expect(agentSessionTurnStart(chunked, 1)).toBe(2);
    expect(agentSessionTurnStart([item("u1", "user", "One"), item("a1", "assistant", "A")], 3)).toBe(0);

    const sixTurns = Array.from({ length: 6 }, (_, i) => [
      item(`u${i + 1}`, "user", `Question ${i + 1}`),
      item(`t${i + 1}`, "tool", "call", "tool_call"),
      item(`a${i + 1}`, "assistant", `Answer ${i + 1}`),
    ]).flat();
    const start = agentSessionTurnStart(sixTurns, 3);
    expect(sixTurns[start]!.text).toBe("Question 4");
    expect(sixTurns.slice(start).filter((e) => e.role === "user")).toHaveLength(3);
  });
});
