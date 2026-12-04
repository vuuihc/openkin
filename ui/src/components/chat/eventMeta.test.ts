import { describe, expect, it } from "vitest";
import {
  decodeCanonicalEventMeta,
  isLegacyOrchestratorSummaryWording,
  isProgressMessageMeta,
  isTaskOnlyMeta,
  resolveSpeaker,
} from "./eventMeta";

describe("decodeCanonicalEventMeta", () => {
  it("accepts explicit speaker, visibility, and phase for arbitrary plugin ids", () => {
    const meta = decodeCanonicalEventMeta(
      {
        speaker: "future-agent",
        visibility: { user: true, task: true },
        phase: "summary",
        source: "host",
      },
      "future-agent",
    );
    expect(meta).toMatchObject({
      speaker: "future-agent",
      visibility: { user: true, task: true },
      legacyVisibility: false,
      phase: "summary",
    });

    const hidden = decodeCanonicalEventMeta(
      { speaker: "future-agent", source: "orchestrator", visibility: { user: false, task: true } },
      "future-agent",
    );
    expect(isTaskOnlyMeta(hidden)).toBe(true);
  });

  it("isolates legacy visibility decoding and ignores control source labels", () => {
    const worker = decodeCanonicalEventMeta({ speaker: "codex", text: "legacy" }, "kin");
    expect(worker.legacyVisibility).toBe(true);
    expect(isTaskOnlyMeta(worker)).toBe(true);
    expect(isTaskOnlyMeta(decodeCanonicalEventMeta({ speaker: "kin", text: "host" }, "kin"))).toBe(
      false,
    );

    expect(resolveSpeaker({ source: "follow_up", text: "x" }, "future-agent")).toBe("future-agent");
    expect(resolveSpeaker({ role: "user", text: "hello" }, "future-agent")).toBe("user");
  });

  it.each([
    [
      "summary phase stays non-progress",
      { speaker: "kin", source: "orchestrator", phase: "summary", visibility: { user: true, task: true } },
      "The workers found and fixed the root cause.",
      false,
    ],
    [
      "plan phase is progress",
      { speaker: "kin", source: "orchestrator", phase: "plan", visibility: { user: true, task: true } },
      "plan text",
      true,
    ],
    [
      "progress phase is progress",
      { role: "assistant", phase: "progress", speaker: "kin", visibility: { user: true, task: true } },
      "progress note",
      true,
    ],
    [
      "reasoning role is progress",
      { role: "reasoning", speaker: "kin", visibility: { user: true, task: true } },
      "provider reasoning",
      true,
    ],
    [
      "task-only worker summary is progress",
      { role: "assistant", speaker: "worker", phase: "summary", visibility: { user: false, task: true } },
      "Worker summary",
      true,
    ],
    [
      "legacy orchestrator summary wording stays final",
      { speaker: "kin", source: "orchestrator", text: "完成：all good" },
      "完成：all good",
      false,
    ],
  ])("%s", (_label, payload, text, expected) => {
    const meta = decodeCanonicalEventMeta(payload, "kin");
    expect(isProgressMessageMeta(meta, text)).toBe(expected);
  });

  it("recognizes legacy orchestrator summary wording", () => {
    expect(isLegacyOrchestratorSummaryWording("完成：done")).toBe(true);
  });
});
