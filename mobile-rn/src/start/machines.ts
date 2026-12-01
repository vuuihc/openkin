/**
 * KIN-START-002 — the machines a phone can send to. `/api/machines` names the
 * machines, their reachability and their agents; `/api/version` names the
 * daemon serving this phone. Both reads are bounded by `apiFetch` and both
 * are supporting: a failed read keeps the list and offers no device as online
 * (AGENTS.md rule 13).
 */

import type { MachineInfo } from "../../../ui/src/api/client";
import { apiFetch, type ApiFetchOptions } from "../api/transport";
import type { Machine } from "../../../ui/src/lib/devices";

/** The console's machine list (`internal/api`), read with the same token. */
export const machinesPath = "/api/machines";

/** Who serves this phone: used only for its desktop id. */
export const versionPath = "/api/version";

type VersionAnswer = { desktop_id?: string };

export type MachinesRead = {
  machines: Machine[];
  /** The daemon's own device id, or "" when the answer did not name one. */
  selfId: string;
};

/**
 * The phone's view of the machines: same shape as the web console's
 * `machineList`, without the local-agent merge the browser does from a second
 * endpoint. An unreadable answer is null, never a thrown error.
 */
export async function readMachines(
  origin: string,
  options: Omit<ApiFetchOptions, "method" | "body"> = {},
): Promise<MachinesRead | null> {
  const [listed, version] = await Promise.all([
    apiFetch<MachineInfo[]>(origin, machinesPath, options),
    apiFetch<VersionAnswer>(origin, versionPath, options),
  ]);
  if (!listed.ok || !Array.isArray(listed.data)) return null;
  const selfId =
    version.ok && typeof version.data?.desktop_id === "string"
      ? version.data.desktop_id.trim()
      : "";
  const machines: Machine[] = listed.data
    .filter((device) => device && typeof device.id === "string" && !device.revoked_at)
    .map((device) => ({
      id: device.id,
      label: (device.label ?? "").trim() || device.id,
      isSelf: selfId !== "" && device.id === selfId,
      online: device.reachability === "online",
      roots: device.workspace_roots ?? [],
      agents: (device.agents ?? []).map((agent) => ({
        id: agent.id,
        name: agent.name,
        kind: agent.kind,
        family: agent.family,
        transport: agent.transport,
        installed: agent.installed,
        available: agent.available,
        reason: agent.reason,
        models: agent.models,
        defaultModel: agent.default_model,
        permissionModes: agent.permission_modes,
        isDefault: agent.is_default,
      })),
    }));
  return { machines, selfId };
}
