
import { iosCapacitorPlugin } from "./hubConfig";
import { readStorage, removeStorage, writeStorage } from "./safeStorage";

export type PushEnvironment = "sandbox" | "production";

export type NativePushPermission = "granted" | "denied" | "prompt";

export type NativeRegistration = {
  /** Stable per-install id; the node dedupes registrations by it. */
  installId: string;
  /** APNs device token, lowercase or uppercase hex. */
  token: string;
  environment: PushEnvironment;
  /** Human-readable phone name, when the shell can supply one. */
  name?: string;
};

/** The Capacitor plugin implemented by the iOS app target. */
export type NativePushPlugin = {
  permission(): Promise<{ status: NativePushPermission }>;
  requestPermission(): Promise<{ status: NativePushPermission }>;
  register(): Promise<NativeRegistration>;
  unregister(): Promise<void>;
  openSettings(): Promise<void>;
  /** A notification tap that arrived before the console mounted. */
  takePendingURL?(): Promise<{ url?: string } | null | undefined>;
  /** Remove the delivered banner for an item the person already handled. */
  clearDelivered?(target: { kind: string; id: string }): Promise<void>;
  /** What is still sitting in Notification Center, as `kin` targets. */
  deliveredTargets?(): Promise<{ targets?: unknown } | null | undefined>;
};

/** The node calls this module makes. Injectable so tests need no HTTP. */
export type NativePushApi = {
  registerPushDevice(input: {
    install_id: string;
    platform: "ios";
    token: string;
    environment: PushEnvironment;
    name?: string;
  }): Promise<{ id: string }>;
  deletePushDevice(id: string): Promise<void>;
};

/** The one node call signing out needs; the rest of NativePushApi is not used. */
export type NativePushRemovalApi = {
  deletePushDevice(id: string): Promise<void>;
};

/** The iOS plugin, or null in a browser, on macOS, or in an old shell build. */
export function nativePushPlugin(scope: unknown = globalThis): NativePushPlugin | null {
  return iosCapacitorPlugin<NativePushPlugin>(
    "KinNativePush",
    ["permission", "requestPermission", "register", "unregister", "openSettings"],
    scope,
  );
}

/** Thrown when iOS will not grant the notification permission. */
export class NativePushPermissionError extends Error {
  constructor(readonly permission: NativePushPermission) {
    super(`notification permission is ${permission}`);
    this.name = "NativePushPermissionError";
  }
}

function statusOf(value: unknown): NativePushPermission {
  if (value === "granted" || value === "denied" || value === "prompt") return value;
  return "prompt";
}

/** Ask the system for the permission. Must be called from a user gesture. */
export async function requestNativePushPermission(
  plugin: NativePushPlugin,
): Promise<NativePushPermission> {
  const result = await plugin.permission();
  if (statusOf(result?.status) !== "prompt") return statusOf(result?.status);
  const asked = await plugin.requestPermission();
  return statusOf(asked?.status);
}

async function registerWithNode(
  api: NativePushApi,
  registration: NativeRegistration,
): Promise<{ id: string; registration: NativeRegistration }> {
  const saved = await api.registerPushDevice({
    install_id: registration.installId,
    platform: "ios",
    token: registration.token,
    environment: registration.environment,
    name: registration.name,
  });
  return { id: saved.id, registration };
}

export async function enableNativePush(
  plugin: NativePushPlugin,
  api: NativePushApi,
): Promise<{ id: string; registration: NativeRegistration }> {
  const permission = await requestNativePushPermission(plugin);
  if (permission !== "granted") throw new NativePushPermissionError(permission);
  const registration = await plugin.register();
  if (!registration?.installId || !registration?.token) {
    throw new Error("the native shell returned an incomplete registration");
  }
  return registerWithNode(api, registration);
}

export async function syncNativePush(
  plugin: NativePushPlugin,
  api: NativePushApi,
): Promise<{ id: string; registration: NativeRegistration } | null> {
  const permission = statusOf((await plugin.permission())?.status);
  if (permission !== "granted") return null;
  const registration = await plugin.register();
  if (!registration?.installId || !registration?.token) return null;
  return registerWithNode(api, registration);
}

function isFinalRemovalError(e: unknown): boolean {
  const status = (e as { status?: unknown } | null)?.status;
  return status === 404 || status === 401 || status === 403;
}

export function clearDeliveredNotification(kind: "approval" | "question", id: string): void {
  if (!id) return;
  const plugin = nativePushPlugin();
  void plugin?.clearDelivered?.({ kind, id }).catch(() => undefined);
}

export async function deliveredNotificationTargets(): Promise<
  Array<{ kind: string; id: string }>
> {
  const plugin = nativePushPlugin();
  if (!plugin?.deliveredTargets) return [];
  let raw: unknown;
  try {
    const answer = await plugin.deliveredTargets();
    raw = answer && typeof answer === "object" ? answer.targets : undefined;
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const out: Array<{ kind: string; id: string }> = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const target = item as { kind?: unknown; id?: unknown };
    const id = typeof target.id === "string" ? target.id.slice(0, 120) : "";
    if (!id) continue;
    const kind = typeof target.kind === "string" ? target.kind.slice(0, 40) : "";
    out.push({ kind, id });
  }
  return out;
}

const DEVICE_KEY = "kin.nativePush.deviceID";
const PENDING_DELETE_KEY = "kin.nativePush.pendingDelete";

export const rememberNativeDevice = (id: string): void => writeStorage("local", DEVICE_KEY, id);
export const rememberedNativeDevice = (): string | null => readStorage("local", DEVICE_KEY);
export const forgetNativeDevice = (): void => removeStorage("local", DEVICE_KEY);

export const rememberPendingNativeDelete = (id: string): void =>
  writeStorage("local", PENDING_DELETE_KEY, id);
export const pendingNativeDelete = (): string | null => readStorage("local", PENDING_DELETE_KEY);
export const forgetPendingNativeDelete = (): void => removeStorage("local", PENDING_DELETE_KEY);

export async function flushPendingNativeDelete(api: NativePushApi): Promise<boolean> {
  const id = pendingNativeDelete();
  if (!id) return false;
  try {
    await api.deletePushDevice(id);
  } catch (e) {
    if (isFinalRemovalError(e)) {
      forgetPendingNativeDelete();
      return false;
    }
    return true;
  }
  forgetPendingNativeDelete();
  return false;
}

export async function disableNativePushOnSignOut(api: NativePushRemovalApi): Promise<void> {
  const plugin = nativePushPlugin();
  if (!plugin) return;
  const ids = [rememberedNativeDevice(), pendingNativeDelete()].filter(
    (id, index, all): id is string => !!id && all.indexOf(id) === index,
  );
  let unconfirmed: string | null = null;
  for (const id of ids) {
    try {
      await api.deletePushDevice(id);
    } catch (e) {
      if (!isFinalRemovalError(e) && !unconfirmed) unconfirmed = id;
    }
  }
  forgetNativeDevice();
  if (unconfirmed) rememberPendingNativeDelete(unconfirmed);
  else forgetPendingNativeDelete();
  try {
    await plugin.unregister();
  } catch {
  }
}
