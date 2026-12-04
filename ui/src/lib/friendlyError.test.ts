import { describe, expect, it } from "vitest";
import { friendlyErrorLabel, isCancelNoise } from "./friendlyError";

const tr = (key: string) =>
  (({ "chat.canceled": "已取消", "chat.timedOut": "已超时" }) as Record<string, string>)[key] ?? key;

describe("friendlyError", () => {
  it.each([
    ["canceled", "已取消", true],
    ["context canceled", "已取消", true],
    ["stream error: stream ID 3; CANCEL; received from peer", "已取消", true],
    ["timed out", "已超时", false],
    ["context deadline exceeded", "已超时", false],
    ["provider HTTP 500", "provider HTTP 500", false],
    ["bash exited 1", "bash exited 1", false],
  ])("friendlyErrorLabel(%j) -> %j (cancel=%s)", (msg, label, cancel) => {
    expect(friendlyErrorLabel(msg, tr)).toBe(label);
    expect(isCancelNoise(msg)).toBe(cancel);
  });

  it("ignores empty input for isCancelNoise", () => {
    expect(isCancelNoise("")).toBe(false);
  });
});
