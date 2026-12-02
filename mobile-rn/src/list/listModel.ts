/**
 * KIN-MOBILE-001 R3 — the conversation list's headless model.
 *
 * The grouping is not re-derived here: it is `ui/src/lib/phoneSessionBuckets.ts`
 * imported in place (ADR 0036 §2), so the phone and the web console answer
 * "which project does this row file under" with one function. What this module
 * adds is the phone's view state — loading/ready/empty/failed/offline, the
 * default folds, and the two rules every async answer owes its reader:
 * a late answer from an older generation is dropped (AGENTS.md rule 11), and a
 * wait is bounded (rule 13, via the transport's timeout).
 *
 * It is pure about storage: the screen injects a `FoldStore`, so this module
 * never reaches for `localStorage` and can be tested without a device.
 */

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
  /**
   * The task's own status (`running`, `waiting_approval`, `waiting_input`,
   * `succeeded`, `failed`, `canceled`), or null when it carries none. The row's
   * shape + colour mark decides from this, not from the catalogue key.
   */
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
  /**
   * Whether the node may hold conversations older than the loaded ones. A
   * full page leaves it true; a short page ends the list, exactly as the web
   * list's `setTaskMore(page.length >= taskLimit)` does.
   *
   * The older-page fields are optional on the type because a presentation
   * fixture may hand-build a page; the controller writes all of them.
   */
  hasMore?: boolean;
  /** One older page is in flight; the footer's disabled state. */
  loadingOlder?: boolean;
  /** The last older read's failure, kept beside the rows it did not cost. */
  olderError?: ListError | null;
  /**
   * The raw rows behind `groups`, so a refresh can merge the fresh first page
   * into what the reader had already loaded instead of truncating the list
   * they scrolled (KIN-MOBILE-001 §2 离开再回来). The screen never reads it.
   */
  tasks?: readonly Task[];
};

/**
 * The server search's own view (KIN-MOBILE-001 §2 搜索).
 *
 * It is not a `ListViewState`: a search answers "which conversations match
 * this term anywhere on the node", not "what is the list's page". `query` is
 * the trimmed term this view answers — `""` means idle, and an empty term is
 * never a search. One status covers the whole moment (TASTE 15): there is no
 * separate "searching" flag beside `status`.
 */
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

/**
 * What must outlive the list route: what the reader was looking for, where
 * they were, the row their keyboard ring was on, and the page they were
 * reading.
 */
export type ListMemoryState = {
  query: string;
  offset: number;
  /** The row the ring was on; empty until the reader moves it (KIN-MOBILE-001 §2). */
  focusedRowId: string;
};

/**
 * The list route's small memory (KIN-MOBILE-001 R3「离开再回来」).
 *
 * The container owns it, so the pure screen stays pure and the model stays
 * headless. It survives the route unmounting: Back from a conversation
 * restores the query, the scroll offset and the rows without a second read.
 * A mounted screen claims it; an answer from a mount that no longer owns it
 * cannot write its page (AGENTS.md rule 11), and the page is keyed by node so
 * a re-pairing to another origin never restores the old node's rows.
 */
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

/**
 * One project heading's fold key.
 *
 * The device is part of it because the same cwd can be a heading under two
 * machines, and folding one must not fold the other — the rule
 * `ui/src/lib/sessionFolds.ts` states for the web list.
 */
export function foldStateKey(deviceId: string, projectKey: string): string {
  return `${deviceId}\u0000${projectKey}`;
}

/**
 * The projects open when nothing is stored: only the one holding the newest
 * conversation, across the page (KIN-CONTINUE-007, step 2).
 */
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

/**
 * Narrow the grouped page to the rows a query matches (KIN-MOBILE-001 R3).
 *
 * Title and agent are the two fields a row shows, so they are the two the
 * search reads; the match is case-insensitive and around surrounding
 * whitespace. A project that holds a match opens for the duration of the
 * query — a fold is the reader's durable state and this filter is pure, so it
 * never writes the fold store and clearing the query hands the folds back
 * exactly as they were. Device and project headings that kept no row
 * disappear, and a heading's number becomes the matching rows' count.
 *
 * A blank query is not a filter: the input object is returned unchanged, so
 * the screen does not re-render a page the reader never narrowed.
 */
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
  /**
   * The `/api/projects` records. They are the authority for a project's
   * identity and name; a cwd is only one of its addresses. Without them every
   * cwd is its own project, which is what a node with no records means.
   */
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
  // The same adapter the web list builds (`ui/src/components/sessions/
  // SessionList.tsx`): every root of a record is a way in, keyed the way the
  // shared module keys a cwd, and the first record wins on a duplicate root so
  // a heading never depends on iteration order.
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
    // A machine that has not named itself still needs a heading; the
    // catalogue says "this machine" rather than the screen inventing one.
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
        // Imported agent sessions have no task id, so nothing can open them
        // yet; R3 draws the signed task rows only.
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

/**
 * The API's project records, reduced to what the list's rules read.
 *
 * `/api/projects` answers a bare array; the shared module needs only an id, a
 * non-blank name and the roots, so the adapter narrows here instead of teaching
 * the shared rule the endpoint's shape. A record with a blank name or no usable
 * root cannot name a heading, so it is skipped and its folders keep their
 * directory names. The body is untrusted input: a field of the wrong shape is
 * skipped the same way, never a reason to fail the page.
 */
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

/**
 * One page of conversations, and the short-page rule's denominator: a page
 * shorter than this is the list's end (`ui/src/components/sessions/
 * SessionList.tsx` stops the same way). The URL builder takes it explicitly so
 * the cursor and the stop rule can never disagree about the page size.
 */
export const LIST_PAGE_SIZE = 20;

/**
 * Merge two row lists by task id, first occurrence winning: callers pass the
 * fresher answer first. A page that repeats a row already loaded — the store
 * pages by `id < before`, but a refresh and an older page can overlap — never
 * doubles a conversation or a key.
 */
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

/**
 * The cursor for the next older page: the smallest loaded row id.
 *
 * Task ids are ULIDs, so the smallest id is the oldest row; the grouped view
 * reorders rows by project and activity, so the last row drawn is not the
 * cursor. Skipping rows the screen cannot draw (imported sessions) is fine —
 * they carry no task id, and `before` pages by task id alone.
 */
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
  /**
   * The page a restored route already has. Without it the controller starts on
   * `loading` with no rows, so a fold or a failed refresh would wipe the page
   * the screen is showing (KIN-MOBILE-001 R3「离开再回来」).
   */
  initialState?: ListViewState | null;
};

export type ListController = {
  state(): ListViewState;
  /** Fetch the first page; a stale generation's answer never lands. */
  load(): Promise<ListViewState>;
  /**
   * Fetch the page before the oldest loaded row and append it. One request is
   * in flight at a time, a short page ends the list, and a refresh supersedes
   * an answer still on its way. The query is passed in because server-side
   * search is its own story: while a query narrows the loaded rows, paging
   * would answer a different question.
   */
  loadOlder(query?: string): Promise<ListViewState>;
  /**
   * The server search view. A blank term is idle; a term is one `GET
   * /api/tasks?q=` read whose answer never touches the page (KIN-MOBILE-001
   * §2 搜索).
   */
  searchState(): ListSearchView;
  /**
   * Ask the node for the conversations matching `term` anywhere on it — not
   * only the rows this page already loaded. Search is its own flow: a page
   * read and a search in flight never cancel each other, and a failure is
   * reported beside the rows the same term already produced, never as the
   * list failing (AGENTS.md rules 11 and 13).
   */
  search(term: string): Promise<ListSearchView>;
  /** Flip one project's fold and remember it. */
  toggleProject(deviceId: string, projectKey: string): ListViewState;
};

/**
 * The signed row's pending count: approvals plus questions, per task.
 *
 * Both lists are node-wide, so the map is keyed by the record's own
 * `task_id`; ids that are not on the loaded page simply never match a row.
 */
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

/**
 * The list's request state machine.
 *
 * `load` is the only writer. Each call takes a generation; an answer whose
 * generation is no longer current is dropped whole, so a slow first read
 * cannot replace a newer one (rule 11). A failed refresh keeps the rows the
 * reader already has — losing them because the network blipped is the failure
 * the story's "已加载行不清空" row forbids.
 *
 * Each load also reads the node-wide pending approvals, questions and project
 * records. The counts it derives are the server's answer, never a local
 * decrement, and the records are the names its headings carry. Both are
 * supporting reads: one failing keeps its last good answer (the counts whole,
 * the names as they were) and never changes the list's status — the task page
 * alone decides loading/ready/empty/failed/offline.
 */
export function createListController(
  options: ListControllerOptions,
): ListController {
  const store = options.store ?? createMemoryFoldStore();
  let generation = 0;
  // Search is a second flow. Its counter is deliberately not `generation`:
  // a page refresh and a search in flight answer different questions, so
  // neither may drop the other's answer (AGENTS.md rule 11).
  let searchFlow = 0;
  let searchView: ListSearchView = {
    query: "",
    status: "idle",
    groups: [],
    error: null,
  };
  let lastCounts: ReadonlyMap<string, number> = new Map();
  // The names the list last learned. A failed or unreadable projects read
  // keeps them, exactly the way `lastCounts` survives a failed pending read.
  let lastProjects: readonly PhoneProjectRecord[] = [];
  // Only ready and empty states are pages. A failure or offline read is a
  // fact about the moment, so a route handed one reads again instead of
  // restoring an error it never retries.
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

  /**
   * The server's matches, grouped by the page's own device → project rules.
   *
   * Every row here is already a match — the node narrowed them — so the
   * visible search rule is only "keep the projects that hold a match, open
   * them, drop headings that kept none", exactly the rule `filterGroups`
   * applies. The fold store is never read or written: a search is not the
   * reader's durable state, and clearing the term must hand their folds back
   * untouched.
   */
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
      // Four reads under one generation. Each keeps its own bound (rule 13).
      // The pending pair and the project records are supporting reads: they
      // name and count the rows but never decide whether the page loaded.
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
        // Another load started after this one; its answer is the one that
        // describes the screen the reader is looking at now.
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
          // The refresh bumped the generation, so an older answer still on
          // its way will be dropped; its spinner must not outlive it.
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
      // A usable projects answer is an array; a failed or unreadable one keeps
      // the names the list already learned. The answer belongs to this
      // generation, so a late one was dropped above with the page it named.
      let records = lastProjects;
      if (projects.ok && Array.isArray(projects.data)) {
        records = projectRecordsFrom(projects.data);
        lastProjects = records;
      }
      // A refresh merges its first page into the rows the reader already
      // loaded instead of truncating them: returning from a conversation (or
      // a resume read) must not throw away the older pages they scrolled, and
      // the snapshot carries those rows across a remount (KIN-MOBILE-001 §2
      // 离开再回来). The fresh first page wins on a duplicate id, so a task
      // that was retitled or finished shows its newest state.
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
      // Server-side search is a separate story. The query narrows the rows
      // already loaded, so paging past them would answer a different
      // question and drop the cursor's guarantee.
      if (query.trim() !== "") return state;
      // One older request at a time: a second end reach while the first is
      // out would read the same cursor twice.
      if (state.loadingOlder === true) return state;
      // Exhausted (or never loaded): the footer is hidden anyway, and a
      // request with no cursor would re-read the first page.
      if (state.hasMore !== true) return state;
      const oldest = oldestRowId(state.groups);
      if (oldest === null) {
        state = { ...state, hasMore: false };
        return state;
      }
      // The generation is read, never bumped: an older page belongs to the
      // page it extends, and a refresh that starts while it is in flight
      // bumps the generation and supersedes the answer (rule 11). Bumping
      // here instead would cancel the refresh's own answer.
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
        // A refresh bumped the generation while this page was in flight; its
        // rows were read from a cursor the refreshed list has replaced.
        return state;
      }
      if (!result.ok) {
        // The rows the reader has are untouched; the footer offers the retry,
        // which re-runs this same cursor (the state did not move).
        state = { ...state, loadingOlder: false, olderError: result.reason };
        return state;
      }
      const page = Array.isArray(result.data) ? result.data : [];
      const tasks = mergeTasks(state.tasks ?? [], page);
      state = {
        ...state,
        groups: groupsOf(tasks, lastCounts, lastProjects),
        // A page shorter than the page size is the list's last page, the
        // same stop the web list uses.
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
        // A blank term is not a search. It clears the view, drops any answer
        // still in flight for the previous term, and sends nothing.
        searchView = { query: "", status: "idle", groups: [], error: null };
        return searchView;
      }
      // A retry of the term the view already answers keeps its rows, so a
      // failure reports beside them instead of blanking the screen. A first
      // read of the term has nothing to keep.
      const kept = searchView.query === query ? searchView.groups : [];
      searchView = { query, status: "loading", groups: kept, error: null };
      // One read for the term. The pending counts and the project records are
      // node-wide and already held (`lastCounts`, `lastProjects`), so a search
      // re-reads neither: the rows it draws are named and badged from them.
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
        // A newer term was asked for while this one was out; the reader is
        // looking at that question now, so this answer is dropped whole.
        return searchView;
      }
      if (!result.ok) {
        // The search failed; the list did not. Every other transport reason
        // reads as a refusal; an unreachable node reads as offline.
        searchView = {
          query,
          status: isDisconnected(result.reason) ? "offline" : "failed",
          groups: kept,
          error: result.reason,
        };
        return searchView;
      }
      const page = Array.isArray(result.data) ? result.data : [];
      // An empty answer is `ready` with no groups, not `empty`: the screen
      // must be able to say "no matches" without saying "no conversations".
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
