import {
  useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore,
  type Dispatch, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode, type SetStateAction,
} from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import {
  ApiError, archiveTask, getAgentSession, getOnePager, isTerminal, listAgentSessionsPage, listProjects, listTasks, unarchiveTask,
  type AgentSession, type Project, type Task,
} from "../../api/client";
import { liveResources } from "../../api/liveResources";
import { usePendingResources, useTaskList } from "../../api/useLiveResources";
import { useSessionDeletion } from "../../hooks/useSessionDeletion";
import { useCoarsePointer } from "../../hooks/useMediaQuery";
import { useMachines } from "../../hooks/useMachines";
import { useLocale, useT } from "../../i18n/react";
import { settleArchiveBatch } from "../../lib/archiveBatch";
import type { Machine } from "../../lib/devices";
import { runGuardedNavigation } from "../../lib/leaveGuard";
import { draftEntryState, isPhoneLayout, listUrlFor, phonePush } from "../../lib/phoneNavigation";
import { rememberDeviceNewReturn, takeDeviceNewReturn } from "../../lib/placeReturn";
import { DRAFT_PATH, getDraftCwd, getDraftPrompt, setDraftCwd, setDraftMachine, subscribeDraft } from "../../lib/draftChat";
import { isImeKeyEvent } from "../../lib/ime";
import { EMPTY_PENDING, pendingCountsByTask, type PendingByTask } from "../../lib/pendingCounts";
import { projectInstructions } from "../../lib/projectInstructions";
import {
  archivedCwdFor, bucketKeyFor, filterProjectBuckets, groupProjectBucketsByDevice, isBucketCollapsed, isImportedBucket,
  phoneProjectBuckets, PINNED_BUCKET, pinnedRowDeviceName, UNASSIGNED_PROJECT, withPinnedBucket,
  type PhoneDeviceGroup, type PhoneProjectBucket, type PhoneProjectRecord, type PhoneSessionRow,
} from "../../lib/phoneSessionBuckets";
import {
  archiveProject, getArchivedProjects, getPinnedProjects, getProjectLastInteracted, getProjectSortMode,
  setProjectSortMode, subscribeProjectSidebar, toggleProjectPinned, touchProject, touchSession, unarchiveProject,
} from "../../lib/projectSidebar";
import { consumeRowReturn, rememberRowReturn, takeRowReturn } from "../../lib/rowReturn";
import { sortSessionBuckets } from "../../lib/sessionBucketOrder";
import { sessionFeedTasks } from "../../lib/sessionFeed";
import { readSessionFolds, setSessionFold } from "../../lib/sessionFolds";
import { resolveSessionListFolds, type SessionListFoldCandidate } from "../../lib/sessionListFolds";
import { sessionListParams } from "../../lib/sessionListParams";
import { rowSelectable, selectableTaskIds } from "../../lib/sessionSelection";
import { getViewedSessionIds, markSessionViewed, subscribeSessionViewed } from "../../lib/sessionViewed";
import { getPinnedTaskIds, setTaskPinned } from "../../lib/taskPins";
import { setLocalTaskTitle, useLocalTaskTitles } from "../../lib/taskTitles";
import { clearBucketOrder, getTaskOrder, setBucketOrder, type TaskOrder } from "../../lib/taskOrder";
import { mergeTaskTail } from "../../lib/taskTail";
import AgentSessionSheet, { type AgentSessionSheetClose } from "./AgentSessionSheet";
import ActionSheet from "../ui/ActionSheet";
import Button from "../ui/Button";
import InlineAlert from "../ui/InlineAlert";
import { SessionListSkeleton, SkeletonLine } from "../Skeleton";
import HighlightedText from "../HighlightedText";
import {
  IconAlert, IconArchive, IconChevronDown, IconFile, IconFilter, IconFolder, IconFolderOpen,
  IconMachine, IconMore, IconPencil, IconPin, IconPlus, IconRefresh, IconSessions,
} from "../icons";
import { MobileEmpty, MobileScreen } from "../mobile/MobileList";
import { normalizeScopeFilter, normalizeStatusFilter, type SessionScopeFilter, type SessionStatusFilter } from "../ui/SessionFilters";
import { useAppStore } from "../../store/appStore";
import ProjectRootsEditor from "./ProjectRootsEditor";
import ProjectSummaryEditor from "./ProjectSummaryEditor";
import SessionRow from "./SessionRow";
import SessionToolbar, { SessionSelectionBar } from "./SessionToolbar";

const LIST_STATE_KEYS = ["search", "status", "scope", "routine", "project"] as const;

/** The one conversation list, and the only screen a project's name opens. */
const LIST_PATH = "/sessions";

function listStateQuery(params: URLSearchParams, extra: Record<string, string> = {}): string {
  const next = new URLSearchParams();
  for (const key of LIST_STATE_KEYS) {
    const value = params.get(key);
    if (value) next.set(key, value);
  }
  for (const [key, value] of Object.entries(extra)) next.set(key, value);
  const text = next.toString();
  return text ? `?${text}` : "";
}

const ROWS_BEFORE_SHOW_ALL = 10;
const EMPTY_IDS: ReadonlySet<string> = new Set();
const SEARCH_DEBOUNCE_MS = 200;
const SHEET_ENTRY_RETURN_MS = 1000;

type SessionDrag = { bucketKey: string; key: string; ids: string[]; offsetY: number };

/** One project's work-instructions read, cached under the project id. */
type ProjectInstructionsEntry = { loaded: boolean; loading: boolean; failed: boolean; markdown: string };

/** The deep-linked imported session (`?agent=`), read once for this id. */
type AgentEntry = { id: string; session: AgentSession | null; failed: boolean };

type ProjectActionItem = {
  id: string;
  label: string;
  icon: ReactNode;
  onSelect: () => void;
  active?: boolean;
  disabled?: boolean;
  destructive?: boolean;
  desktop?: boolean;
  sheet?: boolean;
};

type BucketSharedProps = {
  machines: readonly Machine[];
  now: number;
  viewedIds: ReadonlySet<string>;
  onOpen: (row: PhoneSessionRow) => void;
  shell: "sidebar" | "page";
  coarse: boolean;
  activeTaskId: string | null;
  selectionMode: boolean;
  selectedIds: ReadonlySet<string>;
  onToggleSelect: (id: string) => void;
  onStartSelection: (row: PhoneSessionRow) => void;
  onExitSelection: () => void;
  swipeOpen: string | null;
  onSwipeOpenChange: (open: string | null) => void;
  pinnedIds: ReadonlySet<string>;
  onPin: (row: PhoneSessionRow) => void;
  onRename: (row: PhoneSessionRow, title: string) => void;
  onArchive: (row: PhoneSessionRow) => void;
  onDelete: (row: PhoneSessionRow) => void;
  onRestore: (row: PhoneSessionRow) => void;
  scope: SessionScopeFilter;
  query: string;
  canReorder: boolean;
  draggingKey: string | null;
  dragOffsetY: number;
  onDragStart: (bucketKey: string, key: string, ids: readonly string[]) => void;
  onDragMove: (clientY: number) => void;
  onDragEnd: (cancelled: boolean) => void;
  offline: boolean;
};

function findProjectByBucketKey(projects: readonly Project[], bucketKey: string): Project | null {
  return projects.find((project) => (project.roots ?? []).some((root) => bucketKeyFor(root) === bucketKey)) ?? null;
}

export default function SessionList({ shell, activeTaskId = null }: {
  shell: "sidebar" | "page";
  activeTaskId?: string | null;
}) {
  const tr = useT();
  const { locale } = useLocale();
  const pushToast = useAppStore((s) => s.pushToast);
  const reconnectGen = useAppStore((s) => s.reconnectGen);
  const wsStatus = useAppStore((s) => s.wsStatus);
  const { deleteOne, deleteMany } = useSessionDeletion();
  const navigate = useNavigate();
  const location = useLocation();
  const coarse = useCoarsePointer();
  const [params, setParams] = useSearchParams();
  const query = params.get("search") ?? "";
  const searching = query.trim() !== "";
  const status = normalizeStatusFilter(params.get("status"));
  const scope = normalizeScopeFilter(params.get("scope"));
  const routineId = (params.get("routine") ?? "").trim();
  const routineFilter = routineId !== "";
  const projectId = (params.get("project") ?? "").trim();
  const projectFilter = projectId !== "";
  const agentId = (params.get("agent") ?? "").trim();

  const [searchTerm, setSearchTerm] = useState(() => query.trim());
  const [returnRow, setReturnRow] = useState<string | null>(() => takeRowReturn());
  useEffect(() => {
    const next = query.trim();
    if (!next) {
      setSearchTerm("");
      return;
    }
    const timer = setTimeout(() => setSearchTerm(next), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [query]);

  const taskList = useTaskList(sessionListParams(searchTerm, status, false, routineId));
  const pending = usePendingResources();
  const pendingByTask = useMemo(() => pendingCountsByTask(pending.data), [pending.data]);
  const { machines, loading: machinesLoading, failed: machinesFailed } = useMachines();
  const [sessions, setSessions] = useState<AgentSession[]>([]);
  const sessionsRef = useRef<AgentSession[]>([]);
  sessionsRef.current = sessions;
  const [agentEntry, setAgentEntry] = useState<AgentEntry | null>(null);
  const [agentEntryAttempt, setAgentEntryAttempt] = useState(0);
  const dismissedAgent = useRef<string | null>(null);
  useEffect(() => {
    if (!agentId) {
      dismissedAgent.current = null;
      setAgentEntry(null);
      return;
    }
    if (dismissedAgent.current === agentId) return;
    const loaded = sessionsRef.current.find((item) => item.id === agentId);
    if (loaded) {
      setAgentEntry({ id: agentId, session: loaded, failed: false });
      return;
    }
    let cancelled = false;
    setAgentEntry({ id: agentId, session: null, failed: false });
    void getAgentSession(agentId).then(
      (found) => !cancelled && dismissedAgent.current !== agentId && setAgentEntry({ id: agentId, session: found, failed: false }),
      () => !cancelled && dismissedAgent.current !== agentId && setAgentEntry({ id: agentId, session: null, failed: true }),
    );
    return () => { cancelled = true; };
  }, [agentId, agentEntryAttempt]);
  const urlAgentEntry = agentEntry && agentEntry.id === agentId ? agentEntry : null;
  const urlAgentSession = urlAgentEntry?.session ?? null;
  const [olderTasks, setOlderTasks] = useState<Task[]>([]);
  const [olderArchivedTasks, setOlderArchivedTasks] = useState<Task[]>([]);
  const [olderSessions, setOlderSessions] = useState<AgentSession[]>([]);
  const [sessionCursor, setSessionCursor] = useState<string | undefined>(undefined);
  const sessionCursorRef = useRef<string | undefined>(undefined);
  const [taskMore, setTaskMore] = useState<boolean | null>(null);
  const [archiveMore, setArchiveMore] = useState<boolean | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [sessionsFailed, setSessionsFailed] = useState(false);
  const [sessionReload, setSessionReload] = useState(0);
  const requestGeneration = useRef(0);
  const firstPageInFlight = useRef<number | null>(null);
  const firstPageSeq = useRef(0);
  const [refreshing, setRefreshing] = useState(false);
  const olderToken = useRef(0);
  const [foldTick, setFoldTick] = useState(0);
  const folds = useMemo(() => readSessionFolds(), [foldTick]);
  const [viewTick, setViewTick] = useState(0);
  useEffect(() => subscribeSessionViewed(() => setViewTick((n) => n + 1)), []);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [openInstructions, setOpenInstructions] = useState<ReadonlySet<string>>(() => new Set());
  const [pinnedIds, setPinnedIds] = useState<ReadonlySet<string>>(() => new Set(getPinnedTaskIds()));
  const [localTitles, setLocalTitles] = useLocalTaskTitles();
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [deletingSelection, setDeletingSelection] = useState(false);
  const deletingSelectionRef = useRef(false);
  const [archivingSelection, setArchivingSelection] = useState(false);
  const archivingSelectionRef = useRef(false);
  const selectionBusy = deletingSelection || archivingSelection;
  const selectionEpoch = useRef(0);
  const selectionOriginId = useRef<string | null>(null);
  const focusRowAfterCommit = useRef<string | null>(null);
  const [swipeOpen, setSwipeOpen] = useState<string | null>(null);
  const [taskOrder, setTaskOrder] = useState<TaskOrder>(() => getTaskOrder());
  const [drag, setDrag] = useState<SessionDrag | null>(null);
  const dragRef = useRef<SessionDrag | null>(null);
  const dragOriginY = useRef<number | null>(null);
  const dragStartTop = useRef<number | null>(null);
  const [prefsTick, setPrefsTick] = useState(0);
  const [projects, setProjects] = useState<Project[]>([]);
  const [projectInstructions, setProjectInstructions] = useState<Record<string, ProjectInstructionsEntry>>({});
  const instructionsGeneration = useRef(new Map<string, number>());
  const [projectMenu, setProjectMenu] = useState<{ bucket: PhoneProjectBucket; archived: boolean; recordProjectId: string | null } | null>(null);
  const [summaryProjectId, setSummaryProjectId] = useState<string | null>(null);
  const [agentSheet, setAgentSheet] = useState<AgentSession | null>(null);
  const [rootsProjectId, setRootsProjectId] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => subscribeProjectSidebar(() => setPrefsTick((n) => n + 1)), []);
  useEffect(() => {
    selectionEpoch.current += 1;
    selectionOriginId.current = null;
    setSelectionMode(false);
    setSelectedIds(new Set());
  }, [query, status, scope, routineId]);

  useEffect(() => {
    const id = focusRowAfterCommit.current;
    if (!id) return;
    focusRowAfterCommit.current = null;
    rowElements().find((row) => row.dataset.sessionRow === id)?.focus();
  }, [selectionMode]);

  const draftPrompt = useSyncExternalStore(subscribeDraft, getDraftPrompt, () => "");
  const draftCwd = useSyncExternalStore(subscribeDraft, getDraftCwd, () => "");
  const draftActive = location.pathname === DRAFT_PATH;
  const hasDraft = Boolean(draftActive || draftPrompt.trim());

  useEffect(() => {
    let cancelled = false;
    let seq = 0;
    setSessionsFailed(false);
    const read = () => {
      const mine = ++seq;
      const firstPage = ++firstPageSeq.current;
      firstPageInFlight.current = firstPage;
      setRefreshing(true);
      requestGeneration.current += 1;
      olderToken.current += 1;
      setLoadingOlder(false);
      const finish = () => {
        if (firstPageSeq.current === firstPage) {
          firstPageInFlight.current = null;
          setRefreshing(false);
        }
      };
      const term = sessionListParams(searchTerm);
      listAgentSessionsPage({ limit: term.limit, q: term.q })
        .then((page) => {
          if (cancelled || mine !== seq) return;
          setSessions(page.items);
          sessionCursorRef.current = page.next_cursor;
          setSessionCursor(page.next_cursor);
          setOlderSessions([]);
          setSessionsFailed(false);
          finish();
        })
        .catch(() => {
          if (cancelled || mine !== seq) return;
          setSessionsFailed(true);
          finish();
        });
    };
    read();
    window.addEventListener("kin:agent-sessions-sync", read);
    window.addEventListener("kin:agent-sessions-changed", read);
    return () => {
      cancelled = true;
      window.removeEventListener("kin:agent-sessions-sync", read);
      window.removeEventListener("kin:agent-sessions-changed", read);
    };
  }, [searchTerm, reconnectGen, sessionReload]);

  useEffect(() => {
    let cancelled = false;
    listProjects("active").then((list) => !cancelled && setProjects(list)).catch(() => {});
    return () => { cancelled = true; };
  }, [reconnectGen]);

  useEffect(() => {
    requestGeneration.current += 1;
    setOlderTasks([]);
    setOlderArchivedTasks([]);
    setTaskMore(null);
    setArchiveMore(null);
  }, [searchTerm, status, routineId]);

  useEffect(() => {
    if (scope !== "archived") return;
    requestGeneration.current += 1;
    setOlderArchivedTasks([]);
    setArchiveMore(null);
  }, [scope]);

  const patchParams = (mutate: (next: URLSearchParams) => void) =>
    setParams((current) => {
      const next = new URLSearchParams(current);
      mutate(next);
      return next;
    }, { replace: true });

  const toggleSetKey = (setter: Dispatch<SetStateAction<ReadonlySet<string>>>, key: string) =>
    setter((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const openDraft = (machine: string, cwd: string, to: string, beforeNavigate?: () => void) =>
    runGuardedNavigation(() => {
      beforeNavigate?.();
      setDraftMachine(machine);
      setDraftCwd(cwd);
      phonePush(navigate, location, to, { state: draftEntryState(listUrlFor(location.search)) });
    });

  const selfDeviceId = (machines.find((machine) => machine.isSelf)?.id ?? "").trim();
  const bucketIsLocal = (bucket: PhoneProjectBucket): boolean =>
    !bucket.deviceId || (selfDeviceId !== "" && bucket.deviceId === selfDeviceId);
  const offline = wsStatus === "disconnected";
  const readProjectInstructions = useCallback((projectId: string) => {
    const generation = (instructionsGeneration.current.get(projectId) ?? 0) + 1;
    instructionsGeneration.current.set(projectId, generation);
    const patchEntry = (patch: Partial<ProjectInstructionsEntry>) =>
      setProjectInstructions((current) => {
        const cached = current[projectId];
        return {
          ...current,
          [projectId]: {
            loaded: cached?.loaded ?? false,
            markdown: cached?.markdown ?? "",
            loading: false,
            failed: false,
            ...patch,
          },
        };
      });
    patchEntry({ loading: true, failed: false });
    getOnePager(projectId)
      .then((onePager) => {
        if (instructionsGeneration.current.get(projectId) !== generation) return;
        patchEntry({ loaded: true, loading: false, failed: false, markdown: onePager.markdown });
      })
      .catch((error: unknown) => {
        if (instructionsGeneration.current.get(projectId) !== generation) return;
        if (error instanceof ApiError && error.status === 404) {
          patchEntry({ loaded: true, loading: false, failed: false, markdown: "" });
        } else {
          patchEntry({ loading: false, failed: true });
        }
      });
  }, []);
  const lastLoadedTasks = useRef<readonly Task[]>([]);
  useEffect(() => {
    if (taskList.loaded) lastLoadedTasks.current = taskList.data;
  }, [taskList.loaded, taskList.data]);
  const liveTasks = taskList.loaded ? taskList.data : lastLoadedTasks.current;
  const archivedList = useTaskList(sessionListParams(searchTerm, status, true, routineId), scope === "archived");
  const lastLoadedArchivedTasks = useRef<readonly Task[]>([]);
  useEffect(() => {
    if (archivedList.loaded && !archivedList.error) {
      lastLoadedArchivedTasks.current = archivedList.data;
    }
  }, [archivedList.loaded, archivedList.error, archivedList.data]);
  const archivedTasks =
    archivedList.loaded && !archivedList.error
      ? archivedList.data
      : lastLoadedArchivedTasks.current;
  const liveRows = useMemo(
    () => mergeTaskTail(liveTasks, olderTasks, (id) => liveResources.taskSnapshot(id)),
    [liveTasks, olderTasks],
  );
  const archivedRows = useMemo(
    () => mergeTaskTail(archivedTasks, olderArchivedTasks, (id) => liveResources.taskSnapshot(id)),
    [archivedTasks, olderArchivedTasks],
  );
  const tasks = useMemo(() => sessionFeedTasks(liveRows, archivedRows, scope, status, routineId), [liveRows, archivedRows, status, scope, routineId]);
  const allSessions = useMemo(() => {
    if (olderSessions.length === 0) return sessions;
    const seen = new Set(sessions.map((session) => session.id));
    return [...sessions, ...olderSessions.filter((session) => !seen.has(session.id))];
  }, [sessions, olderSessions]);
  const taskLimit = sessionListParams(searchTerm, status, false, routineId).limit;
  const archiveLimit = sessionListParams(searchTerm, status, true, routineId).limit;
  const hasMoreTasks = taskMore ?? (taskList.pageFull || liveTasks.length >= taskLimit);
  const hasMoreArchive =
    scope === "archived" &&
    (archiveMore ?? (archivedList.pageFull || archivedTasks.length >= archiveLimit));
  const hasMoreSessions = Boolean(sessionCursor) && !status && !routineFilter;

  const handledSelectionRef = useRef<string | null>(null);
  useEffect(() => {
    if (!activeTaskId) {
      handledSelectionRef.current = null;
      return;
    }
    const task = liveRows.find((row) => row.id === activeTaskId);
    if (!task) return;
    if (task.cwd) touchProject(task.cwd);
    if (handledSelectionRef.current === activeTaskId) return;
    touchSession(activeTaskId);
    if (isTerminal(task.status)) markSessionViewed(task.id);
    handledSelectionRef.current = activeTaskId;
  }, [activeTaskId, liveRows]);

  const archivedCwds = useMemo(() => getArchivedProjects(), [prefsTick]);
  const pinnedProjects = useMemo(() => getPinnedProjects(), [prefsTick]);
  const projectByCwd = useMemo(() => {
    const byKey = new Map<string, PhoneProjectRecord>();
    for (const project of projects) {
      const name = project.name.trim();
      if (!name) continue;
      const roots = (project.roots ?? []).filter((root) => bucketKeyFor(root) !== UNASSIGNED_PROJECT);
      if (roots.length === 0) continue;
      const record: PhoneProjectRecord = { id: project.id, name, roots };
      for (const root of roots) {
        const key = bucketKeyFor(root);
        if (!byKey.has(key)) byKey.set(key, record);
      }
    }
    return byKey;
  }, [projects]);
  const dragIds = drag?.ids;
  const dragBucketKey = drag?.bucketKey;
  const orders = useMemo(() => {
    if (scope !== "active") return undefined;
    return dragIds && dragBucketKey ? { ...taskOrder, [dragBucketKey]: dragIds } : taskOrder;
  }, [scope, taskOrder, dragIds, dragBucketKey]);
  const buckets = useMemo(
    () =>
      phoneProjectBuckets(
        tasks,
        status || routineFilter ? [] : allSessions,
        selfDeviceId,
        { untitled: tr("sessions.untitled"), noProject: tr("sessions.noProject"), imported: tr("sessions.importedLabel") },
        archivedCwds,
        scope,
        (cwd) => projectByCwd.get(bucketKeyFor(cwd)),
        orders,
        localTitles,
      ),
    [tasks, allSessions, status, routineFilter, scope, selfDeviceId, locale, archivedCwds, projectByCwd, orders, localTitles],
  );
  const canSeed = scope === "active" && !status && !routineFilter && taskList.loaded && !taskList.error;
  const seeded = useMemo(() => seedProjects(buckets, canSeed ? projects : [], archivedCwds, tr("sessions.noProject")), [buckets, projects, canSeed, archivedCwds, tr]);
  const filtered = useMemo(() => filterProjectBuckets(seeded, query), [seeded, query]);
  const projectRecord = useMemo(() => (projectFilter ? (projects.find((project) => project.id === projectId) ?? null) : null), [projectFilter, projectId, projects]);
  const projectBucketKeys = useMemo(() => {
    if (!projectFilter) return null;
    const keys = new Set<string>();
    for (const root of projectRecord?.roots ?? []) {
      const key = bucketKeyFor(root);
      if (key !== UNASSIGNED_PROJECT) keys.add(key);
    }
    return keys;
  }, [projectFilter, projectRecord]);
  const narrowed = useMemo(() => (projectBucketKeys ? filtered.filter((bucket) => projectBucketKeys.has(bucket.key)) : filtered), [filtered, projectBucketKeys]);
  const listed = useMemo(
    () => withPinnedBucket(narrowed, scope === "archived" ? EMPTY_IDS : pinnedIds, tr("sessions.pinned"), orders),
    [narrowed, pinnedIds, scope, tr, orders],
  );
  useEffect(() => {
    if (!returnRow) return;
    setReturnRow(consumeRowReturn(returnRow));
  }, [returnRow, listed]);
  const sortMode = useMemo(() => getProjectSortMode(), [prefsTick]);
  const { pinnedBucket, deviceGroups } = useMemo(() => {
    const pinned = listed.find((bucket) => bucket.key === PINNED_BUCKET);
    const includeEmptyDevices =
      shell === "page" && !searching && !status && !routineFilter && !projectFilter &&
      scope === "active" && taskList.loaded && !taskList.error && !(!status && sessionsFailed && listed.length === 0);
    const groups = groupProjectBucketsByDevice(listed.filter((bucket) => bucket.key !== PINNED_BUCKET), machines, selfDeviceId, {
      order: shell === "page" ? "activity" : "sidebar",
      includeEmptyDevices,
    }).map((group) => ({
      ...group,
      buckets: sortSessionBuckets(group.buckets, {
        sortMode,
        pinned: group.isSelf ? pinnedProjects : [],
        lastInteracted: group.isSelf ? getProjectLastInteracted() : {},
        archived: scope === "archived",
      }),
    }));
    return { pinnedBucket: pinned, deviceGroups: groups };
  }, [listed, machines, selfDeviceId, sortMode, pinnedProjects, prefsTick, scope, shell, searching, status, routineFilter, projectFilter, taskList.loaded, taskList.error, sessionsFailed]);
  const foldCandidates = useMemo(() => {
    const candidates: SessionListFoldCandidate[] = pinnedBucket
      ? [{ stateKey: pinnedBucket.key, imported: false, pinned: true, lastActivityAt: pinnedBucket.lastActivityAt }]
      : [];
    for (const group of deviceGroups) {
      for (const bucket of group.buckets) {
        candidates.push({ stateKey: `${group.id}::${bucket.key}`, imported: isImportedBucket(bucket.key), lastActivityAt: bucket.lastActivityAt });
      }
    }
    return candidates;
  }, [pinnedBucket, deviceGroups]);
  const resolvedFolds = useMemo(() => resolveSessionListFolds(foldCandidates, folds), [foldCandidates, folds]);
  const foldSets = useMemo(() => {
    const collapsed = new Set<string>();
    const openImported = new Set<string>();
    for (const [key, open] of Object.entries(resolvedFolds)) (open ? openImported : collapsed).add(key);
    return { collapsed, openImported };
  }, [resolvedFolds]);
  const selectableCount = selectableTaskIds(listed, scope).length;
  useEffect(() => {
    if (selectedIds.size === 0) return;
    const present = new Set(selectableTaskIds(listed, scope));
    const next = Array.from(selectedIds).filter((id) => present.has(id));
    if (next.length !== selectedIds.size) setSelectedIds(new Set(next));
  }, [listed, scope, selectedIds]);

  const archiveWaiting =
    scope === "archived" &&
    !archivedList.loaded &&
    !archivedList.error &&
    lastLoadedArchivedTasks.current.length === 0;
  const loading = (!taskList.loaded && tasks.length === 0) || machinesLoading || archiveWaiting;
  useEffect(() => {
    if (loading) return;
    const target = takeDeviceNewReturn();
    if (!target) return;
    Array.from(listRef.current?.querySelectorAll<HTMLElement>("[data-device-new]") ?? [])
      .find((node) => node.dataset.deviceNew === target)
      ?.focus();
  }, [loading, deviceGroups]);
  const now = Date.now();
  const viewedIds = useMemo(() => new Set(getViewedSessionIds()), [viewTick]);
  const canReorder = scope === "active" && !searching && !status && !routineFilter && !projectFilter && !selectionMode;
  const filtering = Boolean(status) || scope === "archived" || routineFilter || projectFilter;
  const projectPagesRemain = projectFilter && (hasMoreTasks || hasMoreArchive || hasMoreSessions);
  const pendingQuery = query.trim() !== searchTerm;
  const archiveFailed = scope === "archived" && Boolean(archivedList.error);
  const archiveProjectsFailed = scope === "archived" && !archiveFailed && Boolean(taskList.error);
  const loadFailed = (Boolean(taskList.error) || archiveFailed) && listed.length === 0;
  const importsFailed = !status && !routineFilter && !projectFilter && sessionsFailed;
  const importsFailedHard = importsFailed && !loading && listed.length === 0 && !loadFailed;
  const retryList = () => {
    void liveResources.refreshTaskList(sessionListParams(searchTerm, status, false, routineId));
    if (scope === "archived") void liveResources.refreshTaskList(sessionListParams(searchTerm, status, true, routineId));
    setSessionsFailed(false);
    setSessionReload((n) => n + 1);
  };
  const selectionAllPinned = selectedIds.size > 0 && Array.from(selectedIds).every((id) => pinnedIds.has(id));
  const emptyView = searching
    ? { icon: <IconSessions size={30} />, title: tr("sessions.searchEmpty", { query: query.trim() }), hint: undefined }
    : scope === "archived"
      ? { icon: <IconArchive size={30} />, title: tr("sessions.archiveEmpty"), hint: tr("sessions.archiveEmptyHint") }
      : filtering
        ? { icon: <IconFilter size={30} />, title: tr("sessions.filterEmpty"), hint: tr("sessions.filterEmptyHint") }
        : { icon: <IconSessions size={30} />, title: tr("sessions.empty"), hint: tr("sessions.emptyHint") };

  const setQuery = (next: string) =>
    patchParams((following) => (next ? following.set("search", next) : following.delete("search")));

  const changeFilter = (next: { status: SessionStatusFilter; scope: SessionScopeFilter }) =>
    patchParams((nextParams) => {
      if (next.status) nextParams.set("status", next.status);
      else nextParams.delete("status");
      if (next.scope === "archived") nextParams.set("scope", "archived");
      else nextParams.delete("scope");
    });

  const changeRoutineFilter = () => patchParams((next) => next.delete("routine"));
  const changeProjectFilter = () => patchParams((next) => next.delete("project"));
  const foldIsOpen = (stateKey: string, imported: boolean) => resolvedFolds[stateKey] ?? !imported;
  const toggleFold = (stateKey: string, imported: boolean) => {
    setSessionFold(stateKey, !foldIsOpen(stateKey, imported));
    setFoldTick((n) => n + 1);
  };

  const sharedBucketProps: BucketSharedProps = {
    machines,
    now,
    viewedIds,
    onOpen: openRow,
    shell,
    coarse,
    activeTaskId,
    selectionMode,
    selectedIds,
    onToggleSelect: toggleSelected,
    onStartSelection: enterSelection,
    onExitSelection: () => exitSelection(true),
    swipeOpen,
    onSwipeOpenChange: setSwipeOpen,
    pinnedIds,
    onPin: pinRow,
    onRename: renameRow,
    onArchive: archiveRow,
    onDelete: deleteRow,
    onRestore: restoreRow,
    scope,
    query,
    canReorder,
    draggingKey: drag?.key ?? null,
    dragOffsetY: drag?.offsetY ?? 0,
    onDragStart: startDrag,
    onDragMove: moveDrag,
    onDragEnd: endDrag,
    offline,
  };

  function projectActionsFor(bucket: PhoneProjectBucket, archived: boolean, recordProjectId: string | null): ProjectActionItem[] {
    const local = bucketIsLocal(bucket);
    const openable = local && recordProjectId !== null;
    const pinnedProject = pinnedProjects.some((cwd) => bucketKeyFor(cwd) === bucket.key);
    return [
      { id: "new-session", label: tr("nav.newSessionIn", { project: bucket.label }), icon: <IconPlus size={12} />, onSelect: () => newSessionIn(bucket), desktop: true, sheet: true },
      { id: "narrow-project", label: openable ? tr("nav.openCover") : tr("nav.openCoverLocalOnly"), icon: <IconFile size={12} />, disabled: !openable, onSelect: () => void openProject(bucket), desktop: true, sheet: openable },
      ...(recordProjectId
        ? [
            { id: "edit-summary", label: tr("nav.editSummary"), icon: <IconPencil size={12} />, onSelect: () => setSummaryProjectId(recordProjectId), desktop: true, sheet: true },
            { id: "edit-roots", label: tr("projects.rootsEdit"), icon: <IconFolderOpen size={12} />, onSelect: () => setRootsProjectId(recordProjectId), desktop: true, sheet: true },
          ]
        : []),
      ...(local && !archived
        ? [{ id: "pin", label: tr(pinnedProject ? "nav.unpinProject" : "nav.pinProject"), icon: <IconPin size={12} strokeWidth={pinnedProject ? 2.2 : 1.7} />, active: pinnedProject, onSelect: () => { if (bucket.cwd) toggleProjectPinned(bucket.cwd); }, desktop: true, sheet: true }]
        : []),
      ...(!archived && (taskOrder[bucket.key]?.length ?? 0) > 0
        ? [{ id: "restore-order", label: tr("nav.restoreTimeOrder"), icon: <IconRefresh size={12} />, onSelect: () => commitOrder(bucket.key, null), desktop: true, sheet: true }]
        : []),
      ...(local
        ? [{
            id: "archive", label: tr(archived ? "nav.unarchiveProject" : "nav.archiveProject"), icon: <IconArchive size={12} />, destructive: true,
            onSelect: () => {
              if (!bucket.cwd || !bucketIsLocal(bucket)) return;
              if (archived) unarchiveProjectRoots(bucket);
              else archiveProjectConfirmed(bucket);
            },
            desktop: !archived, sheet: true,
          }]
        : []),
    ];
  }

  function renderBucket(bucket: PhoneProjectBucket, stateKey: string) {
    const imported = isImportedBucket(bucket.key);
    const local = bucketIsLocal(bucket);
    const archived = scope === "archived";
    const instructionsProject = bucket.cwd && !imported && local ? findProjectByBucketKey(projects, bucket.key) : null;
    const draftQuery = listStateQuery(params, { cwd: bucket.cwd });
    const instructionsHref = instructionsProject
      ? `${DRAFT_PATH}${draftQuery}${draftQuery.includes("?") ? "&" : "?"}q=${encodeURIComponent(tr("projects.instructionsPrompt"))}`
      : null;
    return (
      <ProjectBucket
        key={stateKey}
        shared={sharedBucketProps}
        pendingByTask={pendingByTask}
        selectionLocked={selectionBusy}
        bucket={bucket}
        collapsed={isBucketCollapsed({
          imported,
          stateKey,
          searching,
          collapsed: foldSets.collapsed,
          openImported: foldSets.openImported,
        })}
        showAll={searching || expanded.has(stateKey)}
        canToggle={!searching}
        onToggle={() => toggleFold(stateKey, imported)}
        onToggleShowAll={() => toggleSetKey(setExpanded, stateKey)}
        archived={archived}
        local={local}
        hasStoredOrder={(taskOrder[bucket.key]?.length ?? 0) > 0}
        onRestoreOrder={() => commitOrder(bucket.key, null)}
        onRestoreProject={
          scope === "archived" &&
          bucketIsLocal(bucket) &&
          archivedCwdFor(bucket.key, archivedCwds)
            ? () => { if (archivedCwdFor(bucket.key, archivedCwds)) unarchiveProjectRoots(bucket); }
            : undefined
        }
        onOpenProject={() => void openProject(bucket)}
        actions={projectActionsFor(bucket, archived, instructionsProject?.id ?? null)}
        onProjectMenu={() => setProjectMenu({ bucket, archived, recordProjectId: instructionsProject?.id ?? null })}
        instructionsProjectId={instructionsProject?.id ?? null}
        instructions={instructionsProject ? projectInstructions[instructionsProject.id] : undefined}
        instructionsOpen={instructionsProject ? openInstructions.has(instructionsProject.id) : false}
        onToggleInstructions={() => instructionsProject && toggleSetKey(setOpenInstructions, instructionsProject.id)}
        instructionsHref={instructionsHref}
        onReadInstructions={readProjectInstructions}
        onEditInstructions={(event) => {
          if (!instructionsHref || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          openDraft("", bucket.cwd, instructionsHref);
        }}
      />
    );
  }

  function openRow(row: PhoneSessionRow) {
    runGuardedNavigation(() => {
      rememberRowReturn(row.task?.id ?? row.session!.id);
      if (!row.task) return setAgentSheet(row.session!);
      if (isTerminal(row.task.status)) markSessionViewed(row.task.id);
      phonePush(navigate, location, `/tasks/${encodeURIComponent(row.task.id)}${listStateQuery(params)}`);
    });
  }

  const clearAgentParam = () => patchParams((next) => next.delete("agent"));

  function closeAgentSheet(close?: AgentSessionSheetClose) {
    const urlAgent = (params.get("agent") ?? "").trim();
    setAgentSheet(null);
    if (!urlAgent) return;
    setAgentEntry(null);
    if (close?.reason === "attach" && !isPhoneLayout()) return;
    dismissedAgent.current = urlAgent;
    if (!(window.history.state as { kinSheet?: string } | null)?.kinSheet) return clearAgentParam();
    const clear = () => {
      window.removeEventListener("popstate", clear);
      window.clearTimeout(timer);
      clearAgentParam();
    };
    const timer = window.setTimeout(clear, SHEET_ENTRY_RETURN_MS);
    window.addEventListener("popstate", clear);
  }

  const retryAgentEntry = () => {
    dismissedAgent.current = null;
    setAgentEntryAttempt((n) => n + 1);
  };

  function enterSelection(row: PhoneSessionRow) {
    if (!rowSelectable(row, scope)) return;
    selectionOriginId.current = row.task!.id;
    focusRowAfterCommit.current = row.task!.id;
    setSelectionMode(true);
    setSelectedIds(new Set([row.task!.id]));
    setSwipeOpen(null);
  }

  function toggleSelected(id: string) {
    toggleSetKey(setSelectedIds, id);
  }

  function selectAll() {
    setSelectedIds((current) => {
      const all = new Set(selectableTaskIds(listed, scope));
      return current.size === all.size && all.size > 0 ? new Set() : all;
    });
  }

  function exitSelection(restoreFocus = false) {
    const origin = selectionOriginId.current;
    selectionOriginId.current = null;
    selectionEpoch.current += 1;
    setSelectionMode(false);
    setSelectedIds(new Set());
    if (restoreFocus) focusRowAfterCommit.current = origin;
  }

  function pinSelected() {
    const ids = Array.from(selectedIds);
    const allPinned = ids.length > 0 && ids.every((id) => pinnedIds.has(id));
    let next = pinnedIds;
    for (const id of ids) next = new Set(setTaskPinned(id, !allPinned));
    setPinnedIds(next);
    exitSelection();
  }

  async function moveSelected(archived: boolean) {
    if (archivingSelectionRef.current) return;
    archivingSelectionRef.current = true;
    setArchivingSelection(true);
    const epoch = selectionEpoch.current;
    const ids = Array.from(selectedIds);
    try {
      const results = await Promise.allSettled(ids.map((id) => (archived ? archiveTask(id) : unarchiveTask(id))));
      const outcome = settleArchiveBatch(ids, results);
      for (const moved of outcome.moved) liveResources.applyMessage({ kind: "task_update", data: moved });
      if (selectionEpoch.current !== epoch) return;
      if (outcome.failed.length > 0) {
        setSelectedIds(new Set(outcome.failed));
        pushToast(tr(archived ? "sessions.archiveFailedCount" : "sessions.restoreFailedCount", { count: String(outcome.failed.length) }), "error");
        return;
      }
      exitSelection();
    } finally {
      archivingSelectionRef.current = false;
      setArchivingSelection(false);
    }
  }

  const archiveSelected = () => void moveSelected(true);
  const restoreSelected = () => void moveSelected(false);

  function pinRow(row: PhoneSessionRow) {
    if (!row.task) return;
    setPinnedIds(new Set(setTaskPinned(row.task.id, !pinnedIds.has(row.task.id))));
    setSwipeOpen(null);
  }

  function renameRow(row: PhoneSessionRow, title: string) {
    if (!row.task) return;
    setLocalTitles(setLocalTaskTitle(row.task.id, title));
    setSwipeOpen(null);
  }

  async function archiveRow(row: PhoneSessionRow) {
    if (!row.task) return;
    const id = row.task.id;
    setSwipeOpen(null);
    try {
      const archived = await archiveTask(id);
      liveResources.applyMessage({ kind: "task_update", data: archived });
    } catch (err) {
      pushToast(err instanceof Error && err.message ? err.message : tr("sessions.archiveFailed"), "error");
    }
  }

  async function restoreRow(row: PhoneSessionRow) {
    if (!row.task) return;
    const id = row.task.id;
    setSwipeOpen(null);
    try {
      const live = await unarchiveTask(id);
      liveResources.applyMessage({ kind: "task_update", data: live });
    } catch (err) {
      pushToast(err instanceof Error && err.message ? err.message : tr("sessions.restoreFailed"), "error");
    }
  }

  async function deleteRow(row: PhoneSessionRow) {
    if (!row.task) return;
    const id = row.task.id;
    setSwipeOpen(null);
    if (await deleteOne({ id, title: row.title })) {
      forgetPins([id]);
      if (activeTaskId === id) navigate("/");
    }
  }

  function forgetPins(ids: readonly string[]) {
    const current = new Set(getPinnedTaskIds());
    const pinned = ids.filter((id) => current.has(id));
    if (pinned.length === 0) return;
    let next: ReadonlySet<string> = current;
    for (const id of pinned) next = new Set(setTaskPinned(id, false));
    setPinnedIds(next);
  }

  async function deleteSelected() {
    if (deletingSelectionRef.current) return;
    deletingSelectionRef.current = true;
    setDeletingSelection(true);
    const epoch = selectionEpoch.current;
    const ids = Array.from(selectedIds);
    try {
      const outcome = await deleteMany(ids);
      if (outcome === null) return;
      forgetPins(ids.filter((id) => !outcome.failed.includes(id)));
      if (activeTaskId && ids.includes(activeTaskId) && !outcome.failed.includes(activeTaskId)) navigate("/");
      if (selectionEpoch.current !== epoch) return;
      if (outcome.failed.length > 0) return setSelectedIds(new Set(outcome.failed));
      exitSelection();
    } finally {
      deletingSelectionRef.current = false;
      setDeletingSelection(false);
    }
  }

  async function loadOlder() {
    if (loadingOlder || firstPageInFlight.current !== null) return;
    const generation = requestGeneration.current;
    const token = ++olderToken.current;
    setLoadingOlder(true);
    try {
      if (hasMoreTasks) {
        const oldest = liveRows[liveRows.length - 1]?.id;
        if (oldest) {
          const page = await listTasks({
            ...sessionListParams(searchTerm, status, false, routineId),
            before: oldest,
          });
          if (requestGeneration.current !== generation) return;
          setOlderTasks((current) => [...current, ...page]);
          setTaskMore(page.length >= taskLimit);
        } else setTaskMore(false);
      }
      if (hasMoreArchive) {
        const oldest = archivedRows[archivedRows.length - 1]?.id;
        if (oldest) {
          const page = await listTasks({
            ...sessionListParams(searchTerm, status, true, routineId),
            before: oldest,
          });
          if (requestGeneration.current !== generation) return;
          setOlderArchivedTasks((current) => [...current, ...page]);
          setArchiveMore(page.length >= archiveLimit);
        } else setArchiveMore(false);
      }
      if (sessionCursorRef.current && !status && !routineFilter) {
        const cursor = sessionCursorRef.current;
        const term = sessionListParams(searchTerm);
        const page = await listAgentSessionsPage({ limit: term.limit, q: term.q, before: cursor });
        if (requestGeneration.current !== generation) return;
        if (sessionCursorRef.current !== cursor) return;
        sessionCursorRef.current = page.next_cursor;
        setSessionCursor(page.next_cursor);
        setOlderSessions((current) => [...current, ...page.items]);
      }
    } catch {
      // Keep what is on screen and leave the button in place.
    } finally {
      if (olderToken.current === token) setLoadingOlder(false);
    }
  }

  function openProject(bucket: PhoneProjectBucket) {
    if (!bucket.cwd || !bucketIsLocal(bucket)) return;
    const known = findProjectByBucketKey(projects, bucket.key);
    if (!known) return;
    runGuardedNavigation(() => navigate(`${LIST_PATH}${listStateQuery(params, { project: known.id })}`, { replace: true }));
  }

  function archiveProjectConfirmed(bucket: PhoneProjectBucket) {
    if (!bucket.cwd || !bucketIsLocal(bucket) || !window.confirm(tr("nav.archiveConfirm", { project: bucket.label }))) return;
    for (const root of bucketRoots(bucket)) archiveProject(root);
  }

  function newSessionIn(bucket: PhoneProjectBucket) {
    if (!bucket.cwd) return;
    const local = bucketIsLocal(bucket);
    const to = `${DRAFT_PATH}${listStateQuery(params, { cwd: bucket.cwd })}`;
    openDraft(local ? "" : (bucket.deviceId ?? "").trim(), bucket.cwd, to, () => {
      if (!local) return;
      touchProject(bucket.cwd);
      if (scope === "archived") unarchiveProjectRoots(bucket);
    });
  }

  function newSessionOnDevice(group: PhoneDeviceGroup) {
    if (!group.online) return;
    let recent: PhoneProjectBucket | null = null;
    for (const bucket of group.buckets) {
      if (bucket.cwd && (!recent || bucket.lastActivityAt > recent.lastActivityAt)) recent = bucket;
    }
    const machine =
      machines.find((candidate) => candidate.id === group.id) ??
      (group.isSelf ? machines.find((candidate) => candidate.isSelf) : undefined);
    const cwd = recent?.cwd || machine?.roots[0] || "";
    openDraft(
      group.isSelf ? "" : group.id.trim(),
      cwd,
      `${DRAFT_PATH}${listStateQuery(params, cwd ? { cwd } : {})}`,
      () => rememberDeviceNewReturn(group.id || "__self__"),
    );
  }

  function commitOrder(bucketKey: string, ids: string[] | null) {
    if (ids) setBucketOrder(bucketKey, ids);
    else clearBucketOrder(bucketKey);
    setTaskOrder(getTaskOrder());
  }

  const rowElements = () => Array.from(listRef.current?.querySelectorAll<HTMLElement>("[data-session-row]") ?? []);
  const rowByKey = (key: string) => rowElements().find((el) => el.dataset.sessionRow === key);
  const rowTop = (key: string): number | null => rowByKey(key)?.getBoundingClientRect().top ?? null;

  function updateDrag(next: SessionDrag | null) {
    dragRef.current = next;
    setDrag(next);
  }

  function startDrag(bucketKey: string, key: string, ids: readonly string[]) {
    if (dragRef.current || !canReorder) return;
    dragOriginY.current = null;
    dragStartTop.current = rowTop(key);
    setSwipeOpen(null);
    updateDrag({ bucketKey, key, ids: [...ids], offsetY: 0 });
  }

  function rowMidpoints(ids: readonly string[]): { id: string; mid: number; height: number }[] {
    const wanted = new Set(ids);
    const out: { id: string; mid: number; height: number }[] = [];
    for (const element of rowElements()) {
      const id = element.dataset.sessionRow;
      if (!id || !wanted.has(id)) continue;
      const rect = element.getBoundingClientRect();
      out.push({ id, mid: rect.top + rect.height / 2, height: rect.height });
    }
    return out.sort((a, b) => a.mid - b.mid);
  }

  function moveDrag(clientY: number) {
    const current = dragRef.current;
    if (!current) return;
    if (dragOriginY.current === null) dragOriginY.current = clientY;
    const remaining = current.ids.filter((id) => id !== current.key);
    const rows = rowMidpoints(remaining);
    let at = 0;
    while (at < rows.length && clientY > rows[at]!.mid) at += 1;
    const ids = [...remaining.slice(0, at), current.key, ...remaining.slice(at)];
    const from = current.ids.indexOf(current.key);
    const jumped = from < at ? rows.slice(from, at) : rows.slice(at, from);
    const shift = jumped.reduce((sum, row) => sum + row.height, 0) * (at < from ? -1 : 1);
    const startTop = dragStartTop.current ?? 0;
    const drawnTop = rowTop(current.key);
    const slotTop = (drawnTop === null ? startTop : drawnTop - current.offsetY) + shift;
    updateDrag({ ...current, ids, offsetY: startTop + clientY - dragOriginY.current - slotTop });
  }

  function endDrag(cancelled: boolean) {
    const current = dragRef.current;
    updateDrag(null);
    dragOriginY.current = null;
    dragStartTop.current = null;
    if (current && !cancelled) commitOrder(current.bucketKey, current.ids);
  }

  function moveFocusedRow(step: -1 | 1) {
    const key = (document.activeElement as HTMLElement | null)?.dataset.sessionRow;
    if (!key) return;
    const bucket = listed.find((candidate) => candidate.rows.some((row) => row.key === key));
    if (!bucket) return;
    const ids = bucket.rows.map((row) => row.key);
    const from = ids.indexOf(key);
    const rendered = rowElements();
    const at = rendered.indexOf(document.activeElement as HTMLElement);
    const neighbour = at < 0 ? undefined : rendered[at + step];
    const to = neighbour ? ids.indexOf(neighbour.dataset.sessionRow ?? "") : -1;
    if (from < 0 || to < 0) return;
    ids.splice(from, 1);
    ids.splice(to, 0, key);
    commitOrder(bucket.key, ids);
    requestAnimationFrame(() => rowByKey(key)?.focus());
  }

  function onSearchKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (isImeKeyEvent(event.nativeEvent)) return;
    if (event.key === "Escape") {
      event.preventDefault();
      setQuery("");
      event.currentTarget.blur();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const rows = rowElements();
    if (rows.length === 0) return;
    event.preventDefault();
    (event.key === "ArrowDown" ? rows[0] : rows[rows.length - 1])?.focus();
  }

  function onListKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.defaultPrevented || isImeKeyEvent(event.nativeEvent)) return;
    if (event.key === "Escape") {
      if (!selectionMode) return;
      event.preventDefault();
      return exitSelection(true);
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const rows = rowElements();
    const at = rows.indexOf(document.activeElement as HTMLElement);
    if (at === -1) return;
    event.preventDefault();
    if (event.altKey && canReorder) return moveFocusedRow(event.key === "ArrowDown" ? 1 : -1);
    rows[event.key === "ArrowDown" ? Math.min(at + 1, rows.length - 1) : Math.max(at - 1, 0)]?.focus();
  }

  const toolbar = (
    <SessionToolbar
      search={shell === "sidebar"}
      query={query}
      pendingQuery={pendingQuery}
      searchRef={searchRef}
      onQueryChange={setQuery}
      onSearchKeyDown={onSearchKeyDown}
      status={status}
      scope={scope}
      sortMode={sortMode}
      onFilterChange={changeFilter}
      routineFilter={routineFilter}
      onClearRoutine={changeRoutineFilter}
      projectFilter={projectFilter ? projectRecord?.name.trim() || projectId : ""}
      onClearProject={changeProjectFilter}
      onSortChange={(mode) => {
        setProjectSortMode(mode);
        setPrefsTick((n) => n + 1);
      }}
    />
  );

  const emptyCard = loadFailed
    ? { icon: <IconAlert size={30} />, title: tr("sessions.loadError"), hint: tr("sessions.loadErrorHint"), action: <Button onClick={retryList}>{tr("common.retry")}</Button> }
    : importsFailedHard
      ? { icon: <IconAlert size={30} />, title: tr("sessions.agentSessionsLoadError"), hint: tr("sessions.agentSessionsLoadErrorHint"), action: <Button onClick={retryList}>{tr("common.retry")}</Button> }
      : !(pendingQuery && listed.length === 0) && !projectPagesRemain && listed.length === 0
        ? emptyView
        : null;

  const body = (
    <div ref={listRef} onKeyDown={onListKeyDown}>
      {urlAgentEntry?.failed && (
        <InlineAlert className="mx-4 mt-2">
          <div className="flex flex-wrap items-center gap-2">
            <span>{tr("sessions.agentEntryFailed")}</span>
            <Button variant="secondary" onClick={retryAgentEntry}>{tr("agentSession.historyRetry")}</Button>
          </div>
        </InlineAlert>
      )}
      {loading && <SessionListSkeleton shell={shell} label={tr("sessions.loading")} />}
      {!loading && pendingQuery && listed.length === 0 && !loadFailed && (
        <p className="px-4 py-10 text-center text-strong text-kin-muted">{tr("sessions.searching")}</p>
      )}
      {!loading && emptyCard && (
        <MobileEmpty icon={emptyCard.icon} title={emptyCard.title} hint={emptyCard.hint} action={"action" in emptyCard ? emptyCard.action : undefined} />
      )}
      {selectionMode && (
        <SessionSelectionBar
          selectedCount={selectedIds.size}
          selectableCount={selectableCount}
          selectionBusy={selectionBusy}
          deletingSelection={deletingSelection}
          scope={scope}
          allPinned={selectionAllPinned}
          onSelectAll={selectAll}
          onPin={pinSelected}
          onArchiveOrRestore={scope === "archived" ? restoreSelected : archiveSelected}
          onDelete={deleteSelected}
          onExit={() => exitSelection(true)}
        />
      )}
      {!loading && hasDraft && (
        <DraftRow
          active={draftActive}
          label={tr("nav.draftChat")}
          detail={draftPrompt.trim() || draftCwd}
          onClick={() => runGuardedNavigation(() => phonePush(navigate, location, DRAFT_PATH, { state: draftEntryState(listUrlFor(location.search)) }))}
        />
      )}
      {!loading && pinnedBucket && renderBucket(pinnedBucket, pinnedBucket.key)}
      {!loading && deviceGroups.map((group) => (
        <DeviceSection
          key={group.id || "__self__"}
          group={group}
          label={group.isSelf ? tr("nav.thisMachine") : group.label}
          shell={shell}
          renderBucket={renderBucket}
          onNewChat={shell === "page" && !machinesFailed ? () => newSessionOnDevice(group) : undefined}
        />
      ))}
      {!loading && (hasMoreTasks || hasMoreArchive || hasMoreSessions) && (
        <Button variant="quiet" onClick={loadOlder} disabled={loadingOlder || refreshing} className="kin-row-press flex w-full items-center justify-center px-4 py-2 text-body font-medium text-kin-muted!">
          {tr(loadingOlder ? "sessions.loadingOlder" : "sessions.loadOlder")}
        </Button>
      )}
      {!loading && (archiveFailed || archiveProjectsFailed) && listed.length > 0 && (
        <p className="px-4 py-6 text-center text-body text-kin-muted">
          {tr(archiveFailed ? "sessions.archiveLoadFailed" : "sessions.archiveProjectsLoadFailed")}
        </p>
      )}
      {!loading && importsFailed && listed.length > 0 && (
        <div className="flex flex-col items-center gap-2 px-4 py-6 text-center">
          <p className="text-body text-kin-muted">{tr("sessions.agentSessionsFailed")}</p>
          <Button variant="secondary" onClick={retryList}>{tr("common.retry")}</Button>
        </div>
      )}
    </div>
  );

  const sheets = (
    <>
      <ActionSheet
        open={projectMenu !== null}
        onClose={() => setProjectMenu(null)}
        title={projectMenu?.bucket.label}
        anyWidth={coarse}
        rows={projectMenu
          ? projectActionsFor(projectMenu.bucket, projectMenu.archived, projectMenu.recordProjectId)
              .filter((action) => action.sheet)
              .map(({ id, label, destructive, onSelect }) => ({ id, label, destructive, onSelect }))
          : []}
      />
      <ProjectSummaryEditor open={summaryProjectId !== null} projectId={summaryProjectId} offline={offline} onClose={() => setSummaryProjectId(null)} />
      <AgentSessionSheet open={agentSheet !== null || urlAgentSession !== null} session={agentSheet ?? urlAgentSession} offline={offline} onClose={closeAgentSheet} />
      <ProjectRootsEditor
        open={rootsProjectId !== null}
        project={projects.find((project) => project.id === rootsProjectId) ?? null}
        offline={offline}
        machines={machines}
        machinesLoading={machinesLoading}
        onProjectChange={(updated) => setProjects((current) => current.map((project) => (project.id === updated.id ? updated : project)))}
        onClose={() => setRootsProjectId(null)}
      />
    </>
  );

  if (shell === "sidebar") {
    return (
      <>
        {toolbar}
        <div className="min-h-0 flex-1 overflow-y-auto px-1 pb-2">{body}</div>
        {sheets}
      </>
    );
  }

  return (
    <MobileScreen scrollKey="kin.listScroll" scrollWhen={loading ? -1 : listed.reduce((n, bucket) => n + bucket.rows.length, 0)} className="mx-auto w-full max-w-2xl">
      {toolbar}
      {body}
      <div className="h-20" aria-hidden />
      {sheets}
    </MobileScreen>
  );
}

function seedProjects(
  buckets: readonly PhoneProjectBucket[],
  projects: readonly Project[],
  archivedCwds: readonly string[],
  noProject: string,
): PhoneProjectBucket[] {
  const archived = new Set(archivedCwds.map((cwd) => bucketKeyFor(cwd)));
  const seen = new Set(buckets.map((bucket) => bucket.key));
  const extra: PhoneProjectBucket[] = [];
  for (const project of projects) {
    const roots: string[] = [];
    const rootKeys = new Set<string>();
    for (const root of project.roots ?? []) {
      const rootKey = bucketKeyFor(root);
      if (rootKey === UNASSIGNED_PROJECT || rootKeys.has(rootKey)) continue;
      rootKeys.add(rootKey);
      roots.push(root);
    }
    const primary = roots[0];
    if (primary === undefined) continue;
    const key = bucketKeyFor(primary);
    if (archived.has(key) || seen.has(key)) continue;
    seen.add(key);
    extra.push({
      key,
      label: project.name.trim() || tailOf(primary) || noProject,
      cwd: primary,
      roots,
      rows: [],
      lastActivityAt: project.last_active_at ?? 0,
      createdAt: project.created_at ?? 0,
      hasActiveTask: false,
    });
  }
  return [...buckets, ...extra];
}

/** Every root a heading stands for; a folder bucket is its own one root. */
function bucketRoots(bucket: PhoneProjectBucket): string[] {
  if (bucket.roots && bucket.roots.length > 0) return bucket.roots;
  return bucket.cwd ? [bucket.cwd] : [];
}

function unarchiveProjectRoots(bucket: PhoneProjectBucket): void {
  for (const cwd of bucketRoots(bucket)) {
    unarchiveProject(cwd);
  }
}

function tailOf(cwd: string): string {
  return cwd.replace(/\\/g, "/").split("/").filter(Boolean).pop() ?? "";
}

function DeviceSection({ group, label, shell, renderBucket, onNewChat }: {
  group: PhoneDeviceGroup;
  label: string;
  shell: "sidebar" | "page";
  renderBucket: (bucket: PhoneProjectBucket, stateKey: string) => ReactNode;
  onNewChat?: () => void;
}) {
  const tr = useT();
  const sidebar = shell === "sidebar";
  const offlineReasonId = useId();
  return (
    <section aria-label={label}>
      <div className={`flex items-center gap-1.5 pb-0.5 pt-3 ${sidebar ? "px-2" : "px-4"}`}>
        <IconMachine size={14} className="flex-none text-kin-muted" />
        <span
          className={`h-1.5 w-1.5 flex-none rounded-full ${group.online ? "bg-kin-green" : "bg-kin-muted/40"}`}
          title={tr(group.online ? "nav.machineOnline" : "nav.machineOffline")}
          aria-hidden
        />
        <h2 className={`min-w-0 flex-1 truncate ${sidebar ? "text-body font-semibold text-kin-secondary" : "text-caption font-semibold uppercase tracking-label text-kin-muted"}`}>
          {label}
          <span className="sr-only">{` · ${tr(group.online ? "nav.machineOnline" : "nav.machineOffline")}`}</span>
        </h2>
        <span className="flex-none text-caption tabular-nums text-kin-muted">{group.count}</span>
        {onNewChat ? (
          <Button
            variant="quiet"
            data-device-new={group.id || "__self__"}
            aria-label={tr("sessions.newChatOnDevice", { device: label })}
            aria-disabled={group.online ? undefined : true}
            aria-describedby={group.online ? undefined : offlineReasonId}
            onClick={() => group.online && onNewChat()}
            className={`-my-1 h-11 w-11 flex-none items-center justify-center rounded-full p-0 text-kin-muted! ${!group.online ? "cursor-not-allowed opacity-40 hover:bg-transparent!" : ""}`}
          >
            <IconPlus size={16} strokeWidth={2} />
          </Button>
        ) : null}
      </div>
      {onNewChat && !group.online ? <p id={offlineReasonId} className="px-4 pb-1 text-caption text-kin-muted">{tr("sessions.deviceOfflineNewChat")}</p> : null}
      {group.buckets.length === 0 ? (
        <p className="px-4 pb-1 text-body text-kin-muted">{tr("sessions.deviceEmpty")}</p>
      ) : (
        <div data-sidebar-indent={sidebar ? "project" : undefined} className={sidebar ? "pl-4" : undefined}>
          {group.buckets.map((bucket) => renderBucket(bucket, `${group.id}::${bucket.key}`))}
        </div>
      )}
    </section>
  );
}

function DraftRow({ active, label, detail, onClick }: { active: boolean; label: string; detail: string; onClick: () => void }) {
  return (
    /* eslint-disable-next-line kin/no-raw-button -- full-width navigation row */
    <button type="button" onClick={onClick} className={`kin-row-press flex min-h-11 w-full items-center gap-2.5 px-4 py-2.5 text-left ${active ? "bg-[var(--kin-fill)]" : ""}`}>
      <span className="flex w-2 flex-none justify-center"><span className="h-1.5 w-1.5 rounded-full bg-kin-blue" aria-hidden /></span>
      <span className="min-w-0 flex-1 truncate text-subtitle font-medium leading-ui text-kin-text">{label}</span>
      {detail ? <span className="max-w-[9rem] flex-none truncate text-caption text-kin-muted">{detail}</span> : null}
    </button>
  );
}

function ProjectInstructionsRow({
  projectName, loaded, loading, loadError, markdown, offline, expanded, onToggle, launcherHref, onLauncherClick, onRetry,
}: {
  projectName: string; loaded: boolean; loading: boolean; loadError: string | null; markdown: string;
  offline: boolean; expanded: boolean; onToggle: () => void; launcherHref: string | null;
  onLauncherClick: (event: ReactMouseEvent<HTMLAnchorElement>) => void; onRetry: () => void;
}) {
  const tr = useT();
  const bodyId = useId();
  const { text, truncated } = projectInstructions(markdown);
  const disabled = offline || launcherHref === null;
  const launcherLabel = tr(text ? "projects.instructionsAsk" : "projects.instructionsWrite");
  const caption = [offline && text ? tr("projects.instructionsOffline") : "", truncated ? tr("projects.instructionsTruncated") : ""].filter(Boolean).join(" · ");
  return (
    <div role="region" aria-label={`${tr("projects.instructionsTitle")} · ${projectName}`} className="rounded-lg bg-kin-panel px-3">
      <div className="flex min-h-11 items-center justify-between gap-2">
        <Button variant="quiet" aria-expanded={expanded} aria-controls={bodyId} onClick={onToggle} className="-my-1 min-h-11 gap-1 px-0 text-caption font-medium uppercase tracking-label text-kin-secondary! hover:bg-transparent!">
          <span className="inline-flex items-center gap-1 whitespace-nowrap">
            <IconChevronDown size={12} strokeWidth={2.25} className={`shrink-0 transition-transform ${expanded ? "" : "-rotate-90"}`} />
            {tr("projects.instructionsTitle")}
          </span>
        </Button>
        {loadError && !expanded ? <span className="min-w-0 flex-1 truncate text-right text-caption text-kin-muted">{loadError}</span> : null}
        {expanded && loaded && !loadError ? (
          disabled ? <span className="flex-none text-caption text-kin-muted">{launcherLabel}</span> : (
            <a href={launcherHref} onClick={onLauncherClick} className="inline-flex min-h-11 flex-none items-center gap-1 text-caption text-kin-secondary hover:text-kin-text">
              {launcherLabel}<span aria-hidden>→</span>
            </a>
          )
        ) : null}
      </div>
      {expanded ? (
        <div id={bodyId} className="pb-2">
          {loadError ? (
            <InlineAlert>
              <p>{loadError}</p>
              <Button variant="secondary" onClick={onRetry} className="mt-2 text-strong">{tr("common.retry")}</Button>
            </InlineAlert>
          ) : !loaded ? (loading ? <SkeletonLine /> : null) : (
            <>
              <p className={text ? "whitespace-pre-wrap text-caption leading-prose text-kin-text" : "text-caption text-kin-muted"}>
                {text || tr("projects.instructionsEmpty")}
              </p>
              {caption ? <p className="mt-1 text-caption text-kin-muted">{caption}</p> : null}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

type ProjectBucketProps = {
  shared: BucketSharedProps;
  pendingByTask: PendingByTask;
  selectionLocked: boolean;
  bucket: PhoneProjectBucket;
  collapsed: boolean;
  showAll: boolean;
  canToggle: boolean;
  onToggle: () => void;
  onToggleShowAll: () => void;
  archived: boolean;
  local: boolean;
  hasStoredOrder: boolean;
  onRestoreOrder: () => void;
  onRestoreProject?: () => void;
  onOpenProject: () => void;
  actions: ProjectActionItem[];
  onProjectMenu: () => void;
  instructionsProjectId: string | null;
  instructions?: ProjectInstructionsEntry;
  instructionsOpen: boolean;
  onToggleInstructions: () => void;
  instructionsHref: string | null;
  onReadInstructions: (projectId: string) => void;
  onEditInstructions: (event: ReactMouseEvent<HTMLAnchorElement>) => void;
};

function ProjectBucket(props: ProjectBucketProps) {
  const {
    shared, pendingByTask, selectionLocked, bucket, collapsed, showAll, canToggle, onToggle,
    onToggleShowAll, archived, local, hasStoredOrder, onRestoreOrder, onRestoreProject,
    onOpenProject, actions, onProjectMenu, instructionsProjectId, instructions,
    instructionsOpen, onToggleInstructions, instructionsHref, onReadInstructions, onEditInstructions,
  } = props;
  const {
    machines, now, viewedIds, onOpen, shell, coarse, activeTaskId, selectionMode, selectedIds,
    onToggleSelect, onStartSelection, onExitSelection, swipeOpen, onSwipeOpenChange, pinnedIds,
    onPin, onRename, onArchive, onDelete, onRestore, scope, query, canReorder, draggingKey,
    dragOffsetY, onDragStart, onDragMove, onDragEnd, offline,
  } = shared;
  const tr = useT();
  const headingRef = useRef<HTMLButtonElement | null>(null);
  const restoreOrder = () => {
    onRestoreOrder();
    window.requestAnimationFrame(() => headingRef.current?.focus());
  };
  const rows = showAll ? bucket.rows : bucket.rows.slice(0, ROWS_BEFORE_SHOW_ALL);
  const hidden = bucket.rows.length - rows.length;
  const showAllLabel = hidden > 0 ? tr("sessions.showAll", { count: String(bucket.rows.length) }) : tr("sessions.showLess");
  const imported = isImportedBucket(bucket.key);
  const realProject = Boolean(bucket.cwd) && !imported;
  const openable = realProject && local && instructionsProjectId !== null;
  const heading = imported ? tr("sessions.imported", { count: String(bucket.rows.length) }) : bucket.label;
  const gutter = shell === "sidebar" ? "px-2" : "px-4";
  const dense = shell === "sidebar" && !coarse;
  useEffect(() => {
    if (collapsed || !instructionsProjectId) return;
    onReadInstructions(instructionsProjectId);
  }, [collapsed, instructionsProjectId, onReadInstructions]);

  return (
    <section className="pb-1">
      <div className={`group/proj relative flex items-center gap-0.5 ${gutter} pb-1 ${dense ? "pt-2" : "pt-4"}`}>
        <Button
          variant="quiet"
          onClick={() => canToggle && onToggle()}
          aria-expanded={!collapsed}
          aria-disabled={canToggle ? undefined : true}
          tabIndex={canToggle ? undefined : -1}
          aria-label={`${tr(collapsed ? "nav.expandProject" : "nav.collapseProject")} ${heading}`}
          className={`kin-row-press flex flex-none items-center justify-center rounded-lg p-0 text-kin-muted! ${coarse ? "h-11 min-h-11 w-11" : "h-9 w-7"} ${canToggle ? "" : "opacity-40"}`}
        >
          <IconChevronDown size={14} strokeWidth={2.25} className={`transition-transform duration-150 ${collapsed ? "-rotate-90" : ""}`} />
        </Button>
        {/* eslint-disable-next-line kin/no-raw-button -- project heading navigation row with shared data-kin-hit-row */}
        <button
          ref={headingRef}
          type="button"
          data-kin-hit-row=""
          onClick={openable ? onOpenProject : onToggle}
          aria-label={heading}
          aria-expanded={openable ? undefined : !collapsed}
          className="kin-row-press flex min-h-11 min-w-0 flex-1 items-center gap-1.5 text-left"
        >
          {imported ? (
            <IconSessions size={18} className="flex-none text-kin-muted" />
          ) : collapsed ? (
            <IconFolder size={20} className="flex-none text-kin-muted" strokeWidth={1.75} />
          ) : (
            <IconFolderOpen size={20} className="flex-none text-kin-muted" strokeWidth={1.75} />
          )}
          <span className={`min-w-0 truncate ${shell === "sidebar" ? "text-body font-medium text-kin-secondary" : "text-strong font-semibold text-kin-muted"}`}>
            <HighlightedText text={heading} query={query} />
          </span>
          {!imported ? <span className="flex-none text-caption tabular-nums text-kin-muted">{bucket.rows.length}</span> : null}
        </button>
        {onRestoreProject ? (
          <Button variant="secondary" onClick={onRestoreProject} aria-label={`${tr("sessions.restore")} ${bucket.label}`} className="h-11 flex-none items-center gap-1.5 rounded-lg px-2.5 text-caption font-medium">
            <IconRefresh size={13} />{tr("sessions.restore")}
          </Button>
        ) : null}
        {hasStoredOrder && !archived && !realProject && !imported ? (
          coarse ? (
            <Button variant="secondary" title={tr("nav.restoreTimeOrder")} aria-label={tr("nav.restoreTimeOrder")} onClick={restoreOrder} className="h-11 flex-none items-center gap-1.5 rounded-lg px-2.5 text-caption font-medium">
              <span className="inline-flex items-center gap-1.5 whitespace-nowrap"><IconRefresh size={13} /><span>{tr("sessions.restore")}</span></span>
            </Button>
          ) : (
            <ProjectIconButton label={tr("nav.restoreTimeOrder")} onClick={restoreOrder}><IconRefresh size={12} /></ProjectIconButton>
          )
        ) : null}
        {realProject && !onRestoreProject && !coarse ? (
          <div className={`pointer-events-none absolute bottom-1 top-4 z-10 flex items-center rounded-md opacity-0 transition-opacity ${gutter === "px-2" ? "right-2 bg-[var(--kin-sidebar)]" : "right-4 bg-[var(--kin-page)]"} focus-within:pointer-events-auto focus-within:opacity-100 group-hover/proj:pointer-events-auto group-hover/proj:opacity-100`}>
            {actions.filter((action) => action.desktop).map((action) => (
              <ProjectIconButton key={action.id} label={action.label} onClick={action.id === "restore-order" ? restoreOrder : action.onSelect} active={action.active} disabled={action.disabled}>
                {action.icon}
              </ProjectIconButton>
            ))}
          </div>
        ) : null}
        {realProject && coarse ? (
          <Button variant="quiet" title={tr("nav.projectActions")} aria-label={tr("nav.projectActions")} aria-haspopup="dialog" onClick={onProjectMenu} className="h-11 w-11 flex-none items-center justify-center rounded-full p-0 text-kin-muted!">
            <IconMore size={18} />
          </Button>
        ) : null}
      </div>

      {!collapsed && (
        <div data-sidebar-indent={shell === "sidebar" ? "session" : undefined} className={shell === "sidebar" ? (dense ? "pl-3" : "pl-4") : undefined}>
          {instructionsProjectId ? (
            <div className="pb-2">
              <ProjectInstructionsRow
                projectName={bucket.label}
                loaded={instructions?.loaded ?? false}
                loading={instructions?.loading ?? true}
                loadError={instructions?.failed ? tr("projects.summaryLoadFailed") : null}
                markdown={instructions?.markdown ?? ""}
                offline={offline}
                expanded={instructionsOpen}
                onToggle={onToggleInstructions}
                launcherHref={instructionsHref}
                onLauncherClick={onEditInstructions}
                onRetry={() => onReadInstructions(instructionsProjectId)}
              />
            </div>
          ) : null}
          {rows.map((row) => (
            <SessionRow
              key={row.key}
              row={row}
              deviceLabel={pinnedRowDeviceName(bucket.key, row, machines)}
              now={now}
              viewedIds={viewedIds}
              pending={row.task ? (pendingByTask.get(row.task.id) ?? EMPTY_PENDING) : EMPTY_PENDING}
              active={Boolean(row.task && row.task.id === activeTaskId)}
              onOpen={() => onOpen(row)}
              shell={shell}
              coarse={coarse}
              selectionMode={selectionMode}
              selectionLocked={selectionLocked}
              selected={row.task ? selectedIds.has(row.task.id) : false}
              onToggleSelect={() => row.task && onToggleSelect(row.task.id)}
              onStartSelection={() => onStartSelection(row)}
              onExitSelection={onExitSelection}
              swipeOpen={swipeOpen === row.key}
              onSwipeOpenChange={(open) => onSwipeOpenChange(open ? row.key : null)}
              pinned={row.task ? pinnedIds.has(row.task.id) : false}
              onPin={() => onPin(row)}
              onRename={(title) => onRename(row, title)}
              onArchive={() => onArchive(row)}
              onDelete={() => onDelete(row)}
              onRestore={() => onRestore(row)}
              scope={scope}
              query={query}
              reorderHint={canReorder && !imported}
              reorder={
                canReorder && !imported
                  ? { onStart: () => onDragStart(bucket.key, row.key, bucket.rows.map((m) => m.key)), onMove: onDragMove, onEnd: onDragEnd }
                  : undefined
              }
              dragging={draggingKey === row.key}
              dragOffsetY={draggingKey === row.key ? dragOffsetY : 0}
            />
          ))}
          {canToggle && (hidden > 0 || bucket.rows.length > ROWS_BEFORE_SHOW_ALL) ? (
            <Button variant="quiet" onClick={onToggleShowAll} aria-expanded={showAll} aria-label={showAllLabel} className="kin-row-press flex w-full items-center gap-2.5 px-4 text-left text-body font-medium text-kin-muted!">
              <span className="w-2 flex-none" aria-hidden /><span className="min-w-0 truncate">{showAllLabel}</span>
            </Button>
          ) : null}
        </div>
      )}
    </section>
  );
}

function ProjectIconButton({ label, onClick, active = false, disabled = false, children }: {
  label: string; onClick: () => void; active?: boolean; disabled?: boolean; children: ReactNode;
}) {
  return (
    /* eslint-disable-next-line kin/no-raw-button -- 24px hover-revealed desktop icon inside project heading */
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className={[
        "touch-hide inline-flex h-6 w-6 items-center justify-center rounded-md transition-opacity",
        disabled ? "cursor-not-allowed text-kin-muted opacity-50" : active ? "text-kin-blue-ink opacity-100" : "text-kin-muted hover:bg-[var(--kin-fill-strong)] hover:text-kin-text",
      ].join(" ")}
    >
      {children}
    </button>
  );
}
