/**
 * KIN-MOBILE-001 §8 / R7 — the phone registers itself with the node.
 *
 * The node already owns the contract: `POST /api/push/devices` answers
 * `201 {"id":…}` and `DELETE /api/push/devices/{id}` answers `204`
 * (`internal/api/push_devices.go:163`, `:232`). This module is the missing
 * phone half and changes neither the endpoint nor the payload.
 *
 * One Keychain entry (`kin.push`) is the whole durable state: the install id,
 * the node origin and row it belongs to, whether the ask was dismissed, and
 * the last delivered tap claimed. The APNs token is a capability and is never
 * written here.
 *
 * Every dependency is injected, so the rules run with no native module:
 * reading the permission never prompts; a granted phone re-registers on every
 * launch and foreground (an upsert keyed by install id); a failure is a
 * retryable state, never a throw (Expo Go has no APNs entitlement); a previous
 * node's row is deleted before the new one is written, and 404/401/403 are
 * never retried; every platform call is bounded and a superseded flow's answer
 * is dropped (AGENTS.md §11, §13).
 */

import {
  apiFetch,
  pushDevicePath,
  pushDevicesPath,
  type TransportReason,
} from "../api/transport";
import type { SecureBackend, Session } from "../auth/tokenStore";

// Metro and jest-expo define this; declaring it keeps `tsc --noEmit` honest
// without pulling React Native's global types into this module.
declare const __DEV__: boolean;

/** The one Keychain entry. Changing it forgets every installed phone's row. */
export const PUSH_KEY = "kin.push";

/** A platform call that never answers must not hold the UI (AGENTS.md §13). */
export const PLATFORM_TIMEOUT_MS = 10_000;

export type PushEnvironment = "sandbox" | "production";

export type PushPermission = "granted" | "denied" | "undetermined";

export type PushStatus =
  | "idle"
  | "undetermined"
  | "denied"
  | "registering"
  | "registered"
  | "failed";

/** The durable device state. The APNs token is deliberately absent. */
export type PushRecord = {
  /** `push-` plus 32 hex chars; stable for the life of the install. */
  installId: string;
  /** The node whose `rowId` this is; null when no row is tracked. */
  origin: string | null;
  /** The node's push-device id, as returned by a 201. */
  rowId: string | null;
  /** The one-time ask was dismissed; it stays away on later launches. */
  askDismissed: boolean;
  /** The last `"<kind>:<id>"` tap this phone navigated for. */
  seenTarget: string | null;
};

/**
 * What the controller exposes. The device token is not part of it: the sheet
 * and the list route only need to know whether this phone is reachable.
 */
export type PushPublicState = {
  status: PushStatus;
  permission: PushPermission;
  origin: string | null;
  rowId: string | null;
};

export type PushRegistrationInput = {
  install_id: string;
  platform: "ios";
  token: string;
  environment: PushEnvironment;
};

/**
 * The transport's shape, reused so one reason vocabulary reaches every caller.
 * The API never throws: a dead node or a refusal is a value.
 */
export type PushApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: number | null; reason: TransportReason };

export type PushApi = {
  register(
    input: PushRegistrationInput & { session: Session },
  ): Promise<PushApiResult<{ id: string }>>;
  remove(input: {
    id: string;
    origin: string;
    session: Session;
  }): Promise<PushApiResult<void>>;
};

/** The permission-and-token slice of expo-notifications this module reads. */
export type PushNotificationPort = {
  getPermissionsAsync(): Promise<{ granted?: boolean; status?: string }>;
  requestPermissionsAsync(): Promise<{ granted?: boolean; status?: string }>;
  getDevicePushTokenAsync(): Promise<{ type?: string; data?: unknown }>;
};

export type AppStateStatus =
  | "active"
  | "background"
  | "inactive"
  | "unknown"
  | "extension";

export type AppStateSubscription = { remove(): void };

/**
 * The slice of React Native's `AppState` this controller reads. Mirrors
 * `lifecycle/resume.ts`'s shape rather than importing it: the two controllers
 * have different jobs and neither owns the other.
 */
export type AppStateLike = {
  addEventListener(
    type: "change",
    listener: (status: AppStateStatus) => void,
  ): AppStateSubscription;
};

export type PushRegistrationOptions = {
  /** Tests inject an in-memory Keychain stand-in. */
  store: SecureBackend;
  notifications: PushNotificationPort;
  api: PushApi;
  /** Optional: without it, foreground re-registration is not wired. */
  appState?: AppStateLike;
  /** Every public state transition, for the sheet and the list route. */
  onChange?: (state: PushPublicState) => void;
  /** Test seam; production draws 32 random hex chars. */
  newInstallId?: () => string;
  timeoutMs?: number;
};

export type PushRegistration = {
  status(): PushStatus;
  state(): PushPublicState;
  /**
   * Read the permission without asking. Never prompts. The session is what a
   * later foreground needs to register after the person grants the permission
   * in system settings.
   */
  probe(input?: { session: Session }): Promise<PushPublicState>;
  /** Silent re-registration; a missing permission is reported, not asked. */
  register(input: { session: Session }): Promise<PushStatus>;
  /**
   * The person's tap on 开启通知: ask the system, then register. Only this
   * entry point may open the system dialog.
   */
  requestAndRegister(input: { session: Session }): Promise<PushStatus>;
  /** Delete a previous node's row, before this phone registers here. */
  forgetOldOrigin(input: { session: Session }): Promise<void>;
  /** Final: removes the AppState listener and drops late answers. */
  dispose(): void;
};

/** `push-` plus 32 hex chars matches the node's install-id pattern. */
export function randomInstallId(): string {
  let hex = "";
  for (let i = 0; i < 32; i += 1) {
    hex += Math.floor(Math.random() * 16).toString(16);
  }
  return `push-${hex}`;
}

export function isPushRecord(value: unknown): value is PushRecord {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.installId === "string" &&
    /^push-[0-9a-f]{32}$/.test(record.installId) &&
    (record.origin === null || typeof record.origin === "string") &&
    (record.rowId === null || typeof record.rowId === "string") &&
    typeof record.askDismissed === "boolean" &&
    (record.seenTarget === null || typeof record.seenTarget === "string")
  );
}

/** Read the stored device state; malformed or unreadable is "none". */
export async function readPushRecord(
  store: SecureBackend,
): Promise<PushRecord | null> {
  let raw: string | null;
  try {
    raw = await store.getItemAsync(PUSH_KEY);
  } catch {
    return null;
  }
  if (raw === null) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return isPushRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function writePushRecordNow(
  store: SecureBackend,
  record: PushRecord,
): Promise<void> {
  await store.setItemAsync(PUSH_KEY, JSON.stringify(record));
}

// `kin.push` is one durable record, so every write — registration, dismissal,
// and tap claim — joins this single queue. The queue is deliberately global:
// the production Keychain is shared even when two callers resolved it through
// different backends in tests.
let pushWriteChain: Promise<void> = Promise.resolve();

function enqueuePushWrite<T>(operation: () => Promise<T>): Promise<T> {
  const run = pushWriteChain.then(operation);
  pushWriteChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

export async function writePushRecord(
  store: SecureBackend,
  record: PushRecord,
): Promise<void> {
  await enqueuePushWrite(() => writePushRecordNow(store, record));
}

/**
 * Serialized read-modify-write for `kin.push`. Returning null leaves the
 * record untouched; otherwise the write is part of the same critical section
 * as the read. The updater must be synchronous and must not write itself.
 */
export async function updatePushRecord(
  store: SecureBackend,
  updater: (current: PushRecord | null) => PushRecord | null,
): Promise<PushRecord | null> {
  return enqueuePushWrite(async () => {
    const current = await readPushRecord(store);
    const next = updater(current);
    if (next === null) return current;
    await writePushRecordNow(store, next);
    return next;
  });
}

/** Read the record, creating and persisting one on first use. */
export async function ensurePushRecord(
  store: SecureBackend,
  newInstallId: () => string = randomInstallId,
): Promise<PushRecord> {
  const created = (): PushRecord => ({
    installId: newInstallId(),
    origin: null,
    rowId: null,
    askDismissed: false,
    seenTarget: null,
  });
  const record = await updatePushRecord(store, (current) =>
    current === null ? created() : null,
  );
  if (record === null) throw new Error("kin.push could not be read or created");
  return record;
}

/** Persist a dismissal so the one-time ask stays away on later launches. */
export async function dismissPushAsk(
  store: SecureBackend,
  existing?: PushRecord | null,
): Promise<PushRecord> {
  const record = await updatePushRecord(store, (current) => {
    const base = current ?? existing ?? {
      installId: randomInstallId(),
      origin: null,
      rowId: null,
      askDismissed: false,
      seenTarget: null,
    };
    return { ...base, askDismissed: true };
  });
  if (record === null) throw new Error("kin.push could not be read or created");
  return record;
}

/**
 * The ask is due only while the permission is missing and the person has not
 * dismissed it. A granted phone is never asked; a denied one is offered the
 * system settings instead of a dialog iOS will not show again.
 */
export function isAskVisible(input: {
  permission: PushPermission;
  askDismissed: boolean;
}): boolean {
  return !input.askDismissed && input.permission !== "granted";
}

/** Run `work` under a hard bound (AGENTS.md §13). */
export async function bounded<T>(
  work: () => Promise<T>,
  timeoutMs: number,
  fallback: T,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const expiry = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), timeoutMs);
  });
  try {
    return await Promise.race([
      Promise.resolve()
        .then(work)
        .catch(() => fallback),
      expiry,
    ]);
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

function permissionOf(
  value: { granted?: boolean; status?: string } | null | undefined,
): PushPermission {
  if (value?.granted === true) return "granted";
  if (value?.status === "denied") return "denied";
  return "undetermined";
}

/**
 * The APNs token, narrowed to what the node accepts (hex, 32–256). A token
 * this build cannot obtain (Expo Go has no entitlement) reads as null, which
 * the controller reports as a retryable failure rather than a crash.
 */
export function deviceTokenOf(
  value: { type?: string; data?: unknown } | null | undefined,
): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value.data !== "string") return null;
  const token = value.data.trim();
  return /^[0-9a-fA-F]{32,256}$/.test(token) ? token : null;
}

/** `__DEV__` builds talk to the APNs sandbox; release builds to production. */
export function pushEnvironment(): PushEnvironment {
  return typeof __DEV__ !== "undefined" && __DEV__ ? "sandbox" : "production";
}

export function createPushRegistration(
  options: PushRegistrationOptions,
): PushRegistration {
  const timeoutMs = options.timeoutMs ?? PLATFORM_TIMEOUT_MS;
  const makeInstallId = options.newInstallId ?? randomInstallId;

  let disposed = false;
  let flowId = 0;
  let enabling = false;
  let lastSession: Session | null = null;
  let subscription: AppStateSubscription | null = null;
  let current: PushPublicState = {
    status: "idle",
    permission: "undetermined",
    origin: null,
    rowId: null,
  };

  /** True when this answer still describes the newest call. */
  function stale(mine: number): boolean {
    return disposed || mine !== flowId;
  }

  function report(next: Partial<PushPublicState>): PushStatus {
    current = { ...current, ...next };
    options.onChange?.(current);
    return current.status;
  }

  async function savePatch(
    base: PushRecord,
    patch: Partial<PushRecord>,
  ): Promise<boolean> {
    try {
      await updatePushRecord(options.store, (current) => ({
        ...(current ?? base),
        ...patch,
      }));
      return true;
    } catch {
      return false;
    }
  }

  async function readPermission(): Promise<PushPermission> {
    const raw = await bounded(
      () => options.notifications.getPermissionsAsync(),
      timeoutMs,
      null,
    );
    return permissionOf(raw);
  }

  async function askPermission(): Promise<PushPermission> {
    const raw = await bounded(
      () => options.notifications.requestPermissionsAsync(),
      timeoutMs,
      null,
    );
    return permissionOf(raw);
  }

  async function readToken(): Promise<string | null> {
    const raw = await bounded(
      () => options.notifications.getDevicePushTokenAsync(),
      timeoutMs,
      null,
    );
    return deviceTokenOf(raw);
  }

  /**
   * Drop the row a previous node issued. A 404 is the outcome being asked for;
   * 401/403 can never succeed on a retry; an unreachable node may recover, but
   * blocking the current pairing on it would leave this phone silent forever.
   * In every case the old row stops being tracked, so it is never retried.
   */
  async function forgetRow(
    record: PushRecord,
    session: Session,
  ): Promise<PushRecord> {
    if (
      record.origin === null ||
      record.rowId === null ||
      record.origin === session.origin
    ) {
      return record;
    }
    await options.api.remove({
      id: record.rowId,
      origin: record.origin,
      session,
    });
    return { ...record, origin: null, rowId: null };
  }

  async function probe(input?: {
    session: Session;
  }): Promise<PushPublicState> {
    const myFlow = ++flowId;
    if (input !== undefined) lastSession = input.session;
    const permission = await readPermission();
    if (stale(myFlow)) return current;
    report({
      permission,
      status:
        permission === "granted"
          ? current.rowId === null
            ? "idle"
            : "registered"
          : permission,
    });
    return current;
  }

  async function register({ session }: { session: Session }): Promise<PushStatus> {
    if (disposed) return current.status;
    const myFlow = ++flowId;
    lastSession = session;

    let record: PushRecord;
    try {
      record = await ensurePushRecord(options.store, makeInstallId);
    } catch {
      return report({ status: "failed" });
    }
    if (stale(myFlow)) return current.status;
    current = { ...current, origin: record.origin, rowId: record.rowId };

    const permission = await readPermission();
    if (stale(myFlow)) return current.status;
    if (permission !== "granted") {
      return report({
        permission,
        status: permission === "denied" ? "denied" : "undetermined",
      });
    }
    report({ permission });

    const cleaned = await forgetRow(record, session);
    if (stale(myFlow)) return current.status;
    if (
      cleaned !== record &&
      !(await savePatch(cleaned, { origin: null, rowId: null }))
    ) {
      return report({ status: "failed" });
    }
    if (stale(myFlow)) return current.status;

    report({ status: "registering" });
    const token = await readToken();
    if (stale(myFlow)) return current.status;
    if (token === null) return report({ status: "failed" });

    const result = await options.api.register({
      install_id: cleaned.installId,
      platform: "ios",
      token,
      environment: pushEnvironment(),
      session,
    });
    if (stale(myFlow)) return current.status;

    const id = result.ok ? result.data?.id : null;
    if (typeof id !== "string" || id === "") {
      return report({ status: "failed" });
    }
    const saved: PushRecord = { ...cleaned, origin: session.origin, rowId: id };
    if (!(await savePatch(cleaned, { origin: session.origin, rowId: id }))) {
      return report({ status: "failed" });
    }
    if (stale(myFlow)) return current.status;
    return report({
      status: "registered",
      origin: saved.origin,
      rowId: saved.rowId,
    });
  }

  async function requestAndRegister({
    session,
  }: {
    session: Session;
  }): Promise<PushStatus> {
    if (disposed) return current.status;
    // The system dialog is one-shot per tap; a second tap while it is open
    // joins the first instead of racing it.
    if (enabling) return current.status;
    enabling = true;
    try {
      const myFlow = ++flowId;
      lastSession = session;

      const permission = await readPermission();
      if (stale(myFlow)) return current.status;
      if (permission === "granted") return register({ session });
      if (permission === "denied") {
        return report({ permission, status: "denied" });
      }

      const asked = await askPermission();
      if (stale(myFlow)) return current.status;
      if (asked !== "granted") {
        return report({
          permission: asked,
          status: asked === "denied" ? "denied" : "undetermined",
        });
      }
      return register({ session });
    } finally {
      enabling = false;
    }
  }

  async function forgetOldOrigin({
    session,
  }: {
    session: Session;
  }): Promise<void> {
    if (disposed) return;
    const myFlow = ++flowId;
    let record: PushRecord;
    try {
      record = await ensurePushRecord(options.store, makeInstallId);
    } catch {
      return;
    }
    if (stale(myFlow)) return;
    const cleaned = await forgetRow(record, session);
    if (stale(myFlow)) return;
    if (cleaned !== record) {
      await savePatch(cleaned, { origin: null, rowId: null });
    }
    current = { ...current, origin: cleaned.origin, rowId: cleaned.rowId };
    options.onChange?.(current);
  }

  if (options.appState) {
    subscription = options.appState.addEventListener("change", (status) => {
      if (disposed || status !== "active") return;
      if (lastSession === null) return;
      const session = lastSession;
      // Every foreground re-registers (an upsert) or retries the last failure.
      // A denied phone re-checks too: the person may have granted the
      // permission in system settings between two foregrounds, and `register`
      // reads the permission without asking again.
      // `register` starts a new flow, so two `active` events in flight leave
      // exactly one effective attempt: the older answer is dropped
      // (AGENTS.md §11).
      if (
        current.status !== "registered" &&
        current.status !== "failed" &&
        current.status !== "denied"
      ) {
        return;
      }
      void register({ session });
    });
  }

  return {
    status: () => current.status,
    state: () => ({ ...current }),
    probe,
    register,
    requestAndRegister,
    forgetOldOrigin,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      flowId += 1;
      subscription?.remove();
      subscription = null;
    },
  };
}

/**
 * The production node API. A removal goes to the origin that issued the row
 * and never carries a different node's bearer there.
 */
export const nodePushApi: PushApi = {
  async register(input) {
    const { session, ...body } = input;
    const result = await apiFetch<{ id?: unknown }>(
      session.origin,
      pushDevicesPath,
      {
        session,
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      },
    );
    if (!result.ok) return result;
    const id = result.data?.id;
    return typeof id === "string" && id !== ""
      ? { ok: true, data: { id } }
      : { ok: false, status: result.status, reason: "rejected" };
  },

  async remove({ id, origin, session }) {
    const credential = session.origin === origin ? session : null;
    const result = await apiFetch<void>(origin, pushDevicePath(id), {
      session: credential,
      method: "DELETE",
    });
    // A 404 is the outcome the caller asked for.
    if (result.ok || result.status === 404) return { ok: true, data: undefined };
    return { ok: false, status: result.status, reason: result.reason };
  },
};
