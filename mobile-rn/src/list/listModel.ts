
import type { Project } from "../../../ui/src/api/client";
import type {
  Approval,
  Task,
  UserQuestion,
} from "../../../ui/src/api/contract";
import type { Machine } from "../../../ui/src/lib/devices";
import {
  bucketKeyFor,
  groupProjectBucketsByDevice,
  phoneProjectBuckets,
  UNASSIGNED_PROJECT,
  type PhoneBucketCopy,
  type PhoneProjectRecord,
} from "../../../ui/src/lib/phoneSessionBuckets";
import {
  pendingApprovalsPath,
  pendingQuestionsPath,
} from "../approvals/approvalsModel";
import {
  apiFetch,
  isDisconnected,
  listProjectsPath,
  listTasksPath,
  type NetworkProbe,
  type TransportReason,
} from "../api/transport";
import type { Session } from "../auth/tokenStore";
import { formatRowTime } from "./rowTime";

export type ListStatus = "loading" | "ready" | "empty" | "failed" | "offline";

export type ListError = TransportReason;

/** One conversation row as the screen draws it: two lines, ≥44pt tall. */
export type ConversationRow = {
  id: string;
  title: string;
  agentId: string;
  /** The row's own clock, for ordering and for the relative-time label. */
  at: number;
  /** Formatted in the phone locale unless the caller supplies a formatter. */
  timeLabel: string;
  /** A catalogue key, or null when the status has no signed word. */
  statusKey: string | null;
  status: string | null;
  /** Approvals plus questions waiting on this conversation. */
  pending: number;
  remote: boolean;
};

export type ProjectGroup = {
  key: string;
  label: string;
  open: boolean;
  lastActivityAt: number;
  rows: ConversationRow[];
};

export type DeviceGroup = {
  id: string;
  label: string;
  isSelf: boolean;
  online: boolean;
  count: number;
  projects: ProjectGroup[];
};

export type ListViewState = {
  status: ListStatus;
  groups: DeviceGroup[];
  error: ListError | null;
  hasMore?: boolean;
  /** One older page is in flight; the footer's disabled state. */
  loadingOlder?: boolean;
  /** The last older read's failure, kept beside the rows it did not cost. */
  olderError?: ListError | null;
  tasks?: readonly Task[];
};

export type ListSearchView = {
  query: string;
  status: "idle" | "loading" | "ready" | "failed" | "offline";
  /** The server's matches, grouped by the page's device → project rules. */
  groups: DeviceGroup[];
  error: ListError | null;
};

/** The signed status vocabulary, mapped to the catalogue keys the screen reads. */
const STATUS_KEYS: Record<string, string> = {
  running: "sessions.statusRunning",
  waiting_approval: "sessions.statusWaitingApproval",
  waiting_input: "sessions.statusWaitingInput",
  succeeded: "sessions.statusSucceeded",
  failed: "sessions.statusFailed",
  canceled: "sessions.statusCanceled",
};

/** Fold state persistence, injected by the screen (ADR 0036 §2 storage seam). */
export type FoldStore = {
  read(): Record<string, boolean>;
  write(stateKey: string, open: boolean): void;
};

/** An in-memory store for tests and for the first routed slice. */
export function createMemoryFoldStore(
  initial: Record<string, boolean> = {},
): FoldStore {
  let state: Record<string, boolean> = { ...initial };
  return {
    read: () => ({ ...state }),
    write: (stateKey, open) => {
      state = { ...state, [stateKey]: open };
    },
  };
}

export type ListMemoryState = {
  query: string;
  offset: number;
  /** The row the ring was on; empty until the reader moves it (KIN-MOBILE-001 §2). */
  focusedRowId: string;
};

export type ListMemory = {
  read(): ListMemoryState;
  write(patch: Partial<ListMemoryState>): void;
  readSnapshot(origin: string): ListViewState | null;
  writeSnapshot(origin: string, state: ListViewState): void;
  claim(): number;
  isCurrent(generation: number): boolean;
};

/** A fresh memory; tests inject one per case, the app uses `sharedListMemory`. */
export function createListMemory(
  initial: Partial<ListMemoryState> = {},
): ListMemory {
  let query = initial.query ?? "";
  let offset = initial.offset ?? 0;
  let focusedRowId = initial.focusedRowId ?? "";
  let generation = 0;
  const snapshots = new Map<string, ListViewState>();
  return {
    read: () => ({ query, offset, focusedRowId }),
    write: (patch) => {
      if (patch.query !== undefined) query = patch.query;
      if (patch.offset !== undefined) offset = patch.offset;
      if (patch.focusedRowId !== undefined) focusedRowId = patch.focusedRowId;
    },
    readSnapshot: (origin) => snapshots.get(origin) ?? null,
    writeSnapshot: (origin, state) => {
      snapshots.set(origin, state);
    },
    claim: () => ++generation,
    isCurrent: (mine) => mine === generation,
  };
}

/** The app's one memory: the list route remounts onto it. */
export const sharedListMemory: ListMemory = createListMemory();

export function foldStateKey(deviceId: string, projectKey: string): string {
  return `${deviceId}\u0000${projectKey}`;
}

export function defaultOpenKeys(
  groups: readonly DeviceGroup[],
): Set<string> {
  let newestKey = "";
  let newestAt = -Infinity;
  for (const device of groups) {
    for (const project of device.projects) {
      if (project.rows.length === 0) continue;
      if (project.lastActivityAt > newestAt) {
        newestAt = project.lastActivityAt;
        newestKey = foldStateKey(device.id, project.key);
      }
    }
  }
  return new Set(newestKey === "" ? [] : [newestKey]);
}

/** Apply stored folds, falling back to the newest-project default. */
export function applyFolds(
  groups: readonly DeviceGroup[],
  store: FoldStore,
): DeviceGroup[] {
  const stored = store.read();
  const defaults = defaultOpenKeys(groups);
  return groups.map((device) => ({
    ...device,
    projects: device.projects.map((project) => {
      const stateKey = foldStateKey(device.id, project.key);
      const persisted = stored[stateKey];
      return {
        ...project,
        open: persisted === undefined ? defaults.has(stateKey) : persisted,
      };
    }),
  }));
}

export function filterGroups(
  groups: DeviceGroup[],
  query: string,
): DeviceGroup[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return groups;
  const matched: DeviceGroup[] = [];
  for (const device of groups) {
    const projects: ProjectGroup[] = [];
    for (const project of device.projects) {
      const rows = project.rows.filter(
        (row) =>
          row.title.toLowerCase().includes(needle) ||
          row.agentId.toLowerCase().includes(needle),
      );
      if (rows.length === 0) continue;
      projects.push({ ...project, open: true, rows });
    }
    if (projects.length === 0) continue;
    matched.push({
      ...device,
      count: projects.reduce((sum, project) => sum + project.rows.length, 0),
      projects,
    });
  }
  return matched;
}

export type BuildGroupsOptions = {
  selfDeviceId: string;
  machines?: readonly Machine[];
  pendingByTask?: ReadonlyMap<string, number>;
  projects?: readonly PhoneProjectRecord[];
  /** Catalogue lookups for labels other than the default time formatter. */
  t: (key: string, params?: Record<string, string | number>) => string;
  /** Optional override; the default uses the phone's catalogue. */
  formatTime?: (at: number) => string;
};

/** Group one page of tasks into device → project → conversation. */
export function buildListGroups(
  tasks: readonly Task[],
  options: BuildGroupsOptions,
): DeviceGroup[] {
  const copy: PhoneBucketCopy = {
    untitled: options.t("sessions.untitled"),
    noProject: options.t("sessions.noProject"),
    imported: options.t("sessions.importedLabel"),
  };
  const projectByCwd = new Map<string, PhoneProjectRecord>();
  for (const record of options.projects ?? []) {
    for (const root of record.roots) {
      const key = bucketKeyFor(root);
      if (key === UNASSIGNED_PROJECT || projectByCwd.has(key)) continue;
      projectByCwd.set(key, record);
    }
  }
  const buckets = phoneProjectBuckets(
    tasks,
    [],
    options.selfDeviceId,
    copy,
    [],
    "active",
    (cwd) => projectByCwd.get(bucketKeyFor(cwd)),
  );
  const machines = options.machines ?? [];
  const devices = groupProjectBucketsByDevice(
    buckets,
    machines,
    options.selfDeviceId,
    { order: "activity", includeEmptyDevices: true },
  );
  const formatTime = options.formatTime ?? formatRowTime;

  return devices.map((device) => ({
    id: device.id,
    label: device.label || options.t("nav.thisMachine"),
    isSelf: device.isSelf,
    online: device.online,
    count: device.count,
    projects: device.buckets.map((bucket) => ({
      key: bucket.key,
      label: bucket.label,
      open: true,
      lastActivityAt: bucket.lastActivityAt,
      rows: bucket.rows.flatMap((row) => {
        if (!row.task) return [];
        return [
          {
            id: row.task.id,
            title: row.title,
            agentId: row.agentId,
            at: row.at,
            timeLabel: formatTime(row.at),
            statusKey: STATUS_KEYS[row.status ?? ""] ?? null,
            status: row.status ?? null,
            pending: options.pendingByTask?.get(row.task.id) ?? 0,
            remote: row.remote,
          },
        ];
      }),
    })),
  }));
}

function projectRecordsFrom(
  projects: readonly Project[],
): PhoneProjectRecord[] {
  const records: PhoneProjectRecord[] = [];
  for (const project of projects) {
    if (!project || typeof project.name !== "string") continue;
    const name = project.name.trim();
    if (!name) continue;
    const roots = (Array.isArray(project.roots) ? project.roots : []).filter(
      (root) =>
        typeof root === "string" && bucketKeyFor(root) !== UNASSIGNED_PROJECT,
    );
    if (roots.length === 0) continue;
    records.push({ id: project.id, name, roots });
  }
  return records;
}

/** Every wait is bounded; the transport applies this to the whole request. */
export const LIST_TIMEOUT_MS = 10_000;

export const LIST_PAGE_SIZE = 20;

function mergeTasks(
  primary: readonly Task[],
  extra: readonly Task[],
): Task[] {
  const seen = new Set<string>();
  const merged: Task[] = [];
  for (const item of [...primary, ...extra]) {
    if (!item || typeof item.id !== "string" || seen.has(item.id)) continue;
    seen.add(item.id);
    merged.push(item);
  }
  return merged;
}

function oldestRowId(groups: readonly DeviceGroup[]): string | null {
  let oldest: string | null = null;
  for (const device of groups) {
    for (const project of device.projects) {
      for (const row of project.rows) {
        if (oldest === null || row.id < oldest) oldest = row.id;
      }
    }
  }
  return oldest;
}

export type ListControllerOptions = BuildGroupsOptions & {
  origin: string;
  /** The stored session; a Hub session sends its cookie instead of a token. */
  session?: Session | null;
  token?: string | null;
  store?: FoldStore;
  fetchImpl?: typeof fetch;
  /** Tests inject the phone's connectivity; production uses expo-network. */
  networkProbe?: NetworkProbe;
  timeoutMs?: number;
  initialState?: ListViewState | null;
};

export type ListController = {
  state(): ListViewState;
  /** Fetch the first page; a stale generation's answer never lands. */
  load(): Promise<ListViewState>;
  loadOlder(query?: string): Promise<ListViewState>;
  searchState(): ListSearchView;
  search(term: string): Promise<ListSearchView>;
  /** Flip one project's fold and remember it. */
  toggleProject(deviceId: string, projectKey: string): ListViewState;
};

function countPendingByTask(
  approvals: readonly Approval[],
  questions: readonly UserQuestion[],
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const approval of approvals) {
    const id = approval.task_id;
    if (!id) continue;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  for (const question of questions) {
    const id = question.task_id;
    if (!id) continue;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return counts;
}

export function createListController(
  options: ListControllerOptions,
): ListController {
  const store = options.store ?? createMemoryFoldStore();
  let generation = 0;
  let searchFlow = 0;
  let searchView: ListSearchView = {
    query: "",
    status: "idle",
    groups: [],
    error: null,
  };
  let lastCounts: ReadonlyMap<string, number> = new Map();
  let lastProjects: readonly PhoneProjectRecord[] = [];
  const initial = options.initialState;
  let state: ListViewState =
    initial && (initial.status === "ready" || initial.status === "empty")
      ? initial
      : { status: "loading", groups: [], error: null };

  const groupsOf = (
    tasks: readonly Task[],
    pendingByTask: ReadonlyMap<string, number>,
    projects: readonly PhoneProjectRecord[],
  ): DeviceGroup[] =>
    applyFolds(
      buildListGroups(tasks, { ...options, pendingByTask, projects }),
      store,
    );

  const searchGroupsOf = (tasks: readonly Task[]): DeviceGroup[] =>
    buildListGroups(tasks, {
      ...options,
      pendingByTask: lastCounts,
      projects: lastProjects,
    })
      .map((device) => ({
        ...device,
        projects: device.projects
          .filter((project) => project.rows.length > 0)
          .map((project) => ({ ...project, open: true })),
      }))
      .filter((device) => device.projects.length > 0);

  return {
    state: () => state,

    async load(): Promise<ListViewState> {
      const mine = ++generation;
      if (state.groups.length === 0) {
        state = { status: "loading", groups: [], error: null };
      }
      const [result, approvals, questions, projects] = await Promise.all([
        apiFetch<Task[]>(options.origin, listTasksPath(LIST_PAGE_SIZE), {
          session: options.session,
          token: options.token,
          fetchImpl: options.fetchImpl,
          networkProbe: options.networkProbe,
          timeoutMs: options.timeoutMs ?? LIST_TIMEOUT_MS,
        }),
        apiFetch<Approval[]>(options.origin, pendingApprovalsPath, {
          session: options.session,
          token: options.token,
          fetchImpl: options.fetchImpl,
          networkProbe: options.networkProbe,
          timeoutMs: options.timeoutMs ?? LIST_TIMEOUT_MS,
        }),
        apiFetch<UserQuestion[]>(options.origin, pendingQuestionsPath, {
          session: options.session,
          token: options.token,
          fetchImpl: options.fetchImpl,
          networkProbe: options.networkProbe,
          timeoutMs: options.timeoutMs ?? LIST_TIMEOUT_MS,
        }),
        apiFetch<Project[]>(options.origin, listProjectsPath, {
          session: options.session,
          token: options.token,
          fetchImpl: options.fetchImpl,
          networkProbe: options.networkProbe,
          timeoutMs: options.timeoutMs ?? LIST_TIMEOUT_MS,
        }),
      ]);
      if (mine !== generation) {
        return state;
      }
      if (!result.ok) {
        const kept = state.groups;
        state = {
          ...state,
          status:
            kept.length > 0 && isDisconnected(result.reason)
              ? "offline"
              : "failed",
          groups: kept,
          error: result.reason,
          loadingOlder: false,
        };
        return state;
      }
      const pending =
        approvals.ok &&
        questions.ok &&
        Array.isArray(approvals.data) &&
        Array.isArray(questions.data)
          ? { approvals: approvals.data, questions: questions.data }
          : null;
      let counts = lastCounts;
      if (pending) {
        counts = countPendingByTask(pending.approvals, pending.questions);
        lastCounts = counts;
      }
      let records = lastProjects;
      if (projects.ok && Array.isArray(projects.data)) {
        records = projectRecordsFrom(projects.data);
        lastProjects = records;
      }
      const tasks = mergeTasks(result.data, state.tasks ?? []);
      const groups = groupsOf(tasks, counts, records);
      const empty = groups.every((device) =>
        device.projects.every((project) => project.rows.length === 0),
      );
      state = {
        ...state,
        status: empty ? "empty" : "ready",
        groups,
        error: null,
        hasMore: result.data.length >= LIST_PAGE_SIZE,
        loadingOlder: false,
        olderError: null,
        tasks,
      };
      return state;
    },

    async loadOlder(query = ""): Promise<ListViewState> {
      if (query.trim() !== "") return state;
      if (state.loadingOlder === true) return state;
      if (state.hasMore !== true) return state;
      const oldest = oldestRowId(state.groups);
      if (oldest === null) {
        state = { ...state, hasMore: false };
        return state;
      }
      const mine = generation;
      state = { ...state, loadingOlder: true, olderError: null };
      const result = await apiFetch<Task[]>(
        options.origin,
        `${listTasksPath(LIST_PAGE_SIZE)}&before=${encodeURIComponent(oldest)}`,
        {
          session: options.session,
          token: options.token,
          fetchImpl: options.fetchImpl,
          networkProbe: options.networkProbe,
          timeoutMs: options.timeoutMs ?? LIST_TIMEOUT_MS,
        },
      );
      if (mine !== generation) {
        return state;
      }
      if (!result.ok) {
        state = { ...state, loadingOlder: false, olderError: result.reason };
        return state;
      }
      const page = Array.isArray(result.data) ? result.data : [];
      const tasks = mergeTasks(state.tasks ?? [], page);
      state = {
        ...state,
        groups: groupsOf(tasks, lastCounts, lastProjects),
        hasMore: page.length >= LIST_PAGE_SIZE,
        loadingOlder: false,
        olderError: null,
        tasks,
      };
      return state;
    },

    searchState: () => searchView,

    async search(term: string): Promise<ListSearchView> {
      const mine = ++searchFlow;
      const query = term.trim();
      if (query === "") {
        searchView = { query: "", status: "idle", groups: [], error: null };
        return searchView;
      }
      const kept = searchView.query === query ? searchView.groups : [];
      searchView = { query, status: "loading", groups: kept, error: null };
      const result = await apiFetch<Task[]>(
        options.origin,
        listTasksPath(LIST_PAGE_SIZE, query),
        {
          session: options.session,
          token: options.token,
          fetchImpl: options.fetchImpl,
          networkProbe: options.networkProbe,
          timeoutMs: options.timeoutMs ?? LIST_TIMEOUT_MS,
        },
      );
      if (mine !== searchFlow) {
        return searchView;
      }
      if (!result.ok) {
        searchView = {
          query,
          status: isDisconnected(result.reason) ? "offline" : "failed",
          groups: kept,
          error: result.reason,
        };
        return searchView;
      }
      const page = Array.isArray(result.data) ? result.data : [];
      searchView = {
        query,
        status: "ready",
        groups: searchGroupsOf(page),
        error: null,
      };
      return searchView;
    },

    toggleProject(deviceId: string, projectKey: string): ListViewState {
      const device = state.groups.find((group) => group.id === deviceId);
      const project = device?.projects.find((item) => item.key === projectKey);
      if (!device || !project) return state;
      store.write(foldStateKey(deviceId, projectKey), !project.open);
      state = {
        ...state,
        groups: applyFolds(state.groups, store),
      };
      return state;
    },
  };
}
