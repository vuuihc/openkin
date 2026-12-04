import { describe, expect, it } from "@jest/globals";
import type { ChatItem, Turn } from "../../../ui/src/components/chat/transcriptProjection";
import { lastAgentTurnIndex, roundEndedUncleanly, spineFor, type SpineContext } from "./turnSpine";

const STOPPED = "已停止本轮";
const msg = (key: string, text: string): ChatItem => ({ kind: "message", key, speaker: "kin", text });
const agentTurn = (...items: ChatItem[]): Turn => ({ kind: "agent", speaker: "kin", items });
const userTurn = (text: string): Turn => ({ kind: "user", item: { kind: "message", key: `user-${text}`, speaker: "you", text } });
const standalone = (item: Extract<ChatItem, { kind: "error" | "meta" }>): Turn => ({ kind: "standalone", item });
const ctx = (overrides: Partial<SpineContext> = {}): SpineContext => ({
  lastAgentIndex: 1, running: false, failed: false, awaitingApproval: false, stoppedNote: STOPPED, ...overrides,
});
const errItem: ChatItem = { kind: "error", key: "e1", message: "命令失败" };
const stopItem: ChatItem = { kind: "meta", key: "stopped-9", label: STOPPED };

describe("KIN-MOBILE-002 R4b spine decision table", () => {
  it.each([
    ["user turn", userTurn("问"), 0, ctx(), null],
    ["standalone error", standalone({ kind: "error", key: "e1", message: "读取失败" }), 0, ctx(), null],
    ["standalone stop", standalone({ kind: "meta", key: "s1", label: STOPPED }), 0, ctx(), null],
    ["error item in done turn", agentTurn(msg("m1", "开始"), errItem), 1, ctx(), "failed"],
    ["error item outranks non-last running", agentTurn(msg("m1", "开始"), errItem), 1, ctx({ lastAgentIndex: 3, running: true }), "failed"],
    ["approval outranks running", agentTurn(msg("m1", "做到一半")), 1, ctx({ running: true, awaitingApproval: true }), "approval"],
    ["running last agent", agentTurn(msg("m1", "做到一半")), 1, ctx({ running: true }), "running"],
    ["failed last agent", agentTurn(msg("m1", "做到一半")), 1, ctx({ failed: true }), "failed"],
    ["idle last agent", agentTurn(msg("m1", "答")), 1, ctx(), "done"],
    ["earlier agent in running thread", agentTurn(msg("m2", "上一轮")), 1, ctx({ lastAgentIndex: 3, running: true, failed: true }), "done"],
    ["newest agent in running thread", agentTurn(msg("m3", "这一轮")), 3, ctx({ lastAgentIndex: 3, running: true, failed: true }), "running"],
  ] as const)("KIN-MOBILE-002 R4b: %s -> %s", (_label, turn, index, context, expected) => {
    expect(spineFor(turn, index, context)).toBe(expected);
  });

  it("KIN-MOBILE-002 R4b: trailing user turn clears live agent index and preserves stopped turn as failed", () => {
    const waiting = [userTurn("问"), agentTurn(msg("m1", "上一轮答完了")), userTurn("再问")];
    expect(lastAgentTurnIndex(waiting)).toBe(-1);
    expect(spineFor(waiting[1]!, 1, ctx({ lastAgentIndex: -1, running: true }))).toBe("done");
    expect(lastAgentTurnIndex([userTurn("问"), agentTurn(msg("m2", "这轮在做"))])).toBe(1);

    const stoppedAgent = agentTurn(msg("m1", "做到一半"), stopItem);
    const afterNewAsk = [userTurn("问"), stoppedAgent, userTurn("再问")];
    expect(roundEndedUncleanly(afterNewAsk, STOPPED)).toBe(false);
    expect(spineFor(stoppedAgent, 1, ctx({ lastAgentIndex: lastAgentTurnIndex(afterNewAsk), running: true }))).toBe("failed");
  });
});

describe("KIN-MOBILE-002 R4b round outcome", () => {
  it.each([
    ["stopped inside newest agent", [userTurn("问"), agentTurn(msg("m1", "做到一半"), stopItem)], true],
    ["errored inside newest agent", [userTurn("问"), agentTurn(msg("m1", "开始"), errItem)], true],
    ["clean agent turn", [userTurn("问"), agentTurn(msg("m1", "答完了"))], false],
    ["standalone stop after later ask", [userTurn("问"), agentTurn(msg("m1", "答完了")), userTurn("再问"), standalone(stopItem)], false],
  ] as const)("KIN-MOBILE-002 R4b: %s -> %s", (_label, turns, expected) => {
    expect(roundEndedUncleanly([...turns], STOPPED)).toBe(expected);
  });
});
