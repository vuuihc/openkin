/**
 * KIN-START-002 — the phone's new-conversation draft, headless: the target
 * (D4), the device's agent / model / permission, whether send is allowed and
 * why not, and the app-session draft (D3). Pure: no React, fetch or storage.
 */

import type { Task } from "../../../ui/src/api/contract";
import type { Machine } from "../../../ui/src/lib/devices";
import { bucketKeyFor } from "../../../ui/src/lib/phoneSessionBuckets";
import type { DeviceGroup, ListStatus, ProjectGroup } from "../list/listModel";

export type StartAgent = {
  id: string;
  label: string;
  models: string[];
  defaultModel: string;
  permissionModes: string[];
  defaultPermission: string;
};

export type StartProject = {
  key: string;
  label: string;
  cwd: string;
};

export type StartDevice = {
  id: string;
  label: string;
  online: boolean;
  projects: StartProject[];
  agents: StartAgent[];
};

export type StartTarget = {
  deviceId: string;
  deviceLabel: string;
  online: boolean;
  projectKey: string;
  projectLabel: string;
  cwd: string;
};

export type RunSettings = {
  agentId: string;
  model: string;
  permissionMode: string;
};

/**
 * KIN-START-003: what the device read behind a sheet is doing. `offline` is
 * not a failure: the cached devices or values stay readable and are marked
 * stale. The route follows the list's live handoff; tests inject a state.
 */
export type StartReadState = "ready" | "loading" | "failed" | "offline";

export type StartDraftState = {
  deviceId: string;
  projectKey: string;
  prompt: string;
  agentId: string;
  model: string;
  permissionMode: string;
};

export type StartDraftMemory = {
  read(): StartDraftState | null;
  write(state: StartDraftState): void;
  clear(): void;
};

export function createStartDraftMemory(
  initial: StartDraftState | null = null,
): StartDraftMemory {
  let state = initial;
  return {
    read: () => (state === null ? null : { ...state }),
    write: (next) => {
      state = { ...next };
    },
    clear: () => {
      state = null;
    },
  };
}

/** The one draft the phone keeps for this app session. */
export const sharedStartDraft: StartDraftMemory = createStartDraftMemory();

/**
 * What the list hands the draft route: the devices it has already read, how
 * that read went, and the list's own refresh. The draft's loading, failed and
 * offline states are therefore the list's real ones, and 重试 re-reads the
 * list instead of pretending a fresh read happened.
 */
export type StartHandoff = {
  devices: readonly StartDevice[];
  status: ListStatus;
  refresh: () => void;
};

/** KIN-START-003 §4: a live handoff store; no write yet reads ready, no devices. */
let handoff: StartHandoff = {
  devices: [],
  status: "ready",
  refresh: () => {},
};
const handoffListeners = new Set<() => void>();

export function rememberStartHandoff(
  devices: readonly StartDevice[],
  status: ListStatus = "ready",
  refresh: () => void = () => {},
): void {
  handoff = { devices, status, refresh };
  for (const listener of [...handoffListeners]) listener();
}

export function subscribeStartHandoff(listener: () => void): () => void {
  handoffListeners.add(listener);
  return () => {
    handoffListeners.delete(listener);
  };
}

export function readStartHandoff(): readonly StartDevice[] {
  return handoff.devices;
}

export function readStartHandoffState(): StartHandoff {
  return handoff;
}

/** The list's read as the draft's read state: only an answered page is ready. */
export function startReadState(status: ListStatus): StartReadState {
  switch (status) {
    case "failed":
      return "failed";
    case "offline":
      return "offline";
    case "loading":
      return "loading";
    default:
      return "ready";
  }
}

function agentsOf(machine: Machine | undefined): StartAgent[] {
  if (!machine) return [];
  return machine.agents
    .filter((agent) => agent.installed && agent.available)
    .map((agent) => {
      const models = agent.models ?? [];
      const permissionModes =
        agent.permissionModes && agent.permissionModes.length > 0
          ? [...agent.permissionModes]
          : ["default"];
      return {
        id: agent.id,
        label: agent.name || agent.id,
        models,
        defaultModel: agent.defaultModel ?? models[0] ?? "",
        permissionModes,
        defaultPermission: permissionModes.includes("default")
          ? "default"
          : permissionModes[0]!,
      };
    });
}

/**
 * The path as a task spelled it, not the lower-cased heading key a
 * case-sensitive filesystem would refuse. A multi-root record's rows answer
 * first; the page's tasks and finally the key are the fallbacks.
 */
function cwdOf(project: ProjectGroup, tasks: readonly Task[]): string {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  for (const row of project.rows) {
    const cwd = byId.get(row.id)?.cwd;
    if (typeof cwd === "string" && cwd !== "") return cwd;
  }
  for (const task of tasks) {
    if (typeof task.cwd === "string" && bucketKeyFor(task.cwd) === project.key) {
      return task.cwd;
    }
  }
  return project.key;
}

/**
 * The list's groups as the draft sees them. The grouping is not recomputed;
 * machines add only online state and the agents each one offers.
 */
export function buildStartDevices(
  groups: readonly DeviceGroup[],
  tasks: readonly Task[] = [],
  machines: readonly Machine[] = [],
): StartDevice[] {
  return groups.map((group) => {
    const machine =
      machines.find((item) => item.id === group.id) ??
      (group.isSelf ? machines.find((item) => item.isSelf) : undefined);
    return {
      id: group.id,
      label: group.label,
      online: machine ? machine.online : group.online,
      projects: group.projects.map((project) => ({
        key: project.key,
        label: project.label,
        cwd: cwdOf(project, tasks),
      })),
      agents: agentsOf(machine),
    };
  });
}

function firstAgent(device: StartDevice): StartAgent | null {
  return device.agents[0] ?? null;
}

export function defaultSettings(device: StartDevice): RunSettings | null {
  const agent = firstAgent(device);
  if (agent === null) return null;
  return {
    agentId: agent.id,
    model: agent.defaultModel,
    permissionMode: agent.defaultPermission,
  };
}

/** Keep the reader's choices where the device still offers them. */
export function settingsFor(
  device: StartDevice | undefined,
  current: RunSettings | null,
): RunSettings | null {
  if (!device) return null;
  if (current === null) return defaultSettings(device);
  const agent = device.agents.find((item) => item.id === current.agentId);
  if (!agent) return defaultSettings(device);
  return {
    agentId: agent.id,
    model: agent.models.includes(current.model)
      ? current.model
      : agent.defaultModel,
    permissionMode: agent.permissionModes.includes(current.permissionMode)
      ? current.permissionMode
      : agent.defaultPermission,
  };
}

/**
 * KIN-START-003: the target sheet lists online devices first. The list is
 * already activity-ordered, so the partition is stable: two online devices
 * keep their relative order, and an offline device never moves above one.
 */
export function orderDevicesForTarget(
  devices: readonly StartDevice[],
): StartDevice[] {
  return [
    ...devices.filter((device) => device.online),
    ...devices.filter((device) => !device.online),
  ];
}

/**
 * KIN-START-003 step 5: picking another agent re-reads that agent's models and
 * permissions. A value the new agent does not offer falls back to its default;
 * the previous agent's model is never silently carried over.
 */
export function runSettingsForAgent(
  agent: StartAgent,
  current: RunSettings | null,
): RunSettings {
  return {
    agentId: agent.id,
    model:
      current !== null && agent.models.includes(current.model)
        ? current.model
        : agent.defaultModel,
    permissionMode:
      current !== null && agent.permissionModes.includes(current.permissionMode)
        ? current.permissionMode
        : agent.defaultPermission,
  };
}

/** The three rows of a run-settings sheet, in display order. */
export type RunSettingsRowKey = "agent" | "model" | "permission";

/** KIN-START-003 / §5 — one row's pick, shared by both sheets; null if absent. */
export function pickRunSettings(
  device: StartDevice | undefined,
  current: RunSettings | null,
  row: RunSettingsRowKey,
  id: string,
): RunSettings | null {
  if (row === "agent") {
    const next = device?.agents.find((item) => item.id === id);
    return next ? runSettingsForAgent(next, current) : null;
  }
  if (current === null) return null;
  return row === "model"
    ? { ...current, model: id }
    : { ...current, permissionMode: id };
}

/** One target from a device and a project key, or null when it is gone. */
export function targetFor(
  devices: readonly StartDevice[],
  deviceId: string,
  projectKey: string,
): StartTarget | null {
  const device = devices.find((item) => item.id === deviceId);
  if (!device) return null;
  const project = device.projects.find((item) => item.key === projectKey);
  if (!project) return null;
  return {
    deviceId: device.id,
    deviceLabel: device.label,
    online: device.online,
    projectKey: project.key,
    projectLabel: project.label,
    cwd: project.cwd,
  };
}

/**
 * D4: the most recent active online device and its most recent project. The
 * list is already activity-ordered; no online device means no target.
 */
export function defaultTarget(
  devices: readonly StartDevice[],
): StartTarget | null {
  const online = devices.filter((device) => device.online);
  if (online.length === 0) return null;
  const device = online.find((item) => item.projects.length > 0) ?? online[0]!;
  const project = device.projects[0] ?? null;
  if (project === null) {
    return {
      deviceId: device.id,
      deviceLabel: device.label,
      online: device.online,
      projectKey: "",
      projectLabel: "",
      cwd: "",
    };
  }
  return {
    deviceId: device.id,
    deviceLabel: device.label,
    online: device.online,
    projectKey: project.key,
    projectLabel: project.label,
    cwd: project.cwd,
  };
}

/** The catalogue key for the one reason send is blocked, or null. */
export function blockedReason(
  target: StartTarget | null,
  settings: RunSettings | null,
): string | null {
  if (target === null || target.projectKey === "") return "start.noProjects";
  if (!target.online) return "start.deviceOffline";
  if (settings === null) return "start.noAgents";
  return null;
}

/** Send is allowed only for a non-empty prompt on a complete, online target. */
export function canSend(
  prompt: string,
  target: StartTarget | null,
  settings: RunSettings | null,
  sending: boolean,
): boolean {
  if (sending) return false;
  if (prompt.trim() === "") return false;
  return blockedReason(target, settings) === null;
}

export function permissionLabelKey(mode: string | undefined): string {
  switch (mode) {
    case "accept_edits":
      return "permission.acceptEdits";
    case "yolo":
      return "permission.yolo";
    default:
      return "permission.default";
  }
}

/** The draft's POST body, from the same fields the web console sends. */
export function createTaskBody(
  prompt: string,
  target: StartTarget,
  settings: RunSettings,
): {
  agent: string;
  cwd: string;
  executing_device_id: string;
  model?: string;
  permission_mode: string;
  prompt: string;
} {
  return {
    agent: settings.agentId,
    cwd: target.cwd,
    executing_device_id: target.deviceId,
    ...(settings.model.trim() === "" ? {} : { model: settings.model }),
    permission_mode: settings.permissionMode,
    prompt,
  };
}
