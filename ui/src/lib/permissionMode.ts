import { readStorage, writeStorage } from "./safeStorage";

/** Session-level permission mode shared by all agents in a task. */
export type PermissionMode = "default" | "accept_edits" | "yolo";

export const PERMISSION_MODES: PermissionMode[] = ["default", "accept_edits", "yolo"];

export const PERMISSION_MODE_LABEL_KEY: Record<PermissionMode, string> = {
  default: "permission.default",
  accept_edits: "permission.acceptEdits",
  yolo: "permission.yolo",
};

const STORAGE_KEY = "kin_permission_mode";

export function normalizePermissionMode(raw?: string | null): PermissionMode {
  switch (raw) {
    case "accept_edits":
    case "acceptEdits":
    case "accept-edits":
      return "accept_edits";
    case "yolo":
    case "bypass":
    case "bypassPermissions":
      return "yolo";
    default:
      return "default";
  }
}

/** Last mode chosen in the composer (new-session default). */
export function getDraftPermissionMode(): PermissionMode {
  return normalizePermissionMode(readStorage("local", STORAGE_KEY));
}

export function setDraftPermissionMode(mode: PermissionMode): void {
  writeStorage("local", STORAGE_KEY, mode);
}

export function permissionModesForAgent(
  agent: { permission_modes?: string[]; permissionModes?: string[] } | undefined,
  isSelf: boolean,
): PermissionMode[] {
  const advertised = agent?.permission_modes ?? agent?.permissionModes;
  if (!advertised) return isSelf ? PERMISSION_MODES : PERMISSION_MODES.filter((m) => m !== "yolo");
  const offered = PERMISSION_MODES.filter((mode) => advertised.includes(mode));
  return offered.length > 0 ? offered : ["default"];
}
