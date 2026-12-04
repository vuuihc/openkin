import { type AgentSession, type Task } from "../api/client";
import { displayAgentSessionTitle } from "./agentSessionTitle";
import { displayUserPrompt } from "./attachments";
import type { Machine } from "./devices";
import { applyTaskOrder } from "./taskOrder";

/** Rows with no cwd at all still need one bucket; it sorts last. */
export const UNASSIGNED_PROJECT = "__unassigned__";

/** The synthetic leading bucket pinned task rows live in. */
export const PINNED_BUCKET = "__pinned__";

export const IMPORTED_BUCKET_PREFIX = "imported\u0000";

export function isImportedBucket(key: string): boolean {
  return key.startsWith(IMPORTED_BUCKET_PREFIX);
}

export function isBucketCollapsed(options: {
  imported: boolean;
  stateKey: string;
  searching: boolean;
  collapsed: ReadonlySet<string>;
  openImported: ReadonlySet<string>;
}): boolean {
  if (options.searching) return false;
  return options.imported
    ? !options.openImported.has(options.stateKey)
    : options.collapsed.has(options.stateKey);
}

/** The desktop sidebar files its no-cwd group under this name, not this one. */
const SIDEBAR_ROOT_PROJECT = "__root__";

export type PhoneSessionRow = {
  key: string;
  /** The row's own clock: when it last did something, not when it was opened. */
  at: number;
  title: string;
  agentId: string;
  /** Task status; imported agent sessions have none. */
  status?: string;
  /** Running on another machine, so the row can carry the machine glyph. */
  remote: boolean;
  deviceId?: string;
  task?: Task;
  session?: AgentSession;
};

export type PhoneProjectBucket = {
  key: string;
  label: string;
  cwd: string;
  roots?: string[];
  rows: PhoneSessionRow[];
  lastActivityAt: number;
  createdAt: number;
  hasActiveTask: boolean;
  deviceId?: string;
};

export type PhoneProjectRecord = {
  id: string;
  name: string;
  roots: readonly string[];
};

/** The one heading a row files under, and the roots that heading covers. */
type BucketIdentity = {
  key: string;
  label: string;
  cwd: string;
  roots: string[];
  merged: boolean;
};

/** One machine's projects, the phone list's top level. */
export type PhoneDeviceGroup = {
  id: string;
  /** The machine's own label; empty when the list has not named it. */
  label: string;
  isSelf: boolean;
  online: boolean;
  buckets: PhoneProjectBucket[];
  lastActivityAt: number;
  count: number;
};

export type PhoneBucketCopy = {
  untitled: string;
  noProject: string;
  imported: string;
};

function normCwd(cwd: string | undefined): string {
  return (cwd ?? "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

function projectKeyOf(cwd: string | undefined): string {
  return normCwd(cwd) || UNASSIGNED_PROJECT;
}

export function bucketKeyFor(cwd: string | undefined): string {
  return projectKeyOf(cwd);
}

/** Statuses that are over. A task in any other state keeps its project warm. */
const TERMINAL_STATUSES = new Set(["succeeded", "failed", "canceled"]);

function isActiveStatus(status: string | undefined): boolean {
  return Boolean(status) && !TERMINAL_STATUSES.has(status!);
}

/** The two statuses that mean a task is waiting on the person. */
const NEEDS_YOU_STATUSES = new Set(["waiting_approval", "waiting_input"]);

function attentionRank(status: string | undefined): number {
  if (status && NEEDS_YOU_STATUSES.has(status)) return 0;
  if (isActiveStatus(status)) return 1;
  return 2;
}

function rememberCreated(bucket: PhoneProjectBucket, at: number | undefined): void {
  if (!at || at <= 0) return;
  if (bucket.createdAt === 0 || at < bucket.createdAt) bucket.createdAt = at;
}

function tailOf(cwd: string | undefined): string {
  return (cwd ?? "").replace(/\\/g, "/").split("/").filter(Boolean).pop() ?? "";
}

function headingFor(
  cwd: string | undefined,
  record: PhoneProjectRecord | undefined,
  noProject: string,
): string {
  return (record?.name ?? "").trim() || tailOf(cwd) || noProject;
}

function conversationKey(
  deviceId: string | undefined | null,
  ref: string | undefined | null,
  selfDeviceId: string,
): string | null {
  const value = (ref ?? "").trim();
  if (!value) return null;
  const device = (deviceId ?? "").trim() || selfDeviceId.trim();
  return `${device}\u0000${value}`;
}

/** Same clock the sidebar sorts by: a finished task reads by when it finished. */
export function taskActivityAt(task: Task): number {
  return task.finished_at ?? task.started_at ?? task.created_at ?? 0;
}

/** Which projects the list is about: the ones in use, or the ones put away. */
export type PhoneBucketScope = "active" | "archived";

function archivedKeyOf(cwd: string): string {
  const key = normCwd(cwd);
  return key === SIDEBAR_ROOT_PROJECT || key === "" ? UNASSIGNED_PROJECT : key;
}

function emptyBucket(
  key: string,
  label: string,
  cwd: string,
  roots?: string[],
): PhoneProjectBucket {
  return {
    key,
    label,
    cwd,
    ...(roots ? { roots } : {}),
    rows: [],
    lastActivityAt: 0,
    createdAt: 0,
    hasActiveTask: false,
  };
}

function appendBucketRow(
  bucket: PhoneProjectBucket,
  row: PhoneSessionRow,
  createdAt: number | undefined,
): void {
  rememberCreated(bucket, createdAt);
  bucket.rows.push(row);
  if (row.at > bucket.lastActivityAt) bucket.lastActivityAt = row.at;
}

function compareProjectBuckets(a: PhoneProjectBucket, b: PhoneProjectBucket): number {
  const aImported = isImportedBucket(a.key);
  const bImported = isImportedBucket(b.key);
  if (aImported !== bImported) return aImported ? 1 : -1;
  const aUnassigned = a.key === UNASSIGNED_PROJECT;
  const bUnassigned = b.key === UNASSIGNED_PROJECT;
  if (aUnassigned !== bUnassigned) return aUnassigned ? 1 : -1;
  return b.lastActivityAt - a.lastActivityAt || a.label.localeCompare(b.label);
}

export function phoneProjectBuckets(
  tasks: readonly Task[],
  sessions: readonly AgentSession[],
  selfDeviceId: string,
  copy: PhoneBucketCopy,
  archivedCwds: readonly string[] = [],
  scope: PhoneBucketScope = "active",
  projectFor: (cwd: string | undefined) => PhoneProjectRecord | undefined = () => undefined,
  orders: Readonly<Record<string, readonly string[]>> | undefined = undefined,
  localTitles: Readonly<Record<string, string>> = {},
): PhoneProjectBucket[] {
  const archived = new Set(archivedCwds.map(archivedKeyOf));
  const selfId = selfDeviceId.trim();
  const deviceOf = (id: string | undefined | null): string => (id ?? "").trim() || selfId;
  const localDevice = (device: string): boolean => !device || (selfId !== "" && device === selfId);
  const identityOf = (cwd: string | undefined, device: string): BucketIdentity => {
    const record = projectFor(cwd);
    const roots: string[] = [];
    const rootKeys = new Set<string>();
    for (const root of record?.roots ?? []) {
      const rootKey = bucketKeyFor(root);
      if (rootKey === UNASSIGNED_PROJECT || rootKeys.has(rootKey)) continue;
      rootKeys.add(rootKey);
      roots.push(root);
    }
    const first = roots[0];
    const merged =
      localDevice(device) && first !== undefined && projectFor(first)?.id === record?.id;
    const primary = merged ? first : undefined;
    const key = primary !== undefined ? projectKeyOf(primary) : projectKeyOf(cwd);
    if (key === UNASSIGNED_PROJECT) {
      return { key, label: copy.noProject, cwd: "", roots: [], merged: false };
    }
    return {
      key,
      label: headingFor(primary ?? cwd, record, copy.noProject),
      cwd: primary ?? cwd ?? "",
      roots: merged ? [...roots] : [cwd ?? ""],
      merged,
    };
  };
  const keepProject = (identity: BucketIdentity, device: string): boolean => {
    const isArchived = localDevice(device) && archived.has(projectKeyOf(identity.cwd));
    return scope === "archived" ? isArchived : !isArchived;
  };
  const bucketKey = (identity: BucketIdentity, device: string): string =>
    scope !== "archived" || localDevice(device)
      ? identity.key
      : `${identity.key}\u0000device:${device}`;
  const byKey = new Map<string, PhoneProjectBucket>();
  const claimed = new Set<string>();

  const ensureBucket = (
    key: string,
    label: string,
    cwd: string,
    roots?: string[],
    refreshMeta = false,
  ): PhoneProjectBucket => {
    const found = byKey.get(key);
    if (found) {
      if (refreshMeta) {
        found.label = label;
        found.cwd = cwd;
        found.roots = roots;
      }
      return found;
    }
    const made = emptyBucket(key, label, cwd, roots);
    byKey.set(key, made);
    return made;
  };

  for (const task of tasks) {
    const device = (task.executing_device_id ?? "").trim();
    const rowDevice = deviceOf(device);
    const filed = identityOf(task.cwd, rowDevice);
    if (task.archived_at ? scope !== "archived" : !keepProject(filed, rowDevice)) {
      continue;
    }
    const bucket = ensureBucket(
      bucketKey(filed, rowDevice),
      filed.label,
      filed.cwd,
      filed.roots,
      filed.merged,
    );
    if (isActiveStatus(task.status)) bucket.hasActiveTask = true;
    const identity = conversationKey(task.session_ref_device_id, task.session_ref, selfDeviceId);
    if (identity) claimed.add(identity);
    appendBucketRow(
      bucket,
      {
        key: task.id,
        at: taskActivityAt(task),
        title:
          localTitles[task.id] ||
          task.title.trim() ||
          displayUserPrompt(task.prompt) ||
          copy.untitled,
        agentId: task.agent || "kin",
        status: task.status,
        remote: Boolean(device) && device !== selfDeviceId,
        deviceId: device,
        task,
      },
      task.created_at,
    );
  }

  for (const session of sessions) {
    const rawDevice = (session.device_id ?? "").trim();
    const device = deviceOf(rawDevice);
    if (!keepProject(identityOf(session.cwd, device), device)) continue;
    const identity = conversationKey(session.device_id, session.external_ref, selfDeviceId);
    if (identity && claimed.has(identity)) continue;
    const bucket = ensureBucket(IMPORTED_BUCKET_PREFIX + device, copy.imported, "");
    appendBucketRow(
      bucket,
      {
        key: session.id,
        at: session.updated_at ?? 0,
        title: displayAgentSessionTitle(session, copy.untitled),
        agentId: session.agent_id,
        remote: Boolean(device) && device !== selfDeviceId,
        deviceId: device,
        session,
      },
      session.first_seen_at,
    );
  }

  if (scope === "archived") {
    for (const cwd of archivedCwds) {
      const filed = identityOf(cwd, "");
      if (filed.merged && !archived.has(filed.key)) continue;
      const key = filed.merged ? filed.key : archivedKeyOf(cwd);
      const unassigned = key === UNASSIGNED_PROJECT;
      ensureBucket(
        key,
        filed.merged
          ? filed.label
          : unassigned
            ? copy.noProject
            : headingFor(cwd, projectFor(cwd), copy.noProject),
        filed.merged ? filed.cwd : unassigned ? "" : cwd,
        filed.merged ? filed.roots : unassigned ? [] : [cwd],
      );
    }
  }

  for (const bucket of byKey.values()) {
    bucket.rows.sort(
      (a, b) =>
        attentionRank(a.status) - attentionRank(b.status) ||
        b.at - a.at ||
        a.key.localeCompare(b.key),
    );
    if (orders && !isImportedBucket(bucket.key)) {
      bucket.rows = applyTaskOrder(bucket.rows, orders[bucket.key]);
    }
  }

  return [...byKey.values()]
    .filter((bucket) => scope === "archived" || bucket.rows.length > 0)
    .sort(compareProjectBuckets);
}

export function pinnedRowDeviceName(
  bucketKey: string,
  row: PhoneSessionRow,
  machines: readonly Machine[],
): string {
  if (bucketKey !== PINNED_BUCKET || !row.remote) return "";
  const id = (row.deviceId ?? "").trim();
  return machines.find((machine) => machine.id === id)?.label || id;
}

export function groupProjectBucketsByDevice(
  buckets: readonly PhoneProjectBucket[],
  machines: readonly Machine[],
  selfDeviceId: string,
  {
    order = "sidebar",
    includeEmptyDevices = false,
  }: { order?: "sidebar" | "activity"; includeEmptyDevices?: boolean } = {},
): PhoneDeviceGroup[] {
  const selfId = selfDeviceId.trim();
  const known = new Map(machines.map((machine) => [machine.id, machine]));
  const byDevice = new Map<string, PhoneProjectBucket[]>();

  for (const bucket of buckets) {
    if (bucket.key === PINNED_BUCKET) continue;
    if (bucket.rows.length === 0) {
      pushBucket(byDevice, selfId, { ...bucket, deviceId: selfId });
      continue;
    }
    const rowsByDevice = new Map<string, PhoneSessionRow[]>();
    for (const row of bucket.rows) {
      const id = row.deviceId && row.deviceId !== selfId ? row.deviceId : selfId;
      const rows = rowsByDevice.get(id);
      if (rows) rows.push(row);
      else rowsByDevice.set(id, [row]);
    }
    for (const [id, rows] of rowsByDevice) {
      pushBucket(byDevice, id, {
        ...bucket,
        rows,
        deviceId: id,
        lastActivityAt: Math.max(0, ...rows.map((row) => row.at)),
      });
    }
  }

  const groups: PhoneDeviceGroup[] = [];
  for (const [id, deviceBuckets] of byDevice) {
    deviceBuckets.sort(compareProjectBuckets);
    const machine = known.get(id);
    groups.push({
      id,
      label: machine?.label || id,
      isSelf: id === selfId,
      online: machine ? machine.online : false,
      buckets: deviceBuckets,
      lastActivityAt: Math.max(0, ...deviceBuckets.map((b) => b.lastActivityAt)),
      count: deviceBuckets.reduce((n, bucket) => n + bucket.rows.length, 0),
    });
  }

  if (includeEmptyDevices) {
    for (const machine of machines) {
      const id = machine.isSelf ? selfId : machine.id;
      if (byDevice.has(id)) continue;
      groups.push({
        id,
        label: machine.label || id,
        isSelf: id === selfId,
        online: machine.online,
        buckets: [],
        lastActivityAt: 0,
        count: 0,
      });
    }
  }

  return groups.sort((a, b) => {
    if (order === "activity") {
      return (
        b.lastActivityAt - a.lastActivityAt ||
        Number(b.isSelf) - Number(a.isSelf) ||
        a.label.localeCompare(b.label)
      );
    }
    return (
      Number(b.isSelf) - Number(a.isSelf) ||
      Number(b.online) - Number(a.online) ||
      b.lastActivityAt - a.lastActivityAt ||
      a.label.localeCompare(b.label)
    );
  });
}

function pushBucket(
  byDevice: Map<string, PhoneProjectBucket[]>,
  id: string,
  bucket: PhoneProjectBucket,
): void {
  const found = byDevice.get(id);
  if (found) found.push(bucket);
  else byDevice.set(id, [bucket]);
}

export function archivedCwdFor(
  bucketKey: string,
  archivedCwds: readonly string[],
): string | undefined {
  return archivedCwds.find((cwd) => {
    if (!cwd) return false;
    return archivedKeyOf(cwd) === bucketKey;
  });
}

export function withPinnedBucket(
  buckets: readonly PhoneProjectBucket[],
  pinnedIds: ReadonlySet<string>,
  label: string,
  orders: Readonly<Record<string, readonly string[]>> | undefined = undefined,
): PhoneProjectBucket[] {
  const pinned: PhoneSessionRow[] = [];
  const rest = buckets.flatMap((bucket) => {
    const rows = bucket.rows.filter((row) => {
      if (row.task && pinnedIds.has(row.task.id)) {
        pinned.push(row);
        return false;
      }
      return true;
    });
    if (rows.length === 0 && bucket.rows.length > 0) return [];
    return rows.length === bucket.rows.length ? [bucket] : [{ ...bucket, rows }];
  });
  if (pinned.length === 0) return rest;
  return [
    {
      key: PINNED_BUCKET,
      label,
      cwd: "",
      rows: applyTaskOrder(pinned, orders?.[PINNED_BUCKET]),
      lastActivityAt: Math.max(0, ...pinned.map((row) => row.at)),
      createdAt: 0,
      hasActiveTask: false,
    },
    ...rest,
  ];
}

function rowMatches(row: PhoneSessionRow, needle: string): boolean {
  const fields = [
    row.title,
    row.agentId,
    row.task?.prompt,
    row.task?.cwd,
    row.task?.id,
    row.session?.title,
    row.session?.cwd,
    row.session?.agent_id,
    row.session?.external_ref,
  ];
  return fields.some((field) => Boolean(field) && field!.toLowerCase().includes(needle));
}

export function filterProjectBuckets(
  buckets: readonly PhoneProjectBucket[],
  query: string,
): PhoneProjectBucket[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [...buckets];
  const out: PhoneProjectBucket[] = [];
  for (const bucket of buckets) {
    const headingMatches = bucket.label.toLowerCase().includes(needle);
    const rows = headingMatches
      ? bucket.rows
      : bucket.rows.filter((row) => rowMatches(row, needle));
    if (rows.length > 0) out.push({ ...bucket, rows });
  }
  return out;
}
