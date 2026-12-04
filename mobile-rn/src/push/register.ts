import { apiFetch, bounded, pushDevicePath, pushDevicesPath, type TransportReason } from "../api/transport";
import type { SecureBackend, Session } from "../auth/tokenStore";
import type { AppStateSource, AppStateStatus, AppStateSubscription } from "../native/reconnect";

declare const __DEV__: boolean;

export { bounded, type AppStateStatus, type AppStateSubscription };
export type AppStateLike = AppStateSource;

export const PUSH_KEY = "kin.push";
export const PLATFORM_TIMEOUT_MS = 10_000;

export type PushEnvironment = "sandbox" | "production";
export type PushPermission = "granted" | "denied" | "undetermined";
export type PushStatus = "idle" | "undetermined" | "denied" | "registering" | "registered" | "failed";

export type PushRecord = {
  installId: string;
  origin: string | null;
  rowId: string | null;
  askDismissed: boolean;
  seenTarget: string | null;
};

export type PushPublicState = { status: PushStatus; permission: PushPermission; origin: string | null; rowId: string | null };
export type PushRegistrationInput = { install_id: string; platform: "ios"; token: string; environment: PushEnvironment };
export type PushApiResult<T> = { ok: true; data: T } | { ok: false; status: number | null; reason: TransportReason };

export type PushApi = {
  register(input: PushRegistrationInput & { session: Session }): Promise<PushApiResult<{ id: string }>>;
  remove(input: { id: string; origin: string; session: Session }): Promise<PushApiResult<void>>;
};

export type PushNotificationPort = {
  getPermissionsAsync(): Promise<{ granted?: boolean; status?: string }>;
  requestPermissionsAsync(): Promise<{ granted?: boolean; status?: string }>;
  getDevicePushTokenAsync(): Promise<{ type?: string; data?: unknown }>;
};

export type PushRegistrationOptions = {
  store: SecureBackend;
  notifications: PushNotificationPort;
  api: PushApi;
  appState?: AppStateLike;
  onChange?: (state: PushPublicState) => void;
  newInstallId?: () => string;
  timeoutMs?: number;
};

export type PushRegistration = {
  status(): PushStatus;
  state(): PushPublicState;
  probe(input?: { session: Session }): Promise<PushPublicState>;
  register(input: { session: Session }): Promise<PushStatus>;
  requestAndRegister(input: { session: Session }): Promise<PushStatus>;
  forgetOldOrigin(input: { session: Session }): Promise<void>;
  dispose(): void;
};

export function randomInstallId(): string {
  let hex = "";
  for (let i = 0; i < 32; i += 1) hex += Math.floor(Math.random() * 16).toString(16);
  return `push-${hex}`;
}

export const emptyPushRecord = (makeId: () => string = randomInstallId): PushRecord => ({
  installId: makeId(),
  origin: null,
  rowId: null,
  askDismissed: false,
  seenTarget: null,
});

export function isPushRecord(value: unknown): value is PushRecord {
  if (typeof value !== "object" || value === null) return false;
  const r = value as Record<string, unknown>;
  return (
    typeof r.installId === "string" &&
    /^push-[0-9a-f]{32}$/.test(r.installId) &&
    (r.origin === null || typeof r.origin === "string") &&
    (r.rowId === null || typeof r.rowId === "string") &&
    typeof r.askDismissed === "boolean" &&
    (r.seenTarget === null || typeof r.seenTarget === "string")
  );
}

export async function readPushRecord(store: SecureBackend): Promise<PushRecord | null> {
  try {
    const raw = await store.getItemAsync(PUSH_KEY);
    if (raw === null) return null;
    const parsed: unknown = JSON.parse(raw);
    return isPushRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

let pushWriteChain: Promise<void> = Promise.resolve();
function enqueuePushWrite<T>(operation: () => Promise<T>): Promise<T> {
  const run = pushWriteChain.then(operation);
  pushWriteChain = run.then(() => undefined, () => undefined);
  return run;
}

export async function writePushRecord(store: SecureBackend, record: PushRecord): Promise<void> {
  await enqueuePushWrite(() => store.setItemAsync(PUSH_KEY, JSON.stringify(record)));
}

export async function updatePushRecord(
  store: SecureBackend,
  updater: (current: PushRecord | null) => PushRecord | null,
): Promise<PushRecord | null> {
  return enqueuePushWrite(async () => {
    const current = await readPushRecord(store);
    const next = updater(current);
    if (next === null) return current;
    await store.setItemAsync(PUSH_KEY, JSON.stringify(next));
    return next;
  });
}

export async function ensurePushRecord(store: SecureBackend, makeId: () => string = randomInstallId): Promise<PushRecord> {
  const record = await updatePushRecord(store, (cur) => (cur === null ? emptyPushRecord(makeId) : null));
  if (record === null) throw new Error("kin.push could not be read or created");
  return record;
}

export async function dismissPushAsk(store: SecureBackend, existing?: PushRecord | null): Promise<PushRecord> {
  const record = await updatePushRecord(store, (cur) => ({ ...(cur ?? existing ?? emptyPushRecord()), askDismissed: true }));
  if (record === null) throw new Error("kin.push could not be read or created");
  return record;
}

export function isAskVisible(input: { permission: PushPermission; askDismissed: boolean }): boolean {
  return !input.askDismissed && input.permission !== "granted";
}

const permissionOf = (v: { granted?: boolean; status?: string } | null | undefined): PushPermission =>
  v?.granted === true ? "granted" : v?.status === "denied" ? "denied" : "undetermined";

export function deviceTokenOf(value: { type?: string; data?: unknown } | null | undefined): string | null {
  if (!value || typeof value.data !== "string") return null;
  const token = value.data.trim();
  return /^[0-9a-fA-F]{32,256}$/.test(token) ? token : null;
}

export function pushEnvironment(): PushEnvironment {
  return typeof __DEV__ !== "undefined" && __DEV__ ? "sandbox" : "production";
}

export function createPushRegistration(options: PushRegistrationOptions): PushRegistration {
  const timeoutMs = options.timeoutMs ?? PLATFORM_TIMEOUT_MS;
  const makeInstallId = options.newInstallId ?? randomInstallId;
  let disposed = false;
  let flowId = 0;
  let enabling = false;
  let lastSession: Session | null = null;
  let subscription: AppStateSubscription | null = null;
  let current: PushPublicState = { status: "idle", permission: "undetermined", origin: null, rowId: null };

  const stale = (mine: number): boolean => disposed || mine !== flowId;
  const report = (next: Partial<PushPublicState>): PushStatus => {
    current = { ...current, ...next };
    options.onChange?.(current);
    return current.status;
  };

  async function savePatch(base: PushRecord, patch: Partial<PushRecord>): Promise<boolean> {
    try {
      await updatePushRecord(options.store, (cur) => ({ ...(cur ?? base), ...patch }));
      return true;
    } catch {
      return false;
    }
  }

  const readPermission = async () => permissionOf(await bounded(() => options.notifications.getPermissionsAsync(), timeoutMs, null));
  const askPermission = async () => permissionOf(await bounded(() => options.notifications.requestPermissionsAsync(), timeoutMs, null));
  const readToken = async () => deviceTokenOf(await bounded(() => options.notifications.getDevicePushTokenAsync(), timeoutMs, null));

  async function clearForeignOrigin(record: PushRecord, session: Session, myFlow: number): Promise<PushRecord | null> {
    if (record.origin === null || record.rowId === null || record.origin === session.origin) return record;
    await options.api.remove({ id: record.rowId, origin: record.origin, session });
    if (stale(myFlow)) return null;
    const cleaned = { ...record, origin: null, rowId: null };
    return (await savePatch(cleaned, { origin: null, rowId: null })) ? cleaned : null;
  }

  async function probe(input?: { session: Session }): Promise<PushPublicState> {
    const myFlow = ++flowId;
    if (input !== undefined) lastSession = input.session;
    const permission = await readPermission();
    if (stale(myFlow)) return current;
    report({
      permission,
      status: permission === "granted" ? (current.rowId === null ? "idle" : "registered") : permission,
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
      return report({ permission, status: permission === "denied" ? "denied" : "undetermined" });
    }
    report({ permission });

    const cleaned = await clearForeignOrigin(record, session, myFlow);
    if (stale(myFlow)) return current.status;
    if (cleaned === null) return report({ status: "failed" });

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
    if (typeof id !== "string" || id === "" || !(await savePatch(cleaned, { origin: session.origin, rowId: id }))) {
      return report({ status: "failed" });
    }
    if (stale(myFlow)) return current.status;
    return report({ status: "registered", origin: session.origin, rowId: id });
  }

  async function requestAndRegister({ session }: { session: Session }): Promise<PushStatus> {
    if (disposed || enabling) return current.status;
    enabling = true;
    try {
      const myFlow = ++flowId;
      lastSession = session;
      const permission = await readPermission();
      if (stale(myFlow)) return current.status;
      if (permission === "granted") return register({ session });
      if (permission === "denied") return report({ permission, status: "denied" });
      const asked = await askPermission();
      if (stale(myFlow)) return current.status;
      if (asked !== "granted") {
        return report({ permission: asked, status: asked === "denied" ? "denied" : "undetermined" });
      }
      return register({ session });
    } finally {
      enabling = false;
    }
  }

  async function forgetOldOrigin({ session }: { session: Session }): Promise<void> {
    if (disposed) return;
    const myFlow = ++flowId;
    let record: PushRecord;
    try {
      record = await ensurePushRecord(options.store, makeInstallId);
    } catch {
      return;
    }
    if (stale(myFlow)) return;
    const cleaned = await clearForeignOrigin(record, session, myFlow);
    if (stale(myFlow) || cleaned === null) return;
    current = { ...current, origin: cleaned.origin, rowId: cleaned.rowId };
    options.onChange?.(current);
  }

  if (options.appState) {
    subscription = options.appState.addEventListener("change", (status) => {
      if (disposed || status !== "active" || lastSession === null) return;
      if (current.status === "registered" || current.status === "failed" || current.status === "denied") {
        void register({ session: lastSession });
      }
    });
  }

  return {
    status: () => current.status,
    state: () => ({ ...current }),
    probe,
    register,
    requestAndRegister,
    forgetOldOrigin,
    dispose() {
      if (disposed) return;
      disposed = true;
      flowId += 1;
      subscription?.remove();
      subscription = null;
    },
  };
}

export const nodePushApi: PushApi = {
  async register({ session, ...body }) {
    const result = await apiFetch<{ id?: unknown }>(session.origin, pushDevicesPath, {
      session,
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!result.ok) return result;
    const id = result.data?.id;
    return typeof id === "string" && id !== ""
      ? { ok: true, data: { id } }
      : { ok: false, status: result.status, reason: "rejected" };
  },
  async remove({ id, origin, session }) {
    const result = await apiFetch<void>(origin, pushDevicePath(id), {
      session: session.origin === origin ? session : null,
      method: "DELETE",
    });
    return result.ok || result.status === 404
      ? { ok: true, data: undefined }
      : { ok: false, status: result.status, reason: result.reason };
  },
};
