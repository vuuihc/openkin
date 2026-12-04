import { describe, expect, it } from "@jest/globals";
import {
  createRunSettingsMemory,
  followUpBody,
  promptRunConfig,
  runSettingsOf,
  sameRunSettings,
  taskRunSettings,
} from "./runSettings";
import type { RunSettings } from "../start/startModel";
import { normalizePermissionMode as sharedNormalize } from "../../../ui/src/lib/permissionMode";
import { normalizePermissionMode } from "./permissionMode";

/** KIN-CONTINUE-001 §5 — the pick, the body it becomes, and its memory. */

const TASK = {
  agent: "claude",
  model: "opus",
  permission_mode: "default",
  executing_device_id: "dev-a",
} as const;

const PICK: RunSettings = {
  agentId: "claude",
  model: "sonnet",
  permissionMode: "default",
};

describe("KIN-CONTINUE-001 §5 the next prompt's run settings", () => {
  it("KIN-CONTINUE-001 §5: the task row's values are the baseline, with a default permission", () => {
    expect(taskRunSettings(TASK)).toEqual({
      agent: "claude",
      model: "opus",
      permissionMode: "default",
      deviceId: "dev-a",
    });
    expect(
      taskRunSettings({ agent: "kin", model: null, permission_mode: undefined }),
    ).toEqual({
      agent: "kin",
      model: "",
      permissionMode: "default",
      deviceId: "",
    });
    expect(taskRunSettings(null)).toBeNull();
    expect(runSettingsOf(taskRunSettings(TASK))).toEqual({
      agentId: "claude",
      model: "opus",
      permissionMode: "default",
    });
    expect(runSettingsOf(null)).toBeNull();
  });

  it("KIN-CONTINUE-001 §5: only the fields the pick changes are sent, verbatim", () => {
    expect(promptRunConfig(taskRunSettings(TASK), PICK)).toEqual({
      model: "sonnet",
    });
    expect(
      promptRunConfig(taskRunSettings(TASK), {
        agentId: "codex",
        model: "gpt-6.1-sol",
        permissionMode: "yolo",
      }),
    ).toEqual({
      agent: "codex",
      model: "gpt-6.1-sol",
      permissionMode: "yolo",
    });
  });

  it("KIN-CONTINUE-001 §5: a pick that matches the task attaches nothing, and no pick attaches nothing", () => {
    expect(
      promptRunConfig(taskRunSettings(TASK), {
        agentId: "claude",
        model: "opus",
        permissionMode: "default",
      }),
    ).toEqual({});
    expect(promptRunConfig(taskRunSettings(TASK), null)).toEqual({});
    expect(followUpBody("hello", {})).toEqual({ prompt: "hello" });
  });

  it("KIN-CONTINUE-001 §5: with no task row read yet every picked value travels", () => {
    expect(promptRunConfig(null, PICK)).toEqual({
      agent: "claude",
      model: "sonnet",
      permissionMode: "default",
    });
  });

  it("KIN-CONTINUE-001 §5: the RN adapter normalizes every alias exactly like the shared function", () => {
    // ADR 0036 §2 keeps the browser-bound module out of the RN closure; the
    // adapter carries the pure rule, so this test pins the two to one answer.
    const aliases: (string | null | undefined)[] = [
      undefined,
      null,
      "",
      "default",
      "accept_edits",
      "acceptEdits",
      "accept-edits",
      "yolo",
      "bypass",
      "bypassPermissions",
      "something-else",
    ];
    for (const raw of aliases) {
      expect(normalizePermissionMode(raw)).toBe(sharedNormalize(raw));
    }
  });

  it("KIN-CONTINUE-001 §5: the body spells the permission field the endpoint reads", () => {
    expect(
      followUpBody("hello", { permissionMode: "accept_edits" }),
    ).toEqual({
      prompt: "hello",
      permission_mode: "accept_edits",
    });
    expect(followUpBody("hello", { agent: "codex", model: "gpt-6.1-sol" }))
      .toEqual({
        prompt: "hello",
        agent: "codex",
        model: "gpt-6.1-sol",
      });
  });

  it("KIN-CONTINUE-001 §5 离开再回来: the pick is remembered per conversation and cleared once used", () => {
    const memory = createRunSettingsMemory();
    expect(memory.read("task-a")).toBeNull();
    memory.write("task-a", PICK);
    memory.write("task-b", { ...PICK, model: "gpt-6.1-sol" });
    expect(memory.read("task-a")).toEqual(PICK);
    expect(memory.read("task-b")?.model).toBe("gpt-6.1-sol");
    // A caller editing what it read must not edit the stored pick.
    const copy = memory.read("task-a")!;
    copy.model = "haiku";
    expect(memory.read("task-a")?.model).toBe("sonnet");
    memory.clear("task-a");
    expect(memory.read("task-a")).toBeNull();
  });

  it("KIN-CONTINUE-001 §5: two settings are the same only when all three agree", () => {
    expect(sameRunSettings(PICK, { ...PICK })).toBe(true);
    expect(sameRunSettings(PICK, null)).toBe(false);
    expect(sameRunSettings(null, null)).toBe(true);
    expect(sameRunSettings(PICK, { ...PICK, model: "opus" })).toBe(false);
    expect(
      sameRunSettings(PICK, { ...PICK, permissionMode: "yolo" }),
    ).toBe(false);
  });
});
