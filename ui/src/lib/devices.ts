import type { AgentInfo, MachineInfo, MachineRepoBranches } from "../api/client";
import { agentDisplayName } from "./agentMention";
import { agentFamily, agentTransport, collapseAgentVariants } from "./agentFamilies";
import { modelPickerLabel } from "./agentModels";

export type Machine = {
  id: string;
  /** The machine's own name. The UI decides how to phrase "this machine". */
  label: string;
  isSelf: boolean;
  online: boolean;
  /** Directories the machine works in; empty means it declared none. */
  roots: string[];
  agents: MachineAgent[];
};

/** One agent runtime on one machine, as that machine reported it. */
export type MachineAgent = {
  id: string;
  name?: string;
  kind?: string;
  family?: string;
  transport?: string;
  installed: boolean;
  available: boolean;
  reason?: string;
  /** Models this machine offers, as ids. Empty means it decides. */
  models?: string[];
  defaultModel?: string;
  /** Modes this machine will run a dispatched turn in. */
  permissionModes?: string[];
  isDefault?: boolean;
};

export type SelfIdentity = { id: string; name: string };

export function machineList(
  machines: MachineInfo[],
  self: SelfIdentity,
  localAgents: AgentInfo[],
): Machine[] {
  const here: Machine = {
    id: (self.id ?? "").trim(),
    label: (self.name ?? "").trim(),
    isSelf: true,
    online: true,
    roots: [],
    agents: localAgents.map((a) => ({
      id: a.id,
      installed: a.installed,
      available: a.available,
      reason: a.reason,
      isDefault: a.default,
    })),
  };
  const elsewhere = machines
    .filter((d) => d.id !== here.id && !d.revoked_at)
    .map<Machine>((d) => ({
      id: d.id,
      label: (d.label || "").trim() || d.id,
      isSelf: false,
      online: d.reachability === "online",
      roots: d.workspace_roots ?? [],
      agents: (d.agents ?? []).map((a) => ({
        id: a.id,
        name: a.name,
        kind: a.kind,
        family: a.family,
        transport: a.transport,
        installed: a.installed,
        available: a.available,
        reason: a.reason,
        models: a.models,
        defaultModel: a.default_model,
        permissionModes: a.permission_modes,
        isDefault: a.is_default,
      })),
    }))
    .sort((a, b) => {
      if (a.online !== b.online) return a.online ? -1 : 1;
      return a.label.localeCompare(b.label);
    });
  return [here, ...elsewhere];
}

export function findMachine(machines: Machine[], id: string | undefined): Machine | undefined {
  if (!id) return undefined;
  return machines.find((m) => m.id === id);
}

export function machineLabelFor(
  machines: Machine[],
  deviceId: string | undefined,
): { text: string; isSelf: boolean; known: boolean } {
  const id = (deviceId ?? "").trim();
  if (!id) return { text: "", isSelf: true, known: true };
  const machine = machines.find((m) => m.id === id);
  if (!machine) return { text: id, isSelf: false, known: false };
  return { text: machine.label, isSelf: machine.isSelf, known: true };
}

export function remoteMachine(
  machines: Machine[],
  deviceId: string | undefined,
): { text: string; known: boolean } | null {
  if (!deviceId) return null;
  const label = machineLabelFor(machines, deviceId);
  if (label.isSelf) return null;
  return { text: label.text, known: label.known };
}

/** Directories to suggest for a machine: its own, never another machine's. */
export function cwdSuggestions(machine: Machine | undefined, localDirs: string[]): string[] {
  if (!machine || machine.isSelf) return localDirs;
  return machine.roots;
}

export function isRemoteDevice(device: string | undefined): boolean {
  const id = (device ?? "").trim();
  return id !== "" && id !== "self";
}

export function cwdPickerMode(desktop: boolean, device: string | undefined): "native" | "browse" {
  return desktop && !isRemoteDevice(device) ? "native" : "browse";
}

export function machineRef(device: string | undefined): string {
  return isRemoteDevice(device) ? encodeURIComponent(device!.trim()) : "self";
}

export function cwdOnMachine(cwd: string, machine: Machine | undefined): string {
  if (!machine || machine.isSelf || machine.roots.length === 0) return cwd;
  const path = cwd.trim();
  if (!path) return machine.roots[0];
  return machine.roots.some((root) => pathWithin(root, path)) ? cwd : machine.roots[0];
}

/** Separators unified and trailing slashes gone, for lexical comparison. */
function normalizePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+$/, "");
}

/** Lexical containment, which is as much as a console can check from afar. */
export function pathWithin(root: string, path: string): boolean {
  const base = normalizePath(root);
  if (!base) return false;
  const target = normalizePath(path);
  return target === base || target.startsWith(base + "/");
}

export function isDirtyRefusal(status: number, device: string | undefined): boolean {
  return status === 409 && !isRemoteDevice(device);
}

export function folderPickable(state: {
  path: string;
  loading: boolean;
  failed: boolean;
}): boolean {
  return state.path.trim() !== "" && !state.loading && !state.failed;
}

export function rootRowsVisible(state: {
  path: string;
  roots: string[];
  failed: boolean;
}): boolean {
  if (state.roots.length === 0) return false;
  if (state.failed) return true;
  if (state.path.trim() === "") return true;
  return state.roots.length > 1;
}

export function emptyFolderNotice(state: {
  path: string;
  roots: string[];
  entries: string[];
  failed: boolean;
}): boolean {
  if (state.failed || state.entries.length > 0) return false;
  return !(state.roots.length > 0 && state.path.trim() === "");
}

export function branchQuestion(cwd: string, device: string | undefined): string {
  return `${cwd.trim()}\u0000${(device ?? "").trim()}`;
}

/** Whether an answer about a checkout still answers the question on screen. */
export function branchAnswerApplies(
  answer: { cwd: string; device?: string } | null,
  question: { cwd: string; device?: string },
): boolean {
  return (
    answer !== null &&
    branchQuestion(answer.cwd, answer.device) === branchQuestion(question.cwd, question.device)
  );
}

export function repoAnswerFor(
  looked: { named: string; found: MachineRepoBranches } | null,
  named: string,
): MachineRepoBranches | null {
  return looked && looked.named === named ? looked.found : null;
}

export function cwdAfterMachineChange(current: string, before: string[], after: string[]): string {
  const trimmed = current.trim();
  if (trimmed && !before.includes(trimmed)) return current;
  return after[0] ?? "";
}

export function catalogFor(machine: Machine | undefined, localAgents: AgentInfo[]): AgentInfo[] {
  if (!machine || machine.isSelf) return collapseAgentVariants(localAgents);
  return collapseAgentVariants(
    machine.agents.map((a) => {
      const models = (a.models ?? []).map((id) => ({ id, label: modelPickerLabel({ id }) }));
      return {
        id: a.id,
        name: a.name?.trim() || agentDisplayName(a.id),
        kind: a.kind || "cli",
        capabilities: [],
        installed: a.installed,
        available: a.available,
        default: Boolean(a.isDefault),
        reason: a.reason,
        models,
        model_list_source: models.length > 0 ? ("recommended" as const) : ("none" as const),
        model_list_status: models.length > 0 ? ("available" as const) : ("default_only" as const),
        family: agentFamily(a.id, a.family),
        transport: agentTransport(a.id, a.transport),
        permission_modes: a.permissionModes,
      };
    }),
  );
}

/** The agent a fresh task on this machine would use when none is chosen. */
export function defaultAgentOn(machine: Machine | undefined): MachineAgent | undefined {
  if (!machine) return undefined;
  const usable = machine.agents.filter((a) => a.available);
  return usable.find((a) => a.isDefault) ?? usable[0];
}

/** Whether this machine can start a turn right now. */
export function canRunTasks(machine: Machine | undefined): boolean {
  return Boolean(machine && machine.online);
}
