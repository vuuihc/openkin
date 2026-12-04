import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import {
  Link,
  useLocation,
  useNavigate,
  useNavigationType,
  useParams,
  useSearchParams,
} from "react-router-dom";
import { goBackToList } from "../lib/phoneBack";
import { currentPhoneLocation, isPhoneLayout, phonePush } from "../lib/phoneNavigation";
import {
  ApiError,
  archiveTask,
  cancelTask,
  cancelWorkerStep,
  deleteTask,
  answerUserQuestion,
  followUpPrompt,
  forkTask,
  markRoutineRunRead,
  getTaskUsage,
  getTaskLimitWait,
  isAuthenticated,
  isTerminal,
  listAgents,
  listEvents,
  listQueuedPrompts,
  listWorkerSteps,
  limitContinue,
  reorderQueuedPrompts,
  restoreTaskWorkspace,
  retryTask,
  searchTaskSourceFiles,
  unarchiveTask,
  withdrawQueuedPrompt,
  type AgentInfo,
  type Approval,
  type LimitHit,
  type QueuedPrompt,
  type Task,
  type TaskUsage,
  type TaskLimitWait,
  type Upload,
  type WorkerStep,
} from "../api/client";
import { liveResources } from "../api/liveResources";
import { useFindSeed } from "./useFindSeed";
import { useMinWidth } from "../hooks/useMinWidth";
import { useCoarsePointer } from "../hooks/useMediaQuery";
import { usePendingResources, useTaskResource } from "../api/useLiveResources";
import { isImeKeyEvent } from "../lib/ime";
import { taskIdFromPathname } from "../lib/sessionCache";
import { runningSubagentCount } from "../lib/subagents";
import ApprovalCard from "../components/cards/ApprovalCard";
import LimitCard from "../components/cards/LimitCard";
import UserQuestionCard from "../components/cards/UserQuestionCard";
import ChatStream from "../components/chat/ChatStream";
import { findSpeakerModel, pendingRefSeqs } from "../components/chat/transcriptProjection";
import type { SubmitFailure } from "../components/chat/Composer";
import {
  forgetPendingSend,
  peekPendingSend,
  pendingSend,
  settlePendingSendList,
  type PendingSend,
} from "../lib/pendingSend";
import IosSpinner from "../components/IosSpinner";
import { SlowConnectHint } from "../components/Skeleton";
import ActionSheet, { type ActionSheetRow } from "../components/ui/ActionSheet";
import FileQuickOpen from "../components/workspace/FileQuickOpen";
import TaskComposerDock from "../components/task/TaskComposerDock";
import TaskPanels from "../components/task/TaskPanels";
import WorkerTimeline from "../components/task/WorkerTimeline";
import TaskHeader from "../components/task/TaskHeader";
import ShareDialog from "../components/task/ShareDialog";
import { workerActivity, type WorkerRow } from "../components/task/workerActivity";
import { extractChangedFiles } from "../lib/changedFiles";
import type { AgentRole } from "../lib/agentRoles";
import { anchoredPendingIds, mergeDecidedApprovals, orderPending } from "../lib/needsYou";
import { forgetLastConversation } from "../lib/lastConversation";
import { overlayOwnsKeyboard } from "../lib/overlayOwnsKeyboard";
import { focusSessionSearch } from "../lib/sessionSearch";
import {
  canRefillComposer,
  editStillRunning,
  queuedMessageSeqs,
  queueOrderAfterMove,
  queuePositions,
  startEdit,
  startWithdrawal,
  withoutWithdrawn,
} from "../lib/queuedPrompts";
import { publishDraftFrom } from "../lib/publishDraft";
import { useSlowHint } from "../hooks/useSlowHint";
import { useMachines } from "../hooks/useMachines";
import { useApprovalDecision } from "../hooks/useApprovalDecision";
import { catalogFor, findMachine, remoteMachine } from "../lib/devices";
import { useT } from "../i18n/react";
import { agentAvatarMeta, agentDisplayName } from "../lib/agentMention";
import { agentFamily } from "../lib/agentFamilies";
import { projectLabel, toWorkspaceRelativePath } from "../lib/paths";
import { isKinDesktop } from "../lib/desktop";
import {
  normalizePermissionMode,
  permissionModesForAgent,
  type PermissionMode,
} from "../lib/permissionMode";
import { clearFollowUpDraft, getFollowUpDraft, setFollowUpDraft } from "../lib/followUpDraft";
import { clearSessionScroll, getSessionScroll, setSessionScroll } from "../lib/sessionScroll";
import { modelPickerLabel, modelsForAgent } from "../lib/agentModels";
import { panelForView, resolvePanel, type PanelContext } from "../lib/panels";
import { dropSearchParam, parseWorkspaceLink, patchWorkspaceLink } from "../lib/workspaceDeepLink";
import { useAppStore } from "../store/appStore";
import { parseUserPrompt } from "../lib/attachments";
import { taskDisplayTitle } from "../lib/taskTitle";

type TaskDetailPageProps = {
  /** Fixed task id when hosted in a keep-alive cache (Chrome-tab style). */
  taskId?: string;
  /** Whether this instance is the visible session. */
  active?: boolean;
  agentRoles?: AgentRole[] | null;
  fallbackTask?: Task;
};

function keepsBrowserLink(event: ReactMouseEvent): boolean {
  return event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
}

/** The same permutation, id for id. */
function sameOrder(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

function routeHistoryIndex(pathname: string): number | null {
  if (typeof window === "undefined") return null;
  if (window.location.pathname !== pathname) return null;
  const idx = (window.history.state as { idx?: unknown } | null)?.idx;
  return typeof idx === "number" && Number.isFinite(idx) ? idx : null;
}

function findPendingNode(root: Element | null, pendingId: string): Element | null {
  if (!root) return null;
  for (const node of root.querySelectorAll("[data-pending-id]")) {
    if (node.getAttribute("data-pending-id") === pendingId) return node;
  }
  return null;
}

function observeLayoutRetry(
  el: HTMLElement,
  step: () => boolean,
  observeChild = false,
): () => void {
  let raf = 0;
  const ro = new ResizeObserver(() => {
    if (step()) {
      ro.disconnect();
      if (raf) cancelAnimationFrame(raf);
      return;
    }
    if (raf) cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => {
      if (step()) ro.disconnect();
    });
  });
  ro.observe(el);
  if (observeChild && el.firstElementChild instanceof Element) {
    ro.observe(el.firstElementChild);
  }
  return () => {
    ro.disconnect();
    if (raf) cancelAnimationFrame(raf);
  };
}

function useColumnWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const element = ref.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const next = entries[0]?.contentRect?.width;
      if (typeof next === "number" && next > 0) setWidth(next);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

export default function TaskDetailPage({
  taskId,
  active = true,
  agentRoles = [],
  fallbackTask,
}: TaskDetailPageProps) {
  const { id: paramId = "" } = useParams();
  const id = taskId || paramId;
  const navigate = useNavigate();
  const location = useLocation();
  const tr = useT();
  const locationRef = useRef(location);
  locationRef.current = location;
  const activeRef = useRef(active);
  activeRef.current = active;
  /** The task the page is showing now; a late answer must check it. */
  const taskIdRef = useRef(id);
  taskIdRef.current = id;
  const wide = useMinWidth(768);
  const columnRef = useRef<HTMLDivElement>(null);
  const columnWidth = useColumnWidth(columnRef);
  const coarsePointer = useCoarsePointer();
  const compact = !wide || coarsePointer || (columnWidth > 0 && columnWidth < 560);
  const { machines } = useMachines();
  const detail = useTaskResource(id);
  const pending = usePendingResources();
  const gone =
    detail.data.deleted || (detail.error instanceof ApiError && detail.error.status === 404);
  const task = detail.data.task ?? (gone ? null : fallbackTask) ?? null;
  const events = detail.data.events;
  const subagentsRunning = useMemo(() => runningSubagentCount(events), [events]);
  const approvals = useMemo(
    () => pending.data.approvals.filter((item) => item.task_id === id),
    [id, pending.data.approvals],
  );
  const userQuestions = useMemo(
    () => pending.data.questions.filter((item) => item.task_id === id),
    [id, pending.data.questions],
  );
  const loading = !detail.loaded;
  const error = detail.data.deleted
    ? tr("task.notFound")
    : detail.error instanceof ApiError && detail.error.status === 404
      ? tr("task.notFound")
      : detail.error instanceof Error
        ? detail.error.message
        : detail.error
          ? tr("task.loadFailed")
          : null;
  useEffect(() => {
    if (detail.data.deleted || (detail.error instanceof ApiError && detail.error.status === 404)) {
      forgetLastConversation(id);
    }
  }, [detail.data.deleted, detail.error, id]);
  const [usage, setUsage] = useState<TaskUsage | null>(null);
  const [limitWait, setLimitWait] = useState<TaskLimitWait | null>(null);
  const [workerSteps, setWorkerSteps] = useState<WorkerStep[]>([]);
  const [queuedPrompts, setQueuedPrompts] = useState<QueuedPrompt[]>([]);
  const [queuedGuide, setQueuedGuide] = useState(false);
  const queuedGuideSinceRef = useRef<number | null>(null);
  const queuedPromptsRef = useRef<QueuedPrompt[]>([]);
  const withdrawnRef = useRef<Set<number>>(new Set());
  /** Bumped to ask the queue effect below to re-read now, not on the next poll. */
  const [queueReload, setQueueReload] = useState(0);
  const queueMoveRequestRef = useRef(0);
  const pendingMoveRef = useRef<{ request: number; ids: number[]; startedAt: number } | null>(null);
  /** A queue read the poll skipped while a move was in flight. */
  const deferredQueueReadRef = useRef(false);
  useLayoutEffect(
    () => () => {
      queueMoveRequestRef.current += 1;
      pendingMoveRef.current = null;
      deferredQueueReadRef.current = false;
    },
    [active, id],
  );
  const [usageLoading, setUsageLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const pinAfterSendRef = useRef(false);
  const [awaitingReply, setAwaitingReply] = useState(false);
  const [pendingSends, setPendingSends] = useState<PendingSend[]>(() => {
    const handed = peekPendingSend(id);
    return handed ? [handed] : [];
  });
  // The render that carries the server's copy of a message drops its pending
  // twin. Settling in an effect would commit one frame with both bubbles.
  const settledSends = settlePendingSendList(pendingSends, events);
  if (settledSends !== pendingSends) setPendingSends(settledSends);
  const [enteredFromSend] = useState(() => peekPendingSend(id) !== null);
  const entryWait = !detail.loaded && events.length === 0 && pendingSends.length === 0 && !error;
  const [composerModel, setComposerModel] = useState("");
  const [composerPermission, setComposerPermission] = useState<PermissionMode>("default");
  const [refill, setRefill] = useState<{ taskID: string; n: number }>({ taskID: "", n: 0 });
  const editStartedAtRef = useRef(0);
  // Latest follow-up draft fields for this task (localStorage is source of truth).
  const draftPromptRef = useRef("");
  const draftAttachmentsRef = useRef<Upload[]>([]);
  const [stopping, setStopping] = useState(false);
  /** The worker row whose stop request is in flight, keyed like the timeline. */
  const [workerStoppingKey, setWorkerStoppingKey] = useState<string | null>(null);
  const currentLoc = () => {
    const phone = currentPhoneLocation();
    const router = locationRef.current;
    return {
      pathname: phone?.pathname ?? router.pathname,
      key: phone?.key ?? router.key,
      visit: phone?.visit,
    };
  };
  const taskInFront = (taskID: string): boolean =>
    activeRef.current &&
    taskIdRef.current === taskID &&
    taskIdFromPathname(currentLoc().pathname) === taskID;
  const viewOrigin = (taskID: string) => ({ taskID, ...currentLoc() });
  const stillShowing = (origin: ReturnType<typeof viewOrigin>): boolean => {
    if (!taskInFront(origin.taskID)) return false;
    const now = currentLoc();
    if (now.pathname !== origin.pathname) return false;
    return origin.visit !== undefined && now.visit !== undefined
      ? now.visit === origin.visit
      : now.key === origin.key;
  };
  const [deleting, setDeleting] = useState(false);
  const [archiving, setArchiving] = useState(false);
  /** Phone-only overflow sheet; the same actions stay as chips from `md` up. */
  const [actionsOpen, setActionsOpen] = useState(false);
  /** The public-link dialog, reachable from the sheet and from the chip row. */
  const [shareOpen, setShareOpen] = useState(false);
  const [findOpen, setFindOpen] = useState(false);
  const findSeed = useFindSeed(active && !loading);
  const [actionBusy, setActionBusy] = useState(false);
  const { busy, decide } = useApprovalDecision("task.decisionFailed");
  const [decidedApprovals, setDecidedApprovals] = useState<Record<string, Approval>>({});
  const decideAndKeep = useCallback(
    async (id: string, decision: "approved" | "denied") => {
      const updated = await decide(id, decision);
      if (!updated) return;
      setDecidedApprovals((prev) => {
        const next = { ...prev, [id]: updated };
        const ids = Object.keys(next);
        for (const key of ids.slice(0, Math.max(0, ids.length - 20))) delete next[key];
        return next;
      });
    },
    [decide],
  );
  const [answerBusy, setAnswerBusy] = useState<Record<string, boolean>>({});
  const [limitBusy, setLimitBusy] = useState<string | null>(null);
  const [focusIdx, setFocusIdx] = useState(0);
  const [agents, setAgents] = useState<AgentInfo[]>([]);

  const workerRows = useMemo(() => workerActivity(events, workerSteps), [events, workerSteps]);
  const transcriptModel = useMemo(
    () => (task ? findSpeakerModel(events, task.agent || "") : undefined),
    [events, task],
  );
  const [workspaceOpenPath, setWorkspaceOpenPath] = useState<string | null>(null);
  const [workspaceOpenNonce, setWorkspaceOpenNonce] = useState(0);
  const [workspaceShowListNonce, setWorkspaceShowListNonce] = useState(0);
  const [fileFinderOpen, setFileFinderOpen] = useState(false);
  useEffect(() => {
    if (!wide) return;
    setActionsOpen(false);
  }, [wide]);
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string | null | undefined>(
    undefined,
  );
  const [reviewBusy, setReviewBusy] = useState(false);
  /** Hide scroller until first position is applied — avoids top→bottom flash. */
  const [scrollReady, setScrollReady] = useState(false);
  const lastObservedEventSeq = useRef(0);
  const bottomRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  /** User is near the bottom → stick to new content. */
  const stickToBottomRef = useRef(true);
  const [unseen, setUnseen] = useState(0);
  /** `events.length` as of the last render that followed or reported. */
  const seenEventCountRef = useRef(events.length);
  /** The task whose events `seenEventCountRef` counts. */
  const followedTaskIdRef = useRef(id);
  /** First paint of this mounted instance: jump to bottom once (no animation). */
  const didInitialScrollRef = useRef(false);
  const savedScrollTopRef = useRef<number | null>(id ? getSessionScroll(id) : null);
  const pendingRestoreRef = useRef<number | null>(null);
  const programmaticScrollTopRef = useRef<number | null>(null);
  const mountedTaskIdRef = useRef(id);
  const markScrollReady = useCallback(() => {
    setScrollReady((prev) => (prev ? prev : true));
  }, []);
  const pushToast = useAppStore((s) => s.pushToast);
  const wsStatus = useAppStore((s) => s.wsStatus);
  const shownPanel = useAppStore((s) => s.shownPanel);
  const showPanel = useAppStore((s) => s.showPanel);
  const hidePanel = useAppStore((s) => s.hidePanel);
  const filesPanelOpen = shownPanel?.view === id && shownPanel.id === "files";
  const prSurfaceOpen = shownPanel?.view === id && shownPanel.id === "pr";
  const publishSurfaceOpen = shownPanel?.view === id && shownPanel.id === "publish";
  const panelBaseIdx = useRef<number | null>(null);
  useEffect(() => {
    if (!filesPanelOpen && !prSurfaceOpen && !publishSurfaceOpen) setWorkspaceOpenPath(null);
  }, [filesPanelOpen, prSurfaceOpen, publishSurfaceOpen]);
  const slow = useSlowHint(loading);

  const loadUsage = useCallback(async () => {
    if (!isAuthenticated()) return;
    setUsageLoading(true);
    try {
      setUsage(await getTaskUsage(id));
    } catch {
      setUsage(null);
    } finally {
      setUsageLoading(false);
    }
  }, [id]);

  useEffect(() => {
    const switched = mountedTaskIdRef.current !== id;
    mountedTaskIdRef.current = id;
    taskIdRef.current = id;
    lastObservedEventSeq.current = 0;
    setUsage(null);
    setLimitWait(null);
    setWorkerSteps([]);
    setQueuedPrompts([]);
    queuedPromptsRef.current = [];
    queuedGuideSinceRef.current = null;
    setQueuedGuide(false);
    withdrawnRef.current = new Set();
    setWorkspaceOpenPath(null);
    setWorkspaceOpenNonce(0);
    setWorkspaceShowListNonce(0);
    setSelectedWorkspaceId(undefined);
    if (switched) stickToBottomRef.current = true;
    pendingRestoreRef.current = null;
    programmaticScrollTopRef.current = null;
    panelBaseIdx.current = null;
    forgetPendingSend(id);
    if (id) {
      const draft = getFollowUpDraft(id);
      draftPromptRef.current = draft.prompt;
      draftAttachmentsRef.current = draft.attachments;
    }
    listAgents()
      .then(setAgents)
      .catch(() => setAgents([]));
  }, [id]);

  useEffect(() => {
    if (!id || !task) return;
    let active = true;
    const timer = window.setTimeout(() => {
      listWorkerSteps(id)
        .then((steps) => {
          if (active) setWorkerSteps(steps);
        })
        .catch(() => {
          if (active) setWorkerSteps([]);
        });
    }, 250);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [id, task?.id, task?.status, events.length]);

  const commitQueue = useCallback((next: QueuedPrompt[]) => {
    queuedPromptsRef.current = next;
    setQueuedPrompts(next);
  }, []);

  const applyQueueSnapshot = useCallback(
    (prompts: QueuedPrompt[]) => commitQueue(withoutWithdrawn(prompts, withdrawnRef.current)),
    [commitQueue],
  );

  useEffect(() => {
    if (!id || !task || !active) return;
    let live = true;
    const load = () => {
      const pending = pendingMoveRef.current;
      if (pending && editStillRunning(pending.startedAt, Date.now())) {
        deferredQueueReadRef.current = true;
        return;
      }
      const request = ++queueMoveRequestRef.current;
      // A read is happening now; whatever an earlier poll deferred is covered.
      deferredQueueReadRef.current = false;
      const startedAt = Date.now();
      listQueuedPrompts(id)
        .then((prompts) => {
          if (!live || request !== queueMoveRequestRef.current) return;
          const next = withoutWithdrawn(prompts, withdrawnRef.current);
          commitQueue(next);
          const guideSince = queuedGuideSinceRef.current;
          if (guideSince !== null && startedAt >= guideSince && next.length === 0) {
            queuedGuideSinceRef.current = null;
            setQueuedGuide(false);
          }
        })
        .catch(() => {
          if (!live || request !== queueMoveRequestRef.current) return;
          commitQueue([]);
        });
    };
    const timer = window.setTimeout(load, 250);
    const interval = isTerminal(task.status) ? undefined : window.setInterval(load, 3000);
    return () => {
      live = false;
      window.clearTimeout(timer);
      if (interval !== undefined) window.clearInterval(interval);
    };
  }, [active, commitQueue, id, task?.id, task?.status, events.length, queueReload]);

  // Stable identity, so the stream only re-renders when the queue really changed.
  const queuedSeqs = useMemo(() => queuedMessageSeqs(queuedPrompts), [queuedPrompts]);

  const queuePlaces = useMemo(() => {
    const byID = queuePositions(queuedPrompts);
    const bySeq = new Map<number, number>();
    for (const prompt of queuedPrompts) {
      if (typeof prompt.user_seq !== "number" || prompt.user_seq <= 0) continue;
      const place = byID.get(prompt.id);
      if (place !== undefined) bySeq.set(prompt.user_seq, place);
    }
    return bySeq;
  }, [queuedPrompts]);

  /** The × in a queued message's badge: take it back and say nothing more. */
  const onWithdrawQueued = useCallback(
    (seq: number) => {
      let started: QueuedPrompt | null = null;
      started = startWithdrawal({
        queue: queuedPromptsRef.current,
        seq,
        withdrawn: withdrawnRef.current,
        request: (promptID) => withdrawQueuedPrompt(id, promptID),
        onError: () => {
          const row = started;
          if (!row) return;
          void listQueuedPrompts(id)
            .then((prompts) => {
              applyQueueSnapshot(prompts);
              if (!prompts.some((prompt) => prompt.id === row.id)) {
                withdrawnRef.current.add(row.id);
                return;
              }
              pushToast(tr("chat.withdrawFailed"), "error");
            })
            .catch(() => {
              pushToast(tr("chat.withdrawFailed"), "error");
              setQueueReload((n) => n + 1);
            });
        },
      });
      if (!started) return;
      const row = started;
      commitQueue(queuedPromptsRef.current.filter((p) => p.id !== row.id));
    },
    [applyQueueSnapshot, commitQueue, id, pushToast, tr],
  );

  const onMoveQueued = useCallback(
    (seq: number, delta: -1 | 1) => {
      const queue = queuedPromptsRef.current;
      const row = queue.find((prompt) => prompt.user_seq === seq);
      if (!row) return;
      const order = queueOrderAfterMove(queue, row.id, delta);
      if (!order) return;
      const pending = pendingMoveRef.current;
      if (
        pending &&
        editStillRunning(pending.startedAt, Date.now()) &&
        sameOrder(pending.ids, order)
      ) {
        return;
      }

      const request = ++queueMoveRequestRef.current;
      pendingMoveRef.current = { request, ids: order, startedAt: Date.now() };
      const settle = () => {
        if (pendingMoveRef.current?.request !== request) return;
        pendingMoveRef.current = null;
        if (deferredQueueReadRef.current) {
          deferredQueueReadRef.current = false;
          setQueueReload((n) => n + 1);
        }
      };
      reorderQueuedPrompts(id, order).then(
        (prompts) => {
          settle();
          if (request === queueMoveRequestRef.current) applyQueueSnapshot(prompts);
        },
        (err: unknown) => {
          settle();
          if (request !== queueMoveRequestRef.current) return;
          pushToast(
            tr(
              err instanceof ApiError && err.status === 409
                ? "chat.queueOrderChanged"
                : "chat.queueMoveFailed",
            ),
            err instanceof ApiError && err.status === 409 ? "info" : "error",
          );
          setQueueReload((n) => n + 1);
        },
      );
    },
    [applyQueueSnapshot, id, pushToast, tr],
  );

  useEffect(() => {
    if (!task) return;
    void loadUsage();
  }, [loadUsage, task?.status, task?.tokens_in, task?.tokens_out, task?.cost_usd]);

  // Opening a routine run marks it read (clears sidebar blue pill).
  useEffect(() => {
    if (!task?.routine_id || !task.routine_unread) return;
    const id = task.id;
    void markRoutineRunRead(id)
      .then(() => {
        liveResources.patchTask(id, { routine_unread: false });
        window.dispatchEvent(new Event("kin:routine-unread-changed"));
      })
      .catch(() => undefined);
  }, [task?.id, task?.routine_id, task?.routine_unread]);

  useEffect(() => {
    if (!(detail.data.deleted && active)) return;
    if (isPhoneLayout()) goBackToList(navigate);
    else navigate("/");
  }, [active, detail.data.deleted, navigate]);

  useEffect(() => {
    for (const event of events) {
      if (event.seq <= lastObservedEventSeq.current) continue;
      lastObservedEventSeq.current = event.seq;
      if (event.type !== "message" || parsePayloadSpeaker(event.payload) !== "user") {
        setAwaitingReply(false);
      }
    }
  }, [events]);

  const pendingUserMessages = useMemo(
    () => pendingSends.map((send) => ({ key: send.id, text: send.text, images: send.images })),
    [pendingSends],
  );

  const fallbackPrompt = useMemo(() => parseUserPrompt(task?.prompt || ""), [task?.prompt]);

  const isNearBottom = useCallback(
    (el: HTMLElement, threshold = 96) =>
      el.scrollHeight - el.scrollTop - el.clientHeight <= threshold,
    [],
  );

  const saveScrollPos = useCallback(
    (el: HTMLElement, stick: boolean) => {
      stickToBottomRef.current = stick;
      savedScrollTopRef.current = el.scrollTop;
      if (id) setSessionScroll(id, el.scrollTop);
    },
    [id],
  );

  const assignScrollTop = useCallback((el: HTMLElement, target: number) => {
    const before = el.scrollTop;
    el.scrollTop = target;
    if (el.scrollTop !== before) programmaticScrollTopRef.current = el.scrollTop;
  }, []);

  const jumpToBottom = useCallback(
    (el: HTMLElement) => {
      el.scrollTop = el.scrollHeight;
      pendingRestoreRef.current = null;
      saveScrollPos(el, true);
    },
    [saveScrollPos],
  );

  const onChatScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const programmatic = programmaticScrollTopRef.current;
    programmaticScrollTopRef.current = null;
    if (programmatic != null && el.scrollTop === programmatic) return;
    if (!active || el.clientHeight <= 0) return;
    const near = isNearBottom(el);
    if (!near) pinAfterSendRef.current = false;
    else setUnseen(0);
    pendingRestoreRef.current = null;
    saveScrollPos(el, near);
  }, [active, isNearBottom, saveScrollPos]);

  useLayoutEffect(() => {
    if (didInitialScrollRef.current || !task) return;
    const el = scrollRef.current;
    if (!el || (loading && pendingSends.length === 0)) return;
    const saved = savedScrollTopRef.current ?? (id ? getSessionScroll(id) : null);

    const finalize = (node: HTMLElement) => {
      didInitialScrollRef.current = true;
      saveScrollPos(node, stickToBottomRef.current);
      markScrollReady();
    };

    const tryJump = (): boolean => {
      if (didInitialScrollRef.current) return true;
      const node = scrollRef.current;
      if (!node || node.clientHeight <= 0) return false;
      if (saved != null) {
        // Direct assignment — no smooth scroll animation.
        node.scrollTop = saved;
        stickToBottomRef.current = isNearBottom(node);
        const overflow = node.scrollHeight - node.clientHeight;
        // Content still loading (too short to reach saved) — wait for more layout.
        if (overflow + 1 < saved && overflow > 1) return false;
        finalize(node);
        return true;
      }
      node.scrollTop = node.scrollHeight;
      stickToBottomRef.current = true;
      const overflow = node.scrollHeight - node.clientHeight;
      const distance = node.scrollHeight - node.scrollTop - node.clientHeight;
      if (overflow <= 1 || distance <= 4) {
        finalize(node);
        return true;
      }
      return false;
    };

    if (tryJump()) return;
    const stopObserving = observeLayoutRetry(el, tryJump, true);
    // Fallback so a flaky layout never leaves the user stuck at the top.
    const timer = window.setTimeout(() => {
      const node = scrollRef.current;
      if (!node || didInitialScrollRef.current) return;
      node.scrollTop = saved ?? node.scrollHeight;
      stickToBottomRef.current = saved != null ? isNearBottom(node) : true;
      finalize(node);
      stopObserving();
    }, 1000);
    return () => {
      stopObserving();
      window.clearTimeout(timer);
    };
  }, [
    loading,
    task,
    events.length,
    id,
    isNearBottom,
    markScrollReady,
    pendingSends.length,
    saveScrollPos,
  ]);

  useLayoutEffect(() => {
    if (!active || !didInitialScrollRef.current) return;
    const el = scrollRef.current;
    if (!el) return;
    const apply = (): boolean => {
      const node = scrollRef.current;
      if (!node || node.clientHeight <= 0) return false;
      if (stickToBottomRef.current) {
        node.scrollTop = node.scrollHeight;
      } else {
        const saved = savedScrollTopRef.current ?? (id ? getSessionScroll(id) : null);
        if (saved != null) {
          assignScrollTop(node, saved);
          if (node.scrollTop < saved) {
            pendingRestoreRef.current = saved;
            markScrollReady();
            return true;
          }
        }
      }
      pendingRestoreRef.current = null;
      saveScrollPos(node, isNearBottom(node));
      markScrollReady();
      return true;
    };
    if (apply()) return;
    // Layout not ready yet — keep hidden until we can place scroll.
    setScrollReady(false);
    return observeLayoutRetry(el, apply);
  }, [active, assignScrollTop, id, isNearBottom, markScrollReady, saveScrollPos]);

  useLayoutEffect(() => {
    if (!didInitialScrollRef.current) return;
    const pending = pendingRestoreRef.current;
    if (pending != null) {
      const node = scrollRef.current;
      if (!node || node.clientHeight <= 0) return;
      assignScrollTop(node, pending);
      if (node.scrollTop >= pending) {
        pendingRestoreRef.current = null;
        saveScrollPos(node, isNearBottom(node));
      }
      return;
    }
    if (!(stickToBottomRef.current || (sending && pinAfterSendRef.current))) return;
    pinAfterSendRef.current = false;
    const el = scrollRef.current;
    if (!el || el.clientHeight <= 0) return;
    jumpToBottom(el);
  }, [
    events,
    approvals,
    assignScrollTop,
    isNearBottom,
    jumpToBottom,
    saveScrollPos,
    userQuestions,
    sending,
  ]);

  useEffect(() => {
    const previous = seenEventCountRef.current;
    seenEventCountRef.current = events.length;
    if (events.length <= previous || !didInitialScrollRef.current || !active) return;
    const el = scrollRef.current;
    if (
      !el ||
      el.clientHeight <= 0 ||
      el.scrollHeight <= el.clientHeight ||
      stickToBottomRef.current
    ) {
      return;
    }
    setUnseen((count) => count + events.length - previous);
  }, [events.length, active]);

  useEffect(() => {
    if (followedTaskIdRef.current === id) return;
    followedTaskIdRef.current = id;
    seenEventCountRef.current = events.length;
    setUnseen(0);
  }, [id, events.length]);

  const showNewest = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    jumpToBottom(el);
    setUnseen(0);
  }, [jumpToBottom]);

  const latestLimitHit = useMemo(() => {
    let lastUserSeq = 0;
    for (const ev of events) {
      if (ev.type !== "message") continue;
      const p = (ev.payload ?? {}) as Record<string, unknown>;
      if (p.role === "user" || p.speaker === "user") lastUserSeq = ev.seq;
    }
    let hit: { seq: number; payload: LimitHit } | null = null;
    for (const ev of events) {
      if (ev.type !== "limit_hit" || ev.seq <= lastUserSeq) continue;
      const p = (ev.payload ?? {}) as LimitHit;
      hit = { seq: ev.seq, payload: p };
    }
    if (!hit) return null;
    // Terminal cards still render (actions hide themselves inside LimitCard).
    return hit;
  }, [events]);

  useEffect(() => {
    if (!task || !latestLimitHit) return;
    void getTaskLimitWait(task.id)
      .then(setLimitWait)
      .catch(() => setLimitWait(null));
  }, [task?.id, task?.status, latestLimitHit?.seq]);

  const anchors = useMemo(() => pendingRefSeqs(events), [events]);

  const decidedCards = useMemo(
    () => mergeDecidedApprovals(approvals, decidedApprovals, events),
    [approvals, decidedApprovals, events],
  );

  const needsYou = useMemo(
    () =>
      orderPending(
        [
          ...approvals.map((item) => ({
            kind: "approval" as const,
            id: item.id,
            created_at: item.created_at,
            seq: anchors.get(item.id) ?? null,
            item,
          })),
          ...userQuestions.map((item) => ({
            kind: "question" as const,
            id: item.id,
            created_at: item.created_at,
            seq: anchors.get(item.id) ?? null,
            item,
          })),
        ].sort((x, y) => x.created_at - y.created_at),
      ),
    [anchors, approvals, userQuestions],
  );
  type NeedsYouEntry = (typeof needsYou)[number];
  const displayNeedsYou = useMemo(() => {
    const pending = needsYou.map((entry) => ({ ...entry, decided: false }));
    if (decidedCards.length === 0) return pending;
    const decided = decidedCards.map((item) => ({
      kind: "approval" as const,
      id: item.id,
      created_at: item.created_at,
      seq: anchors.get(item.id) ?? null,
      item,
      decided: true,
    }));
    return orderPending([...pending, ...decided].sort((a, b) => a.created_at - b.created_at));
  }, [anchors, needsYou, decidedCards]);

  const oldestPending = needsYou[0] ?? null;
  const oldestPendingId = oldestPending?.kind === "approval" ? oldestPending.id : null;
  const oldestPendingSeq = oldestPending?.seq ?? null;
  const [pendingCardOnScreen, setPendingCardOnScreen] = useState(false);
  useEffect(() => {
    setPendingCardOnScreen(false);
    if (!oldestPendingId) return;
    const root = scrollRef.current;
    const target = findPendingNode(root, oldestPendingId);
    if (!root || !target || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.target === target) setPendingCardOnScreen(entry.isIntersecting);
        }
      },
      { root },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [oldestPendingId, oldestPendingSeq]);

  const [searchParams] = useSearchParams();
  const { pathname } = useLocation();
  const navigationType = useNavigationType();
  const routedId = taskIdFromPathname(pathname);
  const focusParam = searchParams.get("focus");
  const [revealId, setRevealId] = useState<string | null>(null);
  const [pendingRead, setPendingRead] = useState<string | null>(null);
  const consumedFocus = useRef<string | null>(null);
  const requestedFocusRefresh = useRef<string | null>(null);
  const dropFocusParam = useCallback(() => {
    const here = locationRef.current;
    const next = dropSearchParam(here.search, "focus");
    if (next === here.search) return;
    navigate({ pathname: here.pathname, search: next }, { replace: true });
  }, [navigate]);
  useEffect(() => {
    if (focusParam) return;
    consumedFocus.current = null;
    requestedFocusRefresh.current = null;
    setPendingRead(null);
  }, [focusParam]);
  useEffect(() => {
    if (!active || !focusParam || routedId !== id) return;
    const key = `${id}:${focusParam}`;
    if (consumedFocus.current === key) return;
    const index = needsYou.findIndex((entry) => entry.id === focusParam);
    if (index >= 0) {
      consumedFocus.current = key;
      setFocusIdx(index);
      setRevealId(focusParam);
      dropFocusParam();
      return;
    }
    if (!detail.loaded || !pending.loaded) return;
    if (requestedFocusRefresh.current !== key) {
      requestedFocusRefresh.current = key;
      void liveResources.refreshPending(true).finally(() => setPendingRead(key));
      return;
    }
    if (pendingRead !== key) return;
    consumedFocus.current = key;
    dropFocusParam();
  }, [
    active,
    routedId,
    focusParam,
    id,
    needsYou,
    detail.loaded,
    pending.loaded,
    pendingRead,
    dropFocusParam,
  ]);

  const appliedWorkspaceKey = useRef<string | null>(null);
  const notePanelBase = useCallback((stopsAboveConversation = 0) => {
    if (panelBaseIdx.current !== null) return;
    const here = routeHistoryIndex(locationRef.current.pathname);
    if (here === null) return;
    panelBaseIdx.current = Math.max(0, here - stopsAboveConversation);
  }, []);
  const writeWorkspaceSearch = useCallback(
    (next: string, opts?: { replace?: boolean }) => {
      const here = locationRef.current;
      if (next === here.search) return;
      navigate({ pathname: here.pathname, search: next }, { replace: opts?.replace });
    },
    [navigate],
  );
  useEffect(() => {
    if (!active || routedId !== id) {
      appliedWorkspaceKey.current = null;
      return;
    }
    if (!task) return;
    if (focusParam) return;
    const here = locationRef.current;
    if (appliedWorkspaceKey.current === location.key) return;
    appliedWorkspaceKey.current = location.key;
    const link = parseWorkspaceLink(here.search);
    if (link === null) {
      if (navigationType === "POP" && (filesPanelOpen || prSurfaceOpen)) {
        hidePanel(id);
        panelBaseIdx.current = null;
      }
      return;
    }
    if (!link.explicit) {
      // A stale `file` names no panel: drop only that key and open nothing.
      writeWorkspaceSearch(dropSearchParam(here.search, "file"), { replace: true });
      return;
    }
    if (link.panel === "pr") {
      notePanelBase(1);
      showPanel(id, "pr");
      if (link.file) setWorkspaceOpenPath(link.file);
      return;
    }
    writeWorkspaceSearch(patchWorkspaceLink(here.search, { panel: "files", file: link.file }), {
      replace: true,
    });
    notePanelBase(link.file ? 2 : 1);
    showPanel(id, "files");
    if (link.file) {
      if (workspaceOpenPath !== link.file) {
        setWorkspaceOpenPath(link.file);
        setWorkspaceOpenNonce((n) => n + 1);
      }
    } else {
      setWorkspaceOpenPath(null);
      setWorkspaceShowListNonce((n) => n + 1);
    }
  }, [
    active,
    routedId,
    id,
    task,
    focusParam,
    navigationType,
    filesPanelOpen,
    prSurfaceOpen,
    hidePanel,
    showPanel,
    notePanelBase,
    workspaceOpenPath,
    writeWorkspaceSearch,
    location.key,
  ]);

  useEffect(() => {
    if (!revealId) return;
    let raf = 0;
    const deadline = Date.now() + 10000;
    const attempt = (): boolean => {
      const node = findPendingNode(scrollRef.current, revealId);
      if (!node) return false;
      node.scrollIntoView?.({ block: "nearest" });
      stickToBottomRef.current = false;
      if (node instanceof HTMLElement) node.focus({ preventScroll: true });
      if (document.activeElement === node) {
        setRevealId(null);
        return true;
      }
      return false;
    };
    if (attempt()) return;
    const retry = () => {
      if (attempt()) return;
      if (Date.now() >= deadline) {
        setRevealId(null);
        return;
      }
      raf = requestAnimationFrame(retry);
    };
    raf = requestAnimationFrame(retry);
    return () => cancelAnimationFrame(raf);
  }, [revealId]);

  useEffect(() => {
    if (!active) return;
    function onKey(e: KeyboardEvent) {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
        return;
      }
      if (overlayOwnsKeyboard()) return;
      const list = needsYou;
      if (!list.length) return;
      const key = e.key.toLowerCase();
      if (key === "j") setFocusIdx((i) => Math.min(list.length - 1, i + 1));
      else if (key === "k") setFocusIdx((i) => Math.max(0, i - 1));
      else if (key === "a" || key === "d") {
        const cur = list[focusIdx] ?? list[0];
        if (cur?.kind === "approval") {
          void decideAndKeep(cur.id, key === "a" ? "approved" : "denied");
        }
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, needsYou, focusIdx, decideAndKeep]);

  const canFindFile = active && Boolean(task);
  useEffect(() => {
    if (!canFindFile) return;
    function onKey(event: KeyboardEvent) {
      if (event.defaultPrevented || isImeKeyEvent(event) || event.repeat) return;
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      if (event.key.toLowerCase() !== "p") return;
      const target = event.target;
      const dialog =
        target instanceof Element ? target.closest('[role="dialog"], [role="alertdialog"]') : null;
      if (dialog && !dialog.hasAttribute("data-file-quick-open")) return;
      event.preventDefault();
      setFileFinderOpen(true);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [canFindFile]);

  useEffect(() => {
    if (!active) setFileFinderOpen(false);
  }, [active]);

  useEffect(() => {
    if (!active || !wide) return;
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || isImeKeyEvent(event)) return;
      if (overlayOwnsKeyboard()) return;
      window.setTimeout(() => {
        if (event.defaultPrevented) return;
        focusSessionSearch();
      }, 0);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, wide]);

  const errText = (err: unknown, fallbackKey: string) =>
    err instanceof Error ? err.message : tr(fallbackKey);

  const runBusy = async (
    setFlag: (busy: boolean) => void,
    fallbackKey: string,
    fn: () => Promise<void>,
    rethrow = false,
  ) => {
    setFlag(true);
    try {
      await fn();
    } catch (err) {
      pushToast(errText(err, fallbackKey), "error");
      if (rethrow) throw err;
    } finally {
      setFlag(false);
    }
  };

  async function runSnapshotMutation(request: () => Promise<Task>) {
    const requestRevision = liveResources.currentRevision();
    liveResources.applyTaskSnapshot(await request(), requestRevision);
  }

  async function onLimitAction(action: "wait" | "continue" | "switch" | "dismiss", agent?: string) {
    if (!task) return;
    setLimitBusy(action === "switch" && agent ? `switch:${agent}` : action);
    try {
      await runSnapshotMutation(() =>
        limitContinue(task.id, {
          action,
          ...(agent ? { agent } : {}),
          ...(action === "wait" && latestLimitHit?.payload.reset_at
            ? { reset_at: latestLimitHit.payload.reset_at }
            : {}),
        }),
      );
    } catch (e) {
      pushToast(errText(e, "limit.actionFailed"), "error");
    } finally {
      setLimitBusy(null);
    }
  }

  async function onAnswer(questionId: string, body: { selected: string[]; other_text: string }) {
    setAnswerBusy((b) => ({ ...b, [questionId]: true }));
    try {
      const updated = await answerUserQuestion(questionId, body);
      liveResources.applyMessage({ kind: "user_question_update", data: updated });
    } catch (e) {
      pushToast(errText(e, "question.answerFailed"), "error");
    } finally {
      setAnswerBusy((b) => {
        const next = { ...b };
        delete next[questionId];
        return next;
      });
    }
  }

  // Keep model picker aligned with the task's effective model.
  useEffect(() => {
    if (!task) return;
    setComposerModel((task.model || "").trim());
  }, [task?.id, task?.model]);

  // Keep permission picker aligned with the task's effective mode.
  useEffect(() => {
    if (!task) return;
    setComposerPermission(normalizePermissionMode(task.permission_mode));
  }, [task?.id, task?.permission_mode]);

  const persistFollowUpDraft = useCallback(
    (prompt: string, attachments = draftAttachmentsRef.current) => {
      if (!id) return;
      draftPromptRef.current = prompt;
      draftAttachmentsRef.current = attachments;
      setFollowUpDraft(id, { prompt, attachments });
    },
    [id],
  );

  const onEditQueued = useCallback(
    (seq: number) => {
      if (editStillRunning(editStartedAtRef.current, Date.now())) {
        pushToast(tr("chat.editBusy"), "info");
        return;
      }
      if (
        !canRefillComposer({
          prompt: draftPromptRef.current,
          attachments: draftAttachmentsRef.current,
        })
      ) {
        pushToast(tr("chat.editNeedsEmptyComposer"), "info");
        return;
      }
      const row = queuedPromptsRef.current.find((prompt) => prompt.user_seq === seq);
      if (!row) return;

      const drop = (list: QueuedPrompt[]) => list.filter((prompt) => prompt.id !== row.id);
      queuedPromptsRef.current = drop(queuedPromptsRef.current);
      setQueuedPrompts(drop);
      const startedAt = Date.now();
      editStartedAtRef.current = startedAt;

      /** Put the message where it can be changed, unless something got there first. */
      const refillComposer = () => {
        if (
          !canRefillComposer({
            prompt: draftPromptRef.current,
            attachments: draftAttachmentsRef.current,
          })
        ) {
          pushToast(tr("chat.editComposerTaken"), "info");
          return;
        }
        persistFollowUpDraft(row.prompt, []);
        setRefill((prev) => ({ taskID: id, n: prev.n + 1 }));
      };

      startEdit({
        row,
        withdrawn: withdrawnRef.current,
        request: (promptID) => withdrawQueuedPrompt(id, promptID),
        relist: () => listQueuedPrompts(id),
        onSettled: (outcome) => {
          if (editStartedAtRef.current === startedAt) editStartedAtRef.current = 0;
          switch (outcome.kind) {
            case "withdrawn":
              refillComposer();
              return;
            case "stillQueued":
              applyQueueSnapshot(outcome.queue);
              pushToast(tr("chat.withdrawFailed"), "error");
              return;
            case "unknown":
              pushToast(tr("chat.withdrawFailed"), "error");
              setQueueReload((n) => n + 1);
              return;
            case "gone":
              pushToast(tr("chat.editAlreadyGone"), "info");
              return;
          }
        },
      });
    },
    [applyQueueSnapshot, id, persistFollowUpDraft, pushToast, tr],
  );

  const searchSourceFiles = useCallback(
    async (query: string) => {
      if (!task?.id) return [];
      return (await searchTaskSourceFiles(task.id, query)).files;
    },
    [task?.id],
  );

  async function onComposer(text: string, opts?: { interrupt?: boolean }) {
    if (!task) return;
    const sent = pendingSend(text, events);
    setPendingSends((current) => [...current, sent]);
    setUnseen(0);
    pinAfterSendRef.current = true;
    setSending(true);
    setAwaitingReply(true);
    const submittedDraft = draftPromptRef.current;
    const requestRevision = liveResources.currentRevision();
    const wasRunning = !isTerminal(task.status);
    // An interrupt declines whatever is waiting on the person; the toast says so.
    const declined = needsYou.length;
    try {
      const picked = composerModel.trim();
      const current = (task.model || "").trim();
      const currentPerm = normalizePermissionMode(task.permission_mode);
      const send: { model?: string; permission_mode?: string; interrupt?: boolean } = {};
      if (picked !== current) send.model = picked;
      if (composerPermissionMode !== currentPerm) send.permission_mode = composerPermissionMode;
      if (opts?.interrupt) send.interrupt = true;
      const t = await followUpPrompt(task.id, text, Object.keys(send).length ? send : undefined);
      liveResources.applyTaskSnapshot(t, requestRevision);
      if (draftPromptRef.current === submittedDraft) {
        clearFollowUpDraft(task.id);
        draftPromptRef.current = "";
        draftAttachmentsRef.current = [];
      }
      if (wasRunning) {
        if (opts?.interrupt) {
          pushToast(
            declined > 0
              ? tr("task.interruptedGuideDeclined", { count: String(declined) })
              : tr("task.interruptedGuide"),
            "info",
          );
        } else {
          queuedGuideSinceRef.current = Date.now();
          setQueuedGuide(true);
          setQueueReload((n) => n + 1);
        }
      }
    } catch (err) {
      setPendingSends((current) => current.filter((item) => item.id !== sent.id));
      const failure = err instanceof Error ? err : new Error(tr("task.sendFailed"));
      (failure as SubmitFailure).keepComposer = draftPromptRef.current !== submittedDraft;
      throw failure;
    } finally {
      setSending(false);
    }
  }

  async function onStop() {
    if (!task || isTerminal(task.status)) return;
    await runBusy(setStopping, "task.stopFailed", async () => {
      await runSnapshotMutation(() => cancelTask(task.id));
      pushToast(tr("task.stopped"), "info");
    });
  }

  async function onStopWorker(row: WorkerRow) {
    if (!task || workerStoppingKey) return;
    setWorkerStoppingKey(`${row.executionId}-${row.stepIndex}`);
    try {
      await cancelWorkerStep(task.id, row.executionId, row.stepIndex);
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 409)) {
        pushToast(errText(err, "task.workerCancelFailed"), "error");
      }
    } finally {
      setWorkerStoppingKey(null);
      void listWorkerSteps(task.id)
        .then((steps) => {
          if (taskIdRef.current === task.id) setWorkerSteps(steps);
        })
        .catch(() => {});
    }
  }

  async function onToggleArchive() {
    if (!task) return;
    const wasArchived = Boolean(task.archived_at);
    await runBusy(
      setArchiving,
      wasArchived ? "task.unarchiveFailed" : "task.archiveFailed",
      async () => {
        const updated = wasArchived ? await unarchiveTask(task.id) : await archiveTask(task.id);
        liveResources.applyMessage({ kind: "task_update", data: updated });
        pushToast(tr(wasArchived ? "task.unarchived" : "task.archived"), "info");
        if (!wasArchived && taskInFront(task.id)) leaveConversation();
      },
    );
  }

  async function onDelete() {
    if (!task) return;
    const title = taskDisplayTitle(task) || task.id;
    if (!window.confirm(tr("task.deleteConfirm") + (title ? `\n\n${title}` : ""))) return;
    await runBusy(setDeleting, "task.deleteFailed", async () => {
      await deleteTask(task.id);
      liveResources.applyMessage({ kind: "task_deleted", data: { id: task.id } });
      clearSessionScroll(task.id);
      clearFollowUpDraft(task.id);
      pushToast(tr("task.deleted"), "info");
      if (taskInFront(task.id)) leaveConversation();
    });
  }

  async function onRetry(fromSeq: number) {
    if (!task || !isTerminal(task.status) || actionBusy) return;
    setActionBusy(true);
    const requestRevision = liveResources.currentRevision();
    const eventReset = liveResources.resetTaskEvents(task.id);
    lastObservedEventSeq.current = 0;
    let retryAccepted = false;
    try {
      const t = await retryTask(task.id, { from_seq: fromSeq });
      retryAccepted = true;
      liveResources.applyTaskSnapshot(t, requestRevision);
      // Reload events after server truncated + re-seeded.
      const evs = await listEvents(task.id);
      liveResources.replaceTaskEvents(
        task.id,
        evs,
        eventReset.revision,
        t.event_epoch ?? eventReset.eventEpoch + 1,
      );
      pushToast(tr("task.retryDone"), "info");
    } catch (err) {
      if (!retryAccepted && err instanceof ApiError) {
        const restored = liveResources.restoreTaskEvents(eventReset);
        if (!restored) void liveResources.refreshTask(task.id, true);
      } else {
        void liveResources.refreshTask(task.id, true);
      }
      pushToast(errText(err, "task.retryFailed"), "error");
    } finally {
      setActionBusy(false);
    }
  }

  async function onFork(fromSeq: number) {
    if (!task || actionBusy) return;
    const origin = viewOrigin(task.id);
    await runBusy(setActionBusy, "task.forkFailed", async () => {
      // Snapshot branch at this user message (no auto-run). User continues in the new session.
      const t = await forkTask(task.id, { from_seq: fromSeq });
      pushToast(tr("task.forkDone"), "info");
      if (stillShowing(origin)) phonePush(navigate, location, `/tasks/${t.id}`);
    });
  }

  function syncPanelLink(panelKind: "files" | "pr", file: string | null, replace?: boolean) {
    showPanel(id, panelKind);
    writeWorkspaceSearch(
      patchWorkspaceLink(locationRef.current.search, { panel: panelKind, file }),
      replace ? { replace: true } : undefined,
    );
  }

  function onPanelSelectPath(filePath: string) {
    if (!task || routedId !== id) return;
    const next = toWorkspaceRelativePath(task.cwd, filePath);
    const file = !next || next === "." || selectedWorkspaceId ? null : next;
    writeWorkspaceSearch(
      patchWorkspaceLink(locationRef.current.search, { panel: "files", file }),
      next === "." ? { replace: true } : undefined,
    );
    if (file) setWorkspaceOpenPath(file);
  }

  function onOpenWorkspacePath(filePath: string): boolean {
    if (!task) return false;
    const next = toWorkspaceRelativePath(task.cwd, filePath);
    if (!next) {
      pushToast(tr("workspace.outsideWorkspace"), "error");
      return false;
    }
    notePanelBase();
    setWorkspaceOpenPath(next);
    // Bump the nonce so re-clicking the same path re-loads/focuses it.
    setWorkspaceOpenNonce((n) => n + 1);
    syncPanelLink("files", next === "." ? null : next);
    return true;
  }

  function canOpenWorkspacePath(filePath: string): boolean {
    if (!task) return false;
    return toWorkspaceRelativePath(task.cwd, filePath) != null;
  }

  function onQuickOpenPath(filePath: string) {
    if (!onOpenWorkspacePath(filePath)) return;
    setSelectedWorkspaceId(null);
  }

  const changedFiles = useMemo(() => extractChangedFiles(events), [events]);
  const publishDraft = useMemo(() => publishDraftFrom(events), [events]);

  function openPanelSurface(panelKind: "files" | "pr") {
    notePanelBase();
    syncPanelLink(panelKind, null);
  }

  /** Opening the panel is a place the reader can share: one history entry. */
  const openFilesPanel = () => openPanelSurface("files");
  const showPrSurface = () => openPanelSurface("pr");

  function closeFilesPanel() {
    hidePanel(id);
    const base = panelBaseIdx.current;
    const current = routeHistoryIndex(locationRef.current.pathname);
    if (base !== null && current !== null && current > base) {
      navigate(base - current);
    } else {
      writeWorkspaceSearch(
        patchWorkspaceLink(locationRef.current.search, null),
        current !== null ? { replace: true } : undefined,
      );
    }
    panelBaseIdx.current = null;
  }

  function showFilesSurface() {
    if (!task || routedId !== id) return;
    const open = workspaceOpenPath ? toWorkspaceRelativePath(task.cwd, workspaceOpenPath) : null;
    // "." is the checkout itself, not a file; the address names the list.
    syncPanelLink("files", open === "." ? null : open);
  }

  const toggleFilesPanel = () =>
    filesPanelOpen
      ? closeFilesPanel()
      : prSurfaceOpen || publishSurfaceOpen
        ? showFilesSurface()
        : openFilesPanel();

  const togglePrPanel = () => (prSurfaceOpen ? closeFilesPanel() : showPrSurface());

  function openPublishPanel() {
    notePanelBase();
    showPanel(id, "publish");
  }

  async function onDiscardAllChanges() {
    if (!task) return;
    if (task.workspace_mode && task.workspace_mode !== "worktree") {
      pushToast(tr("workspace.changed.discardUnavailable"), "error");
      return;
    }
    await runBusy(
      setReviewBusy,
      "workspace.changed.discardAllFailed",
      async () => {
        await restoreTaskWorkspace(task.id, 0);
        pushToast(tr("workspace.changed.discardAllDone"), "info");
      },
      true,
    );
  }

  const homeLink = (
    <Link
      to="/"
      onClick={(event) => {
        if (!isPhoneLayout() || keepsBrowserLink(event)) return;
        event.preventDefault();
        goBackToList(navigate);
      }}
      className="text-strong leading-5 text-kin-blue-ink"
    >
      {tr("task.home")}
    </Link>
  );

  if (loading && !task) {
    return (
      <div
        className={[
          "flex-1 flex min-h-0 flex-col items-center justify-center gap-4 bg-kin-bg px-6",
          wsStatus === "disconnected" ? "" : "max-md:pt-safe",
        ].join(" ")}
      >
        <div role="status" aria-label={tr("common.loading")} className="kin-wait-enter">
          <IosSpinner />
        </div>
        <SlowConnectHint show={slow} />
      </div>
    );
  }

  if (error && !task) {
    return (
      <div
        className={[
          "flex-1 px-6 pb-6 space-y-3",
          wsStatus === "disconnected" ? "" : "max-md:pt-safe",
        ].join(" ")}
      >
        {homeLink}
        <div
          className="rounded-xl border border-kin-red/40 bg-kin-red/10 px-4 py-3 text-strong leading-5 text-kin-red-ink"
          role="alert"
        >
          {error}
        </div>
      </div>
    );
  }

  if (!task) {
    return (
      <div
        className={[
          "flex-1 px-6 pb-6 space-y-3",
          wsStatus === "disconnected" ? "" : "max-md:pt-safe",
        ].join(" ")}
      >
        {homeLink}
        <div
          className="rounded-xl border border-[var(--kin-hairline)] bg-[var(--kin-fill)] px-4 py-3 text-strong leading-5 text-kin-secondary"
          role="status"
        >
          {tr("task.loadFailed")}
        </div>
      </div>
    );
  }

  const terminal = isTerminal(task.status);
  const anchoredIds = anchoredPendingIds(displayNeedsYou);
  const pendingSlots: Record<string, ReactNode> = {};
  for (const entry of displayNeedsYou) {
    if (anchoredIds.has(entry.id)) pendingSlots[entry.id] = renderPendingCard(entry);
  }
  const unanchored = displayNeedsYou.filter((entry) => !anchoredIds.has(entry.id));

  function renderPendingCard(entry: NeedsYouEntry & { decided?: boolean }) {
    const settled =
      entry.kind === "approval" && (entry.decided || entry.item.decision !== "pending");
    const focused = !settled && needsYou[focusIdx]?.id === entry.id;
    return (
      <div
        data-pending-id={entry.id}
        role="group"
        aria-label={
          settled
            ? undefined
            : tr(entry.kind === "approval" ? "approval.cardTitle" : "question.cardTitle")
        }
        tabIndex={-1}
        className="outline-none"
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.preventDefault();
          scrollRef.current?.focus();
        }}
      >
        {entry.kind === "approval" ? (
          <ApprovalCard
            approval={entry.item}
            focused={focused}
            busy={busy[entry.id] ?? null}
            onApprove={() => {
              if (!settled) void decideAndKeep(entry.id, "approved");
            }}
            onDeny={() => {
              if (!settled) void decideAndKeep(entry.id, "denied");
            }}
            onOpenPath={onOpenWorkspacePath}
            canOpenPath={canOpenWorkspacePath}
          />
        ) : (
          <UserQuestionCard
            question={entry.item}
            focused={focused}
            busy={Boolean(answerBusy[entry.id])}
            onAnswer={(body) => void onAnswer(entry.id, body)}
          />
        )}
      </div>
    );
  }

  function revealFirstPending() {
    const first = needsYou[0];
    if (!first) return;
    setFocusIdx(0);
    const el = scrollRef.current;
    if (!el) return;
    if (first.seq === null) {
      // No anchor: the card is painted at the end of the stream.
      jumpToBottom(el);
      return;
    }
    const target = findPendingNode(el, first.id);
    if (target) {
      target.scrollIntoView?.({ block: "nearest" });
      stickToBottomRef.current = false;
    }
  }
  const machine = remoteMachine(machines, task.executing_device_id);
  const panelCtx: PanelContext = {
    taskId: task.id,
    remote: machine !== null,
    desktop: isKinDesktop(),
  };
  const panel = resolvePanel(panelForView(shownPanel, id), panelCtx);
  const filesOpen = panel === "files";
  const prOpen = panel === "pr";
  const project = projectLabel(task.cwd);
  const degraded = wsStatus !== "connected" && !terminal;
  const taskMachine = findMachine(machines, task.executing_device_id);
  const taskAgents = catalogFor(taskMachine, agents);
  const taskMachineAgent =
    taskMachine && !taskMachine.isSelf
      ? taskMachine.agents.find((agent) => agent.id === task.agent)
      : undefined;
  const taskAgentMeta =
    taskAgents.find((agent) => agent.id === task.agent) ??
    taskAgents.find(
      (agent) => agent.family === agentFamily(task.agent || "", taskMachineAgent?.family),
    );
  const taskAgentModels = taskMachineAgent
    ? (taskMachineAgent.models ?? []).map((id) => ({ id, label: modelPickerLabel({ id }) }))
    : modelsForAgent(agents, task.agent || "");
  const hasModels = taskAgentModels.length > 0;
  const taskAgentModelSource = taskMachineAgent
    ? hasModels
      ? ("recommended" as const)
      : ("none" as const)
    : taskAgentMeta?.model_list_source;
  const taskAgentModelStatus = taskMachineAgent
    ? hasModels
      ? ("available" as const)
      : ("default_only" as const)
    : taskAgentMeta?.model_list_status;
  const taskRunsHere = !task.executing_device_id || taskMachine?.isSelf === true;
  const taskPermissionModes = permissionModesForAgent(
    taskMachineAgent ?? (taskRunsHere ? agents.find((a) => a.id === task.agent) : undefined),
    taskRunsHere,
  );
  const composerPermissionMode = taskPermissionModes.includes(composerPermission)
    ? composerPermission
    : "default";
  const hostAgentName = taskAgentMeta?.name ?? agentDisplayName(task.agent || "kin");
  const hostAgentAvatar = agentAvatarMeta(task.agent || "kin");
  const followUpDraft = getFollowUpDraft(task.id);

  function leaveConversation() {
    if (isPhoneLayout()) goBackToList(navigate);
    else navigate("/");
  }

  const sessionActions: ActionSheetRow[] = [
    { id: "find", label: tr("chat.find.menu"), onSelect: () => setFindOpen(true) },
    { id: "share", label: tr("task.share"), onSelect: () => setShareOpen(true) },
    {
      id: "find-file",
      label: tr("workspace.find.action"),
      onSelect: () => setFileFinderOpen(true),
    },
    { id: "files", label: tr("workspace.title"), onSelect: toggleFilesPanel },
    { id: "pr", label: tr("pr.title"), onSelect: togglePrPanel },
    ...(!terminal
      ? [
          {
            id: "stop",
            label: stopping ? tr("task.stopping") : tr("composer.stop"),
            destructive: true,
            disabled: stopping,
            onSelect: () => void onStop(),
          },
        ]
      : []),
    {
      id: "archive",
      label: task?.archived_at ? tr("task.unarchiveSession") : tr("task.archiveSession"),
      disabled: archiving,
      onSelect: () => void onToggleArchive(),
    },
    {
      id: "delete",
      label: tr("task.deleteSession"),
      destructive: true,
      disabled: deleting,
      onSelect: () => void onDelete(),
    },
  ];

  return (
    <div className="flex-1 min-w-0 min-h-0 flex flex-col lg:flex-row relative">
      <div ref={columnRef} className="flex-1 min-w-0 min-h-0 flex flex-col kin-surface-chat">
        <TaskHeader
          task={task}
          hostAgentName={hostAgentName}
          hostAgentAvatar={hostAgentAvatar}
          project={project}
          terminal={terminal}
          degraded={degraded}
          subagentsRunning={terminal ? 0 : subagentsRunning}
          filesOpen={filesOpen}
          prOpen={prOpen}
          panelOpen={panel !== null}
          archiving={archiving}
          deleting={deleting}
          stopping={stopping}
          onToggleWorkspace={toggleFilesPanel}
          onTogglePr={togglePrPanel}
          onShare={() => setShareOpen(true)}
          onToggleArchive={onToggleArchive}
          onDelete={onDelete}
          onStop={onStop}
          onBack={() => goBackToList(navigate)}
          onOpenActions={() => setActionsOpen(true)}
          topInset={wsStatus !== "disconnected"}
          onShowList={closeFilesPanel}
          compact={compact}
          phone={!wide}
          changedFileCount={changedFiles.length}
        />

        {/* The tablet's overflow is this same sheet; `anyWidth` keeps it
            visible above the phone breakpoint. */}
        {compact && (
          <ActionSheet
            open={actionsOpen}
            onClose={() => setActionsOpen(false)}
            anyWidth={wide}
            title={tr("task.sessionActions")}
            subtitle={
              project || machine ? (
                <span className="flex flex-col">
                  {project ? (
                    <span className="block truncate">
                      {[project, task?.workspace_branch].filter(Boolean).join(" · ")}
                    </span>
                  ) : null}
                  {machine ? (
                    <span className="block truncate">
                      {machine.known
                        ? tr("machine.runsOn", { name: machine.text })
                        : tr("machine.runsOnUnknown", { name: machine.text })}
                    </span>
                  ) : null}
                </span>
              ) : undefined
            }
            rows={sessionActions}
          />
        )}
        <ShareDialog open={shareOpen} onClose={() => setShareOpen(false)} taskId={task.id} />

        {/* One honest message, and only when the shell's reconnect strip is
            not already saying it; the content stays. */}
        {error && wsStatus !== "disconnected" && (
          <div
            className="flex-none border-b border-kin-red/30 bg-kin-red/10 px-4 py-2 text-body text-kin-red-ink"
            role="alert"
          >
            {error}
          </div>
        )}

        {/* The transcript slot; new activity is a row in the composer lane. */}
        <div className="flex-1 min-h-0 flex flex-col">
          {entryWait ? (
            <div
              role="region"
              aria-label={tr("task.transcript")}
              className="kin-wait-enter flex flex-1 min-h-0 flex-col items-center justify-center gap-4 px-6"
            >
              <div role="status" aria-label={tr("common.loading")}>
                <IosSpinner />
              </div>
            </div>
          ) : (
            <div
              ref={scrollRef}
              onScroll={onChatScroll}
              role="region"
              aria-label={tr("task.transcript")}
              tabIndex={-1}
              className={
                scrollReady
                  ? "flex-1 overflow-y-auto kin-scroll py-5 min-h-0 phone-approval-clearance outline-none"
                  : "flex-1 overflow-y-auto kin-scroll py-5 min-h-0 phone-approval-clearance invisible outline-none"
              }
            >
              <WorkerTimeline
                rows={workerRows}
                onOpenPath={onOpenWorkspacePath}
                canOpenPath={canOpenWorkspacePath}
                onStop={isTerminal(task.status) ? undefined : onStopWorker}
                stoppingKey={workerStoppingKey}
              />
              <ChatStream
                events={events}
                onOpenPath={onOpenWorkspacePath}
                canOpenPath={canOpenWorkspacePath}
                fallbackUserPrompt={fallbackPrompt.text}
                fallbackUserPromptImages={fallbackPrompt.images}
                messageScope={task.id}
                loading={!detail.loaded || !terminal || sending || awaitingReply}
                taskStatus={task.status}
                loadingSpeaker={task.agent || "kin"}
                hostSpeaker={task.agent || "kin"}
                hostModel={task.model}
                queuedSeqs={queuedSeqs}
                onUnqueue={onWithdrawQueued}
                onEditQueued={onEditQueued}
                queuePositions={queuePlaces}
                queueLength={queuedPrompts.length}
                onMoveQueued={onMoveQueued}
                pendingSlots={pendingSlots}
                showMessageActions={terminal}
                actionsBusy={actionBusy}
                onRetry={(seq) => void onRetry(seq)}
                onFork={(seq) => void onFork(seq)}
                findOpen={findOpen}
                onFindOpenChange={setFindOpen}
                findShortcut={active && panel === null && !fileFinderOpen}
                findSeed={findSeed}
                pendingUserMessages={pendingUserMessages}
                trailing={
                  <>
                    {unanchored.map((entry) => (
                      <div key={`${entry.kind}-${entry.id}`} className="mt-1">
                        {renderPendingCard(entry)}
                      </div>
                    ))}
                    {latestLimitHit && task && (
                      <div className="mt-2" key={`limit-${latestLimitHit.seq}`}>
                        <LimitCard
                          hit={latestLimitHit.payload}
                          wait={limitWait}
                          hostAgentId={task.agent || ""}
                          active={active}
                          agents={agents}
                          busy={limitBusy}
                          onWait={() => void onLimitAction("wait")}
                          onContinue={() => void onLimitAction("continue")}
                          onSwitch={(agentId) => void onLimitAction("switch", agentId)}
                          onDismiss={() => void onLimitAction("dismiss")}
                        />
                      </div>
                    )}
                    {needsYou.length > 0 && (
                      <p className="hidden sm:block text-center text-caption text-kin-muted mt-2">
                        <kbd className="px-1 border border-[var(--kin-hairline-strong)] rounded">
                          A
                        </kbd>{" "}
                        {tr("chat.approve")} ·{" "}
                        <kbd className="px-1 border border-[var(--kin-hairline-strong)] rounded">
                          D
                        </kbd>{" "}
                        {tr("chat.deny")}
                        {" · "}
                        {tr("question.hintKeys")}
                      </p>
                    )}
                    <div ref={bottomRef} />
                  </>
                }
              />
            </div>
          )}
        </div>

        <TaskComposerDock
          active={active}
          task={task}
          terminal={terminal}
          detailLoaded={detail.loaded}
          agents={agents}
          agentRoles={agentRoles}
          hostAgentName={hostAgentName}
          hostAgentAvatar={hostAgentAvatar}
          sending={sending}
          stopping={stopping}
          initialValue={followUpDraft.prompt}
          initialAttachments={followUpDraft.attachments}
          focusSignal={refill.taskID === task.id ? refill.n : wide && enteredFromSend ? 1 : 0}
          fileSearch={searchSourceFiles}
          onValueChange={(v) => persistFollowUpDraft(v)}
          onAttachmentsChange={(atts) => persistFollowUpDraft(draftPromptRef.current, atts)}
          onSubmit={onComposer}
          onStop={onStop}
          composerModel={composerModel}
          onComposerModelChange={setComposerModel}
          composerPermissionMode={composerPermissionMode}
          onComposerPermissionChange={setComposerPermission}
          taskAgentModels={taskAgentModels}
          taskAgentModelSource={taskAgentModelSource}
          taskAgentModelStatus={taskAgentModelStatus}
          taskPermissionModes={taskPermissionModes}
          transcriptModel={transcriptModel}
          usage={usage}
          usageLoading={usageLoading}
          machine={machine}
          waitingCount={needsYou.length}
          pendingIsApproval={needsYou[0]?.kind === "approval"}
          pendingCardOnScreen={pendingCardOnScreen}
          pendingApprovalBusy={needsYou[0] ? Boolean(busy[needsYou[0].id]) : false}
          onRevealFirstPending={revealFirstPending}
          unseen={unseen}
          showNewest={showNewest}
          queuedGuide={queuedGuide}
          queuedCount={queuedPrompts.length}
          onApproveFirstPending={() => {
            const first = needsYou[0];
            if (first) void decideAndKeep(first.id, "approved");
          }}
        />
      </div>

      <TaskPanels
        task={task}
        machine={machine}
        panel={panel}
        active={active}
        topInset={wsStatus !== "disconnected"}
        panelCtx={panelCtx}
        usage={usage}
        usageLoading={usageLoading}
        events={events}
        changedFiles={changedFiles}
        reviewBusy={reviewBusy}
        terminal={terminal}
        workspaceOpenPath={workspaceOpenPath}
        workspaceOpenNonce={workspaceOpenNonce}
        workspaceShowListNonce={workspaceShowListNonce}
        selectedWorkspaceId={selectedWorkspaceId}
        onSelectWorkspace={setSelectedWorkspaceId}
        onOpenPath={onOpenWorkspacePath}
        onPanelSelectPath={onPanelSelectPath}
        onOpenFilesPanel={openFilesPanel}
        onOpenPr={showPrSurface}
        onShowFiles={showFilesSurface}
        onKeepAll={() => void pushToast(tr("workspace.changed.keepAllDone"), "info")}
        onDiscardAll={onDiscardAllChanges}
        onPublish={openPublishPanel}
        onFindFile={() => setFileFinderOpen(true)}
        onSendFollowUp={(text) => onComposer(text)}
        onClosePanel={closeFilesPanel}
        publishDraft={publishDraft}
        onPublishRowChanged={() => void liveResources.refreshTask(task.id, true)}
      />

      {/*
        Last, so it is painted over the panels and sheets it can be opened
        from. Selecting a row is what opens the files panel — not the other way
        round — which is why it lives on the page and not inside the panel.
      */}
      <FileQuickOpen
        taskId={task.id}
        open={fileFinderOpen}
        onClose={() => setFileFinderOpen(false)}
        onOpenPath={onQuickOpenPath}
      />
    </div>
  );
}

/** Extract speaker from a raw event payload for awaitingReply detection. */
function parsePayloadSpeaker(payload: unknown): string | undefined {
  if (payload && typeof payload === "object") {
    const p = payload as Record<string, unknown>;
    if (typeof p.speaker === "string") return p.speaker;
    if (typeof p.role === "string") return p.role;
  }
  return undefined;
}
