/**
 * KIN-START-002 — the phone's new-conversation draft, headless.
 *
 * The list already groups device → project → conversation (`listModel`), and
 * the node already names each machine's agents (`/api/machines`). This module
 * only answers the draft's own questions: which target the draft opens on
 * (D4), which agent / model / permission that device offers, whether send is
 * allowed and why not, and what the app session remembers between visits (D3).
 *
 * It is pure: no React, no fetch, no storage. The screen injects the devices,
 * the draft memory and the transport.
 */

import type { Task } from "../../../ui/src/api/contract";
import type { Machine } from "../../../ui/src/lib/devices";
import { bucketKeyFor } from "../../../ui/src/lib/phoneSessionBuckets";
import type { DeviceGroup } from "../list/listModel";

/** One agent the target device says it can run. */
export type StartAgent = {
  id: string;
  /** The machine's own word for it; a name, not catalogue copy. */
  label: string;
  models: string[];
  defaultModel: string;
  permissionModes: string[];
  defaultPermission: string;
};

/** One project the list already files conversations under. */
export type StartProject = {
  key: string;
  label: string;
  /** The project's directory as a task spelled it, or the key itself. */
  cwd: string;
};

/** One device the draft can send to, with what that device offers. */
export type StartDevice = {
  id: string;
  label: string;
  online: boolean;
  projects: StartProject[];
  agents: StartAgent[];
};

/** The draft's target: one device and one project on it. */
export type StartTarget = {
  deviceId: string;
  deviceLabel: string;
  online: boolean;
  projectKey: string;
  projectLabel: string;
  cwd: string;
};

/** The three run settings the footer's one entry edits. */
export type RunSettings = {
  agentId: string;
  model: string;
  permissionMode: string;
};

/** What the app session remembers between visits (D3: never written to disk). */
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

/** What the list hands the draft route: devices it has already read. */
let handoff: readonly StartDevice[] = [];

export function rememberStartHandoff(devices: readonly StartDevice[]): void {
  handoff = devices;
}

export function readStartHandoff(): readonly StartDevice[] {
  return handoff;
}

/** The agents one machine reported, narrowed to what the draft asks. */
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
 * The path as a task spelled it: the list keys a heading by its normalised
 * cwd, but a case-sensitive filesystem would refuse the lower-cased key.
 */
function cwdOf(key: string, tasks: readonly Task[]): string {
  for (const task of tasks) {
    if (typeof task.cwd === "string" && bucketKeyFor(task.cwd) === key) {
      return task.cwd;
    }
  }
  return key;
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
        cwd: cwdOf(project.key, tasks),
      })),
      agents: agentsOf(machine),
    };
  });
}

function firstAgent(device: StartDevice): StartAgent | null {
  return device.agents[0] ?? null;
}

/** The run settings a device starts on: its default agent, model and mode. */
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

/**
 * The permission label key. The web's `permissionMode.ts` also reads
 * `localStorage`; importing it would drag a browser global into the phone's
 * bundle, so the phone keeps the label table only (ADR 0036 §2).
 */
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
    // The reader's words exactly: the daemon parses multi-line prompts and
    // names the conversation from them.
    prompt,
  };
}
