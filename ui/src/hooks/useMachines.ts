import { useCallback, useEffect, useSyncExternalStore } from "react";
import {
  listAgents,
  listMachines,
  serverVersion,
  type AgentInfo,
  type MachineInfo,
} from "../api/client";
import { machineList, type Machine, type SelfIdentity } from "../lib/devices";

type Snapshot = {
  machines: Machine[];
  agents: AgentInfo[];
  failed: boolean;
  loaded: boolean;
  at: number;
};

const EMPTY: Snapshot = {
  machines: [],
  agents: [],
  failed: false,
  loaded: false,
  at: 0,
};

const STALE_MS = 30_000;

const RETRY_MS = 5_000;

let snapshot: Snapshot = EMPTY;
let inflight: Promise<void> | null = null;
/** A load that started before the cache was cleared must not publish into it. */
let generation = 0;
const listeners = new Set<() => void>();

function emit(next: Snapshot): void {
  snapshot = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): Snapshot {
  return snapshot;
}

async function load(mine: number): Promise<void> {
  const [version, machines] = await Promise.all([
    serverVersion().catch(() => null),
    listMachines().catch(() => null),
  ]);
  if (mine !== generation) return;

  const self: SelfIdentity = {
    id: version?.desktop_id ?? "",
    name: version?.desktop_name ?? "",
  };
  const list: MachineInfo[] = machines ?? [];
  emit({
    machines: machineList(list, self, snapshot.agents),
    agents: snapshot.agents,
    failed: machines === null || version === null,
    loaded: true,
    at: Date.now(),
  });

  const agents = await listAgents().catch(() => null);
  if (agents === null || mine !== generation) return;
  emit({ ...snapshot, machines: machineList(list, self, agents), agents });
}

function refreshOnce(): Promise<void> {
  if (inflight) return inflight;
  const run = load(generation).finally(() => {
    if (inflight === run) inflight = null;
  });
  inflight = run;
  return run;
}

function refresh(): void {
  void refreshOnce();
}

export async function refreshMachines(): Promise<Machine[]> {
  await refreshOnce();
  return snapshot.loaded ? snapshot.machines : [];
}

/** Forget the cached machine list. Tests only; the page keeps it warm. */
export function resetMachinesCache(): void {
  generation += 1;
  snapshot = EMPTY;
  inflight = null;
}

export type MachinesState = {
  machines: Machine[];
  /** The local agent registry, from the same read as the machine list. */
  agents: AgentInfo[];
  loading: boolean;
  /** The machine list could not be read; only this machine is known. */
  failed: boolean;
  refresh: () => void;
};

export type MachinesOptions = {
  enabled?: boolean;
};

export function useMachines(options: MachinesOptions = {}): MachinesState {
  const enabled = options.enabled ?? true;
  const current = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  useEffect(() => {
    if (!enabled) return;
    if (!current.loaded || Date.now() - current.at > STALE_MS) {
      refresh();
      return;
    }
    if (!current.failed) return;
    const timer = setTimeout(refresh, RETRY_MS);
    return () => clearTimeout(timer);
  }, [current.loaded, current.at, current.failed, enabled]);

  return {
    machines: current.loaded ? current.machines : [],
    agents: current.agents,
    loading: !current.loaded,
    failed: current.failed,
    refresh: useCallback(() => {
      refresh();
    }, []),
  };
}
