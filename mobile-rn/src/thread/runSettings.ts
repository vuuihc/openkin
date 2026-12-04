/**
 * KIN-CONTINUE-001 §5 — the next prompt's run settings; only a changed field
 * travels, so an unchanged send carries just `prompt`.
 */

import type { FollowUpRequest, Task } from "../../../ui/src/api/contract";
import { normalizePermissionMode } from "../../../ui/src/lib/permissionMode";
import type { RunSettings, StartDevice } from "../start/startModel";

export type { RunSettings } from "../start/startModel";

/** The task's own run settings, read from the task row the node returns. */
export type TaskRunSettings = {
  agent: string;
  model: string;
  permissionMode: string;
  /** The machine that runs this task; "" when the daemon itself does. */
  deviceId: string;
};

/** The task row's current values, or null before any row has been read. */
export function taskRunSettings(
  task: Pick<
    Task,
    "agent" | "model" | "permission_mode" | "executing_device_id"
  > | null,
): TaskRunSettings | null {
  if (task === null) return null;
  return {
    agent: task.agent,
    model: task.model ?? "",
    // Legacy rows may still spell an alias (`acceptEdits`); the endpoint and
    // the sheet both mean the canonical mode, so the baseline is normalized.
    permissionMode: normalizePermissionMode(task.permission_mode),
    deviceId: task.executing_device_id ?? "",
  };
}

/**
 * What the task actually runs: a row written before `model` runs the agent's
 * default, which is what the sheet displays; the empty cell must not be the
 * baseline or a no-op save would re-send it as a change.
 */
export function effectiveTaskRunSettings(
  task: TaskRunSettings | null,
  device: StartDevice | undefined,
): TaskRunSettings | null {
  if (task === null) return null;
  const agent = device?.agents.find((item) => item.id === task.agent);
  return {
    ...task,
    model: task.model || agent?.defaultModel || "",
  };
}

/** The task's values in the sheet's own shape, or null before a read. */
export function runSettingsOf(
  task: TaskRunSettings | null,
): RunSettings | null {
  if (task === null) return null;
  return {
    agentId: task.agent,
    model: task.model,
    permissionMode: task.permissionMode,
  };
}

export function sameRunSettings(
  left: RunSettings | null,
  right: RunSettings | null,
): boolean {
  if (left === null || right === null) return left === right;
  return (
    left.agentId === right.agentId &&
    left.model === right.model &&
    left.permissionMode === right.permissionMode
  );
}

/**
 * The words a conversation's run sheet keeps while its route is gone
 * (KIN-CONTINUE-001 §5 离开再回来). Keyed by task id, like the draft and the
 * queue: a conversation never shows another conversation's pick.
 */
export type RunSettingsMemory = {
  read(taskId: string): RunSettings | null;
  write(taskId: string, settings: RunSettings): void;
  clear(taskId: string): void;
};

export function createRunSettingsMemory(): RunSettingsMemory {
  const picked = new Map<string, RunSettings>();
  return {
    read: (taskId) => {
      const value = picked.get(taskId);
      return value === undefined ? null : { ...value };
    },
    write: (taskId, settings) => {
      picked.set(taskId, { ...settings });
    },
    clear: (taskId) => {
      picked.delete(taskId);
    },
  };
}

/** The app's one memory: the conversation route remounts onto it. */
export const sharedRunSettingsMemory: RunSettingsMemory =
  createRunSettingsMemory();

/** The follow-up fields this pick changes; an unchanged value is omitted. */
export type RunConfigFields = {
  agent?: string;
  model?: string;
  permissionMode?: string;
};

/** Only a value that differs from the current one is sent; null sends all. */
export function promptRunConfig(
  current: TaskRunSettings | null,
  picked: RunSettings | null,
): RunConfigFields {
  if (picked === null) return {};
  const config: RunConfigFields = {};
  if (picked.agentId !== "" && picked.agentId !== current?.agent) {
    config.agent = picked.agentId;
  }
  if (picked.model !== "" && picked.model !== current?.model) {
    config.model = picked.model;
  }
  if (
    picked.permissionMode !== "" &&
    picked.permissionMode !== current?.permissionMode
  ) {
    config.permissionMode = picked.permissionMode;
  }
  return config;
}

/** The prompt POST body: the words plus only the changed run settings. */
export function followUpBody(
  prompt: string,
  config: RunConfigFields,
): FollowUpRequest {
  const body: FollowUpRequest = { prompt };
  if (config.agent !== undefined) body.agent = config.agent;
  if (config.model !== undefined) body.model = config.model;
  if (config.permissionMode !== undefined) {
    body.permission_mode = config.permissionMode;
  }
  return body;
}
