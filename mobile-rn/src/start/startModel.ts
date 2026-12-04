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
export type StartProject = { key: string; label: string; cwd: string };
export type StartDevice = { id: string; label: string; online: boolean; projects: StartProject[]; agents: StartAgent[] };
export type StartTarget = { deviceId: string; deviceLabel: string; online: boolean; projectKey: string; projectLabel: string; cwd: string };
export type RunSettings = { agentId: string; model: string; permissionMode: string };
export type StartReadState = "ready" | "loading" | "failed" | "offline";
export type StartDraftState = { deviceId: string; projectKey: string; prompt: string; agentId: string; model: string; permissionMode: string };
export type StartDraftMemory = { read(): StartDraftState | null; write(state: StartDraftState): void; clear(): void };

export function createStartDraftMemory(initial: StartDraftState | null = null): StartDraftMemory {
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

export const sharedStartDraft: StartDraftMemory = createStartDraftMemory();
export type StartHandoff = { devices: readonly StartDevice[]; status: ListStatus; refresh: () => void };

let handoff: StartHandoff = { devices: [], status: "ready", refresh: () => {} };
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
  return () => handoffListeners.delete(listener);
}

export const readStartHandoff = (): readonly StartDevice[] => handoff.devices;
export const readStartHandoffState = (): StartHandoff => handoff;

export function startReadState(status: ListStatus): StartReadState {
  return status === "failed" || status === "offline" || status === "loading" ? status : "ready";
}

function agentsOf(machine: Machine | undefined): StartAgent[] {
  if (!machine) return [];
  return machine.agents
    .filter((agent) => agent.installed && agent.available)
    .map((agent) => {
      const models = agent.models ?? [];
      const permissionModes = agent.permissionModes?.length ? [...agent.permissionModes] : ["default"];
      return {
        id: agent.id,
        label: agent.name || agent.id,
        models,
        defaultModel: agent.defaultModel ?? models[0] ?? "",
        permissionModes,
        defaultPermission: permissionModes.includes("default") ? "default" : permissionModes[0]!,
      };
    });
}

function cwdOf(project: ProjectGroup, tasks: readonly Task[]): string {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  for (const row of project.rows) {
    const cwd = byId.get(row.id)?.cwd;
    if (typeof cwd === "string" && cwd !== "") return cwd;
  }
  const match = tasks.find((t) => typeof t.cwd === "string" && bucketKeyFor(t.cwd) === project.key);
  return match?.cwd ?? project.key;
}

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
      projects: group.projects.map((p) => ({ key: p.key, label: p.label, cwd: cwdOf(p, tasks) })),
      agents: agentsOf(machine),
    };
  });
}

export function runSettingsForAgent(agent: StartAgent, current: RunSettings | null): RunSettings {
  return {
    agentId: agent.id,
    model: current !== null && agent.models.includes(current.model) ? current.model : agent.defaultModel,
    permissionMode:
      current !== null && agent.permissionModes.includes(current.permissionMode)
        ? current.permissionMode
        : agent.defaultPermission,
  };
}

export const defaultSettings = (device: StartDevice): RunSettings | null =>
  device.agents[0] ? runSettingsForAgent(device.agents[0], null) : null;

export function settingsFor(device: StartDevice | undefined, current: RunSettings | null): RunSettings | null {
  if (!device) return null;
  if (current === null) return defaultSettings(device);
  const agent = device.agents.find((item) => item.id === current.agentId);
  return agent ? runSettingsForAgent(agent, current) : defaultSettings(device);
}

export const orderDevicesForTarget = (devices: readonly StartDevice[]): StartDevice[] => [
  ...devices.filter((d) => d.online),
  ...devices.filter((d) => !d.online),
];

export function targetFor(devices: readonly StartDevice[], deviceId: string, projectKey: string): StartTarget | null {
  const device = devices.find((item) => item.id === deviceId);
  const project = device?.projects.find((item) => item.key === projectKey);
  if (!device || !project) return null;
  return { deviceId: device.id, deviceLabel: device.label, online: device.online, projectKey: project.key, projectLabel: project.label, cwd: project.cwd };
}

export function defaultTarget(devices: readonly StartDevice[]): StartTarget | null {
  const online = devices.filter((device) => device.online);
  if (online.length === 0) return null;
  const device = online.find((item) => item.projects.length > 0) ?? online[0]!;
  const project = device.projects[0];
  return {
    deviceId: device.id,
    deviceLabel: device.label,
    online: device.online,
    projectKey: project?.key ?? "",
    projectLabel: project?.label ?? "",
    cwd: project?.cwd ?? "",
  };
}

export function blockedReason(target: StartTarget | null, settings: RunSettings | null): string | null {
  if (target === null || target.projectKey === "") return "start.noProjects";
  if (!target.online) return "start.deviceOffline";
  if (settings === null) return "start.noAgents";
  return null;
}

export function canSend(prompt: string, target: StartTarget | null, settings: RunSettings | null, sending: boolean): boolean {
  return !sending && prompt.trim() !== "" && blockedReason(target, settings) === null;
}

export function permissionLabelKey(mode: string | undefined): string {
  return mode === "accept_edits" ? "permission.acceptEdits" : mode === "yolo" ? "permission.yolo" : "permission.default";
}

export function createTaskBody(prompt: string, target: StartTarget, settings: RunSettings) {
  return {
    agent: settings.agentId,
    cwd: target.cwd,
    executing_device_id: target.deviceId,
    ...(settings.model.trim() === "" ? {} : { model: settings.model }),
    permission_mode: settings.permissionMode,
    prompt,
  };
}
