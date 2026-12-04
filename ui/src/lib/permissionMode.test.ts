// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import {
  getDraftPermissionMode,
  normalizePermissionMode,
  PERMISSION_MODE_LABEL_KEY,
  PERMISSION_MODES,
  permissionModesForAgent,
  setDraftPermissionMode,
} from "./permissionMode";

describe("permissionMode", () => {
  beforeEach(() => localStorage.clear());

  it("defines three modes with unique permission.* label keys and persists draft mode", () => {
    expect(PERMISSION_MODES).toEqual(["default", "accept_edits", "yolo"]);
    const keys = PERMISSION_MODES.map((m) => PERMISSION_MODE_LABEL_KEY[m]);
    expect(new Set(keys).size).toBe(3);
    for (const key of keys) expect(key.startsWith("permission.")).toBe(true);

    expect(getDraftPermissionMode()).toBe("default");
    setDraftPermissionMode("accept_edits");
    expect(getDraftPermissionMode()).toBe("accept_edits");
  });

  it.each([
    ["acceptEdits", "accept_edits"],
    ["accept-edits", "accept_edits"],
    ["bypassPermissions", "yolo"],
    ["bypass", "yolo"],
    [undefined, "default"],
    ["nonsense", "default"],
  ])("normalizePermissionMode(%s) -> %s", (raw, want) => {
    expect(normalizePermissionMode(raw)).toBe(want);
  });

  it.each([
    [undefined, true, PERMISSION_MODES],
    [{}, true, PERMISSION_MODES],
    [undefined, false, ["default", "accept_edits"]],
    [{}, false, ["default", "accept_edits"]],
    [{ permission_modes: ["default", "yolo"] }, true, ["default", "yolo"]],
    [{ permissionModes: ["default", "accept_edits"] }, true, ["default", "accept_edits"]],
    [{ permissionModes: ["default", "accept_edits", "yolo"] }, false, PERMISSION_MODES],
    [{ permission_modes: ["default"] }, false, ["default"]],
    [{ permission_modes: ["plan"] }, true, ["default"]],
    [{ permission_modes: [] }, false, ["default"]],
  ])("permissionModesForAgent(%o, self=%s) -> %j", (agent, isSelf, want) => {
    expect(permissionModesForAgent(agent, isSelf)).toEqual(want);
  });
});
