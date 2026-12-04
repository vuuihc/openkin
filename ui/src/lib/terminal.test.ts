import { describe, expect, it } from "vitest";
import {
  clampTerminalHeight,
  contextCwd,
  DEFAULT_TERMINAL_HEIGHT,
  effectiveTerminalCwd,
  isTerminalToggle,
  localTerminalCwd,
  MAX_TERMINAL_VIEWPORT_RATIO,
  maxTerminalHeight,
  MIN_TERMINAL_HEIGHT,
  parseTerminalHeight,
  terminalSocketURL,
} from "./terminal";

describe("isTerminalToggle", () => {
  it.each([
    [{ code: "Backquote", ctrlKey: true, shiftKey: false, metaKey: false, repeat: false }, true],
    [{ code: "Backquote", ctrlKey: true, shiftKey: true, metaKey: false, repeat: false }, true],
    [{ code: "Backquote", ctrlKey: false, shiftKey: false, metaKey: true, repeat: false }, false],
    [{ code: "Backquote", ctrlKey: true, shiftKey: false, metaKey: false, repeat: true }, false],
    [{ code: "Backquote", ctrlKey: false, shiftKey: false, metaKey: false, repeat: false }, false],
    [{ code: "KeyA", ctrlKey: true, shiftKey: false, metaKey: false, repeat: false }, false],
  ])("isTerminalToggle(%o) -> %s", (ev, want) => {
    expect(isTerminalToggle(ev as KeyboardEvent)).toBe(want);
  });
});

describe("terminal height & cwd helpers", () => {
  const max1000 = Math.floor(1000 * MAX_TERMINAL_VIEWPORT_RATIO);

  it.each([
    [null, DEFAULT_TERMINAL_HEIGHT],
    ["", DEFAULT_TERMINAL_HEIGHT],
    ["not-a-number", DEFAULT_TERMINAL_HEIGHT],
    ["300px", DEFAULT_TERMINAL_HEIGHT],
    ["100", MIN_TERMINAL_HEIGHT],
    ["300", 300],
    ["9999", max1000],
  ])("parseTerminalHeight(%j, 1000) -> %d", (raw, want) => {
    expect(parseTerminalHeight(raw, 1000)).toBe(want);
  });

  it("keeps MIN_TERMINAL_HEIGHT in short viewports and resolves cwd helpers", () => {
    expect(maxTerminalHeight(200)).toBe(MIN_TERMINAL_HEIGHT);
    expect(clampTerminalHeight(20, 200)).toBe(MIN_TERMINAL_HEIGHT);

    expect(contextCwd("/task/cwd", "/draft/cwd")).toBe("/task/cwd");
    expect(contextCwd(undefined, "/draft/cwd")).toBe("/draft/cwd");
    expect(contextCwd(undefined, "")).toBe("");

    expect(effectiveTerminalCwd("/task", "/picked")).toBe("/task");
    expect(effectiveTerminalCwd("", "/picked")).toBe("/picked");

    expect(localTerminalCwd({ cwd: "/code/kin" }, false, "/draft")).toBe("/code/kin");
    expect(localTerminalCwd({ cwd: "/srv/app", executing_device_id: "node-1" }, true, "/draft")).toBe("/draft");
    expect(localTerminalCwd({ cwd: "/srv/app", executing_device_id: "node-1" }, true, "")).toBe("");
    expect(localTerminalCwd(undefined, false, "/draft")).toBe("/draft");
  });

  it.each([
    ["http:", "localhost:3000", "mySessionId", "myToken123", "ws://localhost:3000/api/terminal/sessions/mySessionId/ws?token=myToken123"],
    ["https:", "example.com", "sess/123", "tok+en=456", "wss://example.com/api/terminal/sessions/sess%2F123/ws?token=tok%2Ben%3D456"],
  ])("terminalSocketURL(%s, %s)", (proto, host, id, tok, want) => {
    expect(terminalSocketURL(proto, host, id, tok)).toBe(want);
  });
});
