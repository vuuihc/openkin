import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import {
  getTaskSourceChanges,
  getWorkspaceDiff,
  listTaskWorkspaces,
  type TaskEvent,
  type TaskWorkspaceFileResponse,
  type WorkspaceFileResponse,
  type WorkspaceGeneration,
} from "../../api/client";
import { useT } from "../../i18n/react";
import {
  changedFilesFromDiff,
  extractChangedFiles,
  extractFileDiff,
  sourceChangesFor,
  summarizeChangedFiles,
  type ChangedFile,
  type FileDiffSnippet,
} from "../../lib/changedFiles";
import WorkspaceGenerationPicker from "./WorkspaceGenerationPicker";
import { isKinDesktop } from "../../lib/desktop";
import {
  projectLabel,
  shortPath,
  toAbsoluteWorkspacePath,
  toWorkspaceRelativePath,
} from "../../lib/paths";
import { IconBack, IconPanel, IconSearch, IconSpinner, IconX } from "../icons";
import Button from "../ui/Button";
import Tabs from "../ui/Tabs";
import DeltaInline from "../changedFileFace";
import ChangedFilesList from "./ChangedFilesList";
import DiffCommentGutter from "./DiffCommentGutter";
import DiffCommentsTray from "./DiffCommentsTray";
import {
  formatDiffCommentsMessage,
  newCommentId,
  readDiffComments,
  writeDiffComments,
  type CommentAnchorState,
  type DiffAnchor,
  type DiffComment,
  type ReanchoredComment,
} from "./diffCommentAnchor";
import FileTree from "./FileTree";
import MediaPreview from "./MediaPreview";

import {
  effectiveCurrentWorkspaceID,
  readWorkspaceViewFile,
  resolveWorkspaceView,
  workspaceLifecycleRefreshKey,
  workspaceViewKey,
  workspaceViewFileBytesURL,
} from "./workspaceView";
import {
  DelimitedTablePane,
  DownloadPreview,
  FilePaneNotice,
  HtmlPreviewPane,
  HtmlViewToggle,
  ImagePreview,
} from "./FilePreview";
import { isHtmlPath } from "./htmlPreview";
import { previewKind, workspaceErrorMessage } from "./workspacePreview";
import { lensForPick } from "../../lib/workspaceLens";
import { isImeKeyEvent } from "../../lib/ime";
import { overlayOwnsKeyboard } from "../../lib/overlayOwnsKeyboard";
import { readStorage, writeStorage } from "../../lib/safeStorage";
import { useAppStore } from "../../store/appStore";

const CodeViewer = lazy(() => import("./CodeViewer"));

type Props = {
  taskId: string;
  cwd: string;
  active?: boolean;
  openPath?: string | null;
  /** Bumps each time the user re-opens a path (even the same one). */
  openNonce?: number;
  onSelectPath?: (path: string) => void;
  showListNonce?: number;
  onClose?: () => void;
  /** Task event stream — used to reconstruct edit diffs for highlighting. */
  events?: TaskEvent[];
  changedFiles?: ChangedFile[];
  /** Currently selected workspace generation ID (null = source / current project). */
  selectedWorkspaceId?: string | null;
  currentWorkspaceId?: string | null;
  /** Called when the user picks a different workspace generation. */
  onSelectWorkspace?: (id: string | null) => void;
  /** Isolated terminal task: enable keep/discard review actions. */
  reviewActions?: boolean;
  onDiscardAll?: () => void | Promise<void>;
  actionsBusy?: boolean;
  onFindFile?: () => void;
  onSendFollowUp?: (text: string) => Promise<void>;
  surface?: "files" | "pr" | "publish";
  prPane?: ReactNode;
  publishPane?: ReactNode;
  /** The PR tab was picked: the page opens the pull-request surface. */
  onOpenPr?: () => void;
  onOpenPublish?: () => void;
  onShowFiles?: () => void;
};

/** One comment box draft per file line, kept while the panel lives. */
function draftKeyFor(anchor: { path: string; line: number }): string {
  return `${anchor.path}:${anchor.line}`;
}

const SIDEBAR_WIDTH_KEY = "kin.workspace.sidebarWidth";
const DEFAULT_SIDEBAR_WIDTH = 320;
const MIN_SIDEBAR_WIDTH = 200;
const MAX_SIDEBAR_WIDTH = 560;
const SPLIT_MIN_WIDTH = 640;
const SOURCE_CHANGES_DEBOUNCE_MS = 400;

type DragState = {
  pointerId: number;
  startX: number;
  startWidth: number;
};

type WorkspaceGenerationResource = {
  taskId: string;
  refreshKey: string;
  generations: WorkspaceGeneration[];
  loading: boolean;
};

function readStoredSidebarWidth(): number {
  const raw = readStorage("local", SIDEBAR_WIDTH_KEY);
  if (!raw) return DEFAULT_SIDEBAR_WIDTH;
  const n = Number(raw);
  return Number.isFinite(n) ? clampSidebarWidth(n) : DEFAULT_SIDEBAR_WIDTH;
}

function clampSidebarWidth(value: number, containerWidth?: number): number {
  let max = MAX_SIDEBAR_WIDTH;
  if (containerWidth && containerWidth > 0) {
    // Keep at least ~280px for the viewer.
    max = Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, containerWidth - 280));
  }
  return Math.min(max, Math.max(MIN_SIDEBAR_WIDTH, Math.round(value)));
}

export default function WorkspacePanel({
  taskId,
  cwd,
  active = true,
  openPath,
  openNonce,
  onSelectPath,
  showListNonce,
  onClose,
  events,
  changedFiles: changedFilesProp,
  selectedWorkspaceId,
  currentWorkspaceId,
  onSelectWorkspace,
  reviewActions = false,
  onDiscardAll,
  actionsBusy = false,
  onFindFile,
  onSendFollowUp,
  surface = "files",
  prPane,
  publishPane,
  onOpenPr,
  onOpenPublish,
  onShowFiles,
}: Props) {
  const tr = useT();
  const lensPick = useAppStore((s) => s.lensPick);
  const pickWorkspaceLens = useAppStore((s) => s.pickWorkspaceLens);
  const generationRefreshKey = workspaceLifecycleRefreshKey(events, currentWorkspaceId);
  const [generationResource, setGenerationResource] = useState<WorkspaceGenerationResource>(() => ({
    taskId,
    refreshKey: generationRefreshKey,
    generations: [],
    loading: true,
  }));
  const generationResourceCurrent =
    generationResource.taskId === taskId && generationResource.refreshKey === generationRefreshKey;
  const generations = generationResourceCurrent ? generationResource.generations : [];
  const generationsLoading = !generationResourceCurrent || generationResource.loading;
  const effectiveCurrentWorkspaceId = effectiveCurrentWorkspaceID(currentWorkspaceId, generations);

  useEffect(() => {
    let cancelled = false;
    const setGen = (nextGenerations: WorkspaceGeneration[], nextLoading: boolean) =>
      setGenerationResource({
        taskId,
        refreshKey: generationRefreshKey,
        generations: nextGenerations,
        loading: nextLoading,
      });
    setGen([], true);
    listTaskWorkspaces(taskId)
      .then((next) => {
        if (!cancelled) setGen(next, false);
      })
      .catch(() => {
        if (!cancelled) setGen([], false);
      });
    return () => {
      cancelled = true;
    };
  }, [taskId, generationRefreshKey]);

  const workspaceView = useMemo(
    () => resolveWorkspaceView(selectedWorkspaceId, effectiveCurrentWorkspaceId, generations),
    [selectedWorkspaceId, effectiveCurrentWorkspaceId, generations],
  );
  const viewedWorkspaceId = workspaceView.kind === "generation" ? workspaceView.workspaceId : null;
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [diffComments, setDiffComments] = useState<DiffComment[]>(() => readDiffComments(taskId));
  const [commentAnchors, setCommentAnchors] = useState<Record<string, CommentAnchorState>>({});
  const [commentsTask, setCommentsTask] = useState(taskId);
  const [commentTarget, setCommentTarget] = useState<DiffAnchor | null>(null);
  const [commentDrafts, setCommentDrafts] = useState<Record<string, string>>({});
  const [commentsCollapsed, setCommentsCollapsed] = useState(false);
  const [commentsSent, setCommentsSent] = useState(false);
  const [commentUndo, setCommentUndo] = useState<{
    comment: DiffComment;
    index: number;
  } | null>(null);
  const [commentFocus, setCommentFocus] = useState<{
    line: number;
    nonce: number;
    path?: string;
  } | null>(null);
  const commentFocusNonce = useRef(0);
  const lastDiffLineRef = useRef(1);
  const [phoneView, setPhoneView] = useState<"list" | "file">("list");
  const [file, setFile] = useState<TaskWorkspaceFileResponse | WorkspaceFileResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tableAsCode, setTableAsCode] = useState(false);
  const [htmlAsCode, setHtmlAsCode] = useState(false);
  const [previewNonce, setPreviewNonce] = useState(0);
  const [dismissedPaths, setDismissedPaths] = useState<Set<string>>(() => new Set());
  const [genDiffFiles, setGenDiffFiles] = useState<ChangedFile[]>([]);
  const [genDiffLoaded, setGenDiffLoaded] = useState(false);
  const [sourceChanges, setSourceChanges] = useState<{
    taskId: string;
    files: ChangedFile[];
    truncated: boolean;
  } | null>(null);
  const requestRef = useRef(0);
  const asideRef = useRef<HTMLElement | null>(null);
  const backRef = useRef<HTMLButtonElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && rootRef.current && !rootRef.current.contains(active)) {
      returnFocusRef.current = active;
    }
  }, []);

  const [sidebarWidth, setSidebarWidth] = useState(readStoredSidebarWidth);
  const sidebarWidthRef = useRef(sidebarWidth);
  const dragRef = useRef<DragState | null>(null);
  const panesRef = useRef<HTMLDivElement>(null);
  const [panesWide, setPanesWide] = useState(true);
  useLayoutEffect(() => {
    if (surface !== "files") return;
    const el = panesRef.current;
    if (!el) return;
    const apply = () => {
      const width = el.clientWidth;
      setPanesWide(width === 0 || width >= SPLIT_MIN_WIDTH);
    };
    apply();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(apply);
    observer.observe(el);
    return () => observer.disconnect();
  }, [surface]);

  sidebarWidthRef.current = sidebarWidth;

  const persistSidebarWidth = useCallback(
    (value: number) => writeStorage("local", SIDEBAR_WIDTH_KEY, String(value)),
    [],
  );

  const updateSidebarWidth = useCallback(
    (value: number, persist = false) => {
      const container = panesRef.current?.clientWidth;
      const next = clampSidebarWidth(value, container);
      sidebarWidthRef.current = next;
      setSidebarWidth(next);
      if (persist) persistSidebarWidth(next);
      return next;
    },
    [persistSidebarWidth],
  );

  // Fetch generation-aware diff for the effective view, including auto mode.
  useEffect(() => {
    if (!viewedWorkspaceId) {
      setGenDiffFiles([]);
      return;
    }
    let cancelled = false;
    setGenDiffLoaded(false);
    getWorkspaceDiff(taskId, viewedWorkspaceId)
      .then((res) => {
        if (cancelled) return;
        setGenDiffFiles(
          changedFilesFromDiff(
            res.workspace_id ?? viewedWorkspaceId,
            res.generation ?? 0,
            res.changes,
          ),
        );
      })
      .catch(() => {
        if (cancelled) return;
        setGenDiffFiles([]);
      })
      .finally(() => {
        if (!cancelled) setGenDiffLoaded(true);
      });
    return () => {
      cancelled = true;
    };
  }, [taskId, viewedWorkspaceId]);

  const mutationKey = useMemo(() => {
    const files = changedFilesProp ?? extractChangedFiles(events ?? []);
    let newest = 0;
    for (const touched of files) {
      if (touched.seq > newest) newest = touched.seq;
    }
    return `${files.length}:${newest}`;
  }, [changedFilesProp, events]);

  useEffect(() => {
    if (viewedWorkspaceId) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      getTaskSourceChanges(taskId)
        .then((res) => {
          if (cancelled) return;
          setSourceChanges({
            taskId,
            files: changedFilesFromDiff(null, null, res.changes),
            truncated: res.truncated === true,
          });
        })
        .catch(() => {
        });
    }, SOURCE_CHANGES_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [taskId, viewedWorkspaceId, mutationKey]);

  const changedFiles = useMemo(() => {
    if (viewedWorkspaceId && genDiffLoaded) return genDiffFiles;
    const mine = sourceChangesFor(sourceChanges, taskId);
    if (!viewedWorkspaceId && mine) {
      return mine.files;
    }
    if (changedFilesProp) return changedFilesProp;
    if (!events || events.length === 0) return [] as ChangedFile[];
    return extractChangedFiles(events);
  }, [
    changedFilesProp,
    events,
    viewedWorkspaceId,
    genDiffFiles,
    genDiffLoaded,
    sourceChanges,
    taskId,
  ]);

  const visibleChangedFiles = useMemo(
    () =>
      changedFiles.filter(
        (f) => f.action !== "read" && f.action !== "other" && !dismissedPaths.has(f.path),
      ),
    [changedFiles, dismissedPaths],
  );
  const hasChanges = visibleChangedFiles.length > 0;

  const changedFilesKey = useMemo(
    () =>
      changedFiles
        .map((f) => `${f.action}:${f.path}:${f.seq}`)
        .sort()
        .join("|"),
    [changedFiles],
  );
  useEffect(() => {
    setDismissedPaths(new Set());
  }, [changedFilesKey]);

  const viewKey = workspaceViewKey(workspaceView);
  const lens = lensForPick(lensPick, taskId, viewKey, hasChanges);

  const [turnOnly, setTurnOnly] = useState(false);
  const turnFiles = useMemo(() => {
    const paths = currentRoundPaths(events);
    if (!paths) return null;
    const wanted = new Set(
      paths.map((path) => workspacePathKey(cwd, path)).filter((key): key is string => key !== null),
    );
    if (wanted.size === 0) return null;
    return visibleChangedFiles.filter((file) => {
      const key = workspacePathKey(cwd, file.path);
      return key !== null && wanted.has(key);
    });
  }, [cwd, events, visibleChangedFiles]);
  const scopeAvailable =
    !viewedWorkspaceId &&
    turnFiles !== null &&
    turnFiles.length > 0 &&
    turnFiles.length < visibleChangedFiles.length;
  useEffect(() => {
    if (!scopeAvailable) setTurnOnly(false);
  }, [scopeAvailable]);
  const showingTurn = turnOnly && scopeAvailable && lens === "changes";
  const summaryFiles = showingTurn && turnFiles ? turnFiles : visibleChangedFiles;
  const summaryStats = summarizeChangedFiles(summaryFiles);

  const loadFile = useCallback(
    async (path: string) => {
      const readPath = toWorkspaceRelativePath(cwd, path);
      const reqID = ++requestRef.current;
      setSelectedPath(path);
      setTableAsCode(false);
      setHtmlAsCode(false);
      setPhoneView("file");
      requestAnimationFrame(() => backRef.current?.focus());
      if (!readPath) {
        setFile(null);
        setLoading(false);
        setError(tr("workspace.viewer.readFailed"));
        return;
      }
      setLoading(true);
      setError(null);
      const kind = previewKind(readPath);
      if (kind === "image" || kind === "binary" || kind === "media") {
        setFile(null);
        setLoading(false);
        setPreviewNonce((nonce) => nonce + 1);
        return;
      }
      try {
        const next = await readWorkspaceViewFile(workspaceView, taskId, readPath);
        if (requestRef.current !== reqID) return;
        setFile(next);
      } catch (err) {
        if (requestRef.current !== reqID) return;
        setFile(null);
        setError(workspaceErrorMessage(err, tr("workspace.viewer.readFailed")));
      } finally {
        if (requestRef.current === reqID) {
          setLoading(false);
        }
      }
    },
    [cwd, taskId, tr, workspaceView],
  );

  const handledPulseRef = useRef<{ path: string; nonce: number | undefined } | null>(null);

  const selectFile = useCallback(
    (path: string) => {
      handledPulseRef.current = {
        path: toWorkspaceRelativePath(cwd, path) ?? path,
        nonce: openNonce,
      };
      onSelectPath?.(path);
      void loadFile(path);
    },
    [cwd, loadFile, onSelectPath, openNonce],
  );

  useEffect(() => {
    if (commentsTask === taskId) return;
    setDiffComments(readDiffComments(taskId));
    setCommentAnchors({});
    setCommentTarget(null);
    setCommentDrafts({});
    setCommentsCollapsed(false);
    setCommentsSent(false);
    setCommentUndo(null);
    setCommentFocus(null);
    setCommentsTask(taskId);
  }, [taskId, commentsTask]);

  useEffect(() => {
    if (commentsTask !== taskId) return;
    writeDiffComments(taskId, diffComments);
  }, [commentsTask, taskId, diffComments]);

  const focusDiffLine = useCallback((line: number, path?: string) => {
    commentFocusNonce.current += 1;
    setCommentFocus({ line, nonce: commentFocusNonce.current, path });
  }, []);

  const saveComment = useCallback(
    (text: string) => {
      if (!commentTarget) return;
      const saved: DiffComment = {
        ...commentTarget,
        id: newCommentId(),
        text,
        createdAt: Date.now(),
      };
      setDiffComments((current) => [...current, saved]);
      setCommentDrafts((current) => {
        const next = { ...current };
        delete next[draftKeyFor(commentTarget)];
        return next;
      });
      setCommentTarget(null);
      setCommentsCollapsed(false);
      // A new comment starts a new set: the old "sent" note no longer applies.
      setCommentsSent(false);
      // Focus goes back to the line the comment was written on.
      lastDiffLineRef.current = commentTarget.line;
      focusDiffLine(commentTarget.line, commentTarget.path);
    },
    [commentTarget, focusDiffLine],
  );

  const cancelComment = useCallback(
    (draft: string) => {
      if (!commentTarget) return;
      // Esc keeps the words: reopening the same line's box restores them.
      setCommentDrafts((current) => ({ ...current, [draftKeyFor(commentTarget)]: draft }));
      setCommentTarget(null);
      setCommentsCollapsed(false);
      focusDiffLine(commentTarget.line, commentTarget.path);
    },
    [commentTarget, focusDiffLine],
  );

  const reanchorCommentsForViewer = useCallback((results: ReanchoredComment[]) => {
    setCommentAnchors((current) => {
      let next: Record<string, CommentAnchorState> | null = null;
      for (const result of results) {
        const previous = current[result.id];
        if (previous && previous.line === result.line && previous.stale === result.stale) {
          continue;
        }
        next ??= { ...current };
        next[result.id] = { line: result.line, stale: result.stale };
      }
      return next ?? current;
    });
  }, []);

  const jumpToComment = useCallback(
    (comment: DiffComment) => {
      if (comment.path !== selectedPath) {
        onSelectPath?.(comment.path);
        void loadFile(comment.path);
      }
      const line = commentAnchors[comment.id]?.line ?? comment.line;
      lastDiffLineRef.current = line;
      focusDiffLine(line, comment.path);
    },
    [commentAnchors, focusDiffLine, loadFile, onSelectPath, selectedPath],
  );

  const deleteComment = useCallback(
    (id: string) => {
      const index = diffComments.findIndex((comment) => comment.id === id);
      const comment = diffComments[index];
      if (!comment) return;
      setCommentUndo({ comment, index });
      setDiffComments((current) => current.filter((item) => item.id !== id));
    },
    [diffComments],
  );

  const restoreComment = useCallback((comment: DiffComment, index: number) => {
    setDiffComments((current) => {
      if (current.some((item) => item.id === comment.id)) return current;
      const next = [...current];
      next.splice(Math.min(index, next.length), 0, comment);
      return next;
    });
    setCommentUndo(null);
  }, []);

  const editComment = useCallback((id: string, text: string) => {
    setDiffComments((current) =>
      current.map((comment) => (comment.id === id ? { ...comment, text } : comment)),
    );
  }, []);

  const sendComments = useCallback(async () => {
    if (!onSendFollowUp) throw new Error("follow-up send is not wired");
    const message = formatDiffCommentsMessage(
      diffComments,
      tr("workspace.comments.messageIntro"),
      tr("workspace.comments.blankLine"),
    );
    await onSendFollowUp(message);
    // Only after the send resolved: a rejection leaves every comment in place.
    setDiffComments([]);
    setCommentsSent(true);
    // A sent set cannot be resurrected by an undo that outlived it.
    setCommentUndo(null);
    writeDiffComments(taskId, []);
  }, [diffComments, onSendFollowUp, taskId, tr]);

  const resetFileSelection = useCallback(() => {
    requestRef.current += 1;
    setSelectedPath(null);
    setPhoneView("list");
    setFile(null);
    setLoading(false);
    setError(null);
    setTableAsCode(false);
  }, []);

  useEffect(() => {
    resetFileSelection();
    setGenDiffFiles([]);
    setSourceChanges(null);
    setTurnOnly(false);
  }, [cwd, taskId, workspaceView.kind, workspaceView.workspaceId, resetFileSelection]);

  useEffect(() => {
    if (!openPath) {
      handledPulseRef.current = null;
      return;
    }
    const handled = handledPulseRef.current;
    if (handled && handled.path === openPath && handled.nonce === openNonce) return;
    handledPulseRef.current = { path: openPath, nonce: openNonce };
    void loadFile(openPath);
  }, [openPath, openNonce, loadFile]);

  const handledShowListRef = useRef<number | null>(showListNonce ?? null);
  useEffect(() => {
    if (showListNonce === undefined) return;
    if (handledShowListRef.current === showListNonce) return;
    handledShowListRef.current = showListNonce;
    resetFileSelection();
  }, [showListNonce, resetFileSelection]);

  const preview = selectedPath ? previewKind(selectedPath) : "text";
  const fileBytes = useMemo(() => {
    if (!selectedPath || (preview !== "image" && preview !== "binary" && preview !== "media"))
      return null;
    const rel = toWorkspaceRelativePath(cwd, selectedPath);
    if (!rel) return null;
    return {
      preview: workspaceViewFileBytesURL(workspaceView, taskId, rel, "preview"),
      download: workspaceViewFileBytesURL(workspaceView, taskId, rel, "download"),
    };
  }, [selectedPath, preview, cwd, workspaceView, taskId]);

  const normalizedFile = useMemo(() => normalizeFileResponse(file), [file]);

  const binaryOpenIn = useMemo(() => {
    if (workspaceView.kind === "generation" || !selectedPath) return null;
    const relativePath = toWorkspaceRelativePath(cwd, selectedPath);
    const root = normalizedFile?.root || cwd;
    if (!relativePath || !root) return null;
    return toAbsoluteWorkspacePath(root, relativePath) ? { root, relativePath } : null;
  }, [workspaceView, selectedPath, cwd, normalizedFile]);

  const diff: FileDiffSnippet | null = useMemo(() => {
    if (!selectedPath || !events || events.length === 0) return null;
    return extractFileDiff(events, selectedPath);
  }, [events, selectedPath]);

  const enrichedDiff = useMemo(() => {
    if (!diff) return null;
    if (diff.source === "str_replace" && file?.content && diff.original && diff.modified) {
      if (file.content.includes(diff.modified)) {
        const idx = file.content.indexOf(diff.modified);
        const originalFull =
          file.content.slice(0, idx) +
          diff.original +
          file.content.slice(idx + diff.modified.length);
        if (originalFull !== file.content) {
          return {
            ...diff,
            original: originalFull,
            modified: file.content,
          };
        }
      }
      return diff;
    }
    if (diff.source === "write" && file?.content) {
      return { ...diff, modified: file.content };
    }
    return diff;
  }, [diff, file]);

  const focusFileList = useCallback((preferredRow?: HTMLElement | null) => {
    requestAnimationFrame(() => {
      const aside = asideRef.current;
      if (!aside) return;
      const target =
        (preferredRow?.isConnected && aside.contains(preferredRow) ? preferredRow : null) ??
        aside.querySelector<HTMLElement>('[data-selected="true"]') ??
        aside.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
      target?.focus();
      target?.scrollIntoView({ block: "nearest" });
    });
  }, []);

  const goBackToFiles = () => {
    setPhoneView("list");
    // The page's list-address arrival clears selection before the next frame.
    const preferredRow = asideRef.current?.querySelector<HTMLElement>('[data-selected="true"]');
    onSelectPath?.(cwd);
    focusFileList(preferredRow);
  };

  const restoreTriggerFocus = useCallback(() => {
    const target = returnFocusRef.current;
    if (target?.isConnected) target.focus();
  }, []);

  const closePanel = useCallback(() => {
    onClose?.();
    restoreTriggerFocus();
  }, [onClose, restoreTriggerFocus]);

  const surfaceRef = useRef(surface);
  useEffect(() => {
    if (surfaceRef.current === surface) return;
    surfaceRef.current = surface;
    if (document.activeElement !== document.body) return;
    const frame = window.requestAnimationFrame(() => {
      if (document.activeElement !== document.body) return;
      rootRef.current?.querySelector<HTMLElement>("[role=tab][aria-selected=true]")?.focus();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [surface]);

  const handlePanelKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape") return;
    if (isImeKeyEvent(event.nativeEvent)) return;
    if (event.defaultPrevented) return;
    if (overlayOwnsKeyboard()) return;
    if (surface === "files" && phoneView === "file" && !panesWide && selectedPath) {
      event.preventDefault();
      goBackToFiles();
      return;
    }
    if (!onClose) return;
    event.preventDefault();
    closePanel();
  };

  useEffect(() => {
    if (!showingTurn || !selectedPath || !turnFiles) return;
    if (turnFiles.some((file) => file.path === selectedPath)) return;
    resetFileSelection();
    if (!document.activeElement || document.activeElement === document.body) focusFileList();
  }, [showingTurn, turnFiles, selectedPath, focusFileList, resetFileSelection]);

  const strip = (
    <Tabs
      items={[
        {
          id: "changes",
          label: hasChanges
            ? tr("workspace.tabChangesCount", { count: summaryFiles.length })
            : tr("workspace.tabChanges"),
          disabled: !hasChanges,
        },
        { id: "files", label: tr("workspace.tabFiles") },
        { id: "pr", label: tr("pr.title"), disabled: !onOpenPr },
        ...(onOpenPublish ? [{ id: "publish", label: tr("publish.title") }] : []),
      ]}
      value={surface === "pr" ? "pr" : surface === "publish" ? "publish" : lens}
      onChange={(id) => {
        if (id === "pr") {
          onOpenPr?.();
          return;
        }
        if (id === "publish") {
          onOpenPublish?.();
          return;
        }
        if (id === "changes" || id === "files") {
          pickWorkspaceLens(taskId, viewKey, id);
          if (surface !== "files") onShowFiles?.();
        }
      }}
      ariaLabel={tr("workspace.sidebarTabs")}
      className="flex-1"
    />
  );

  const finderAction = onFindFile && (
    <Button
      variant="quiet"
      onClick={onFindFile}
      title={tr("workspace.find.actionHint")}
      aria-label={tr("workspace.find.action")}
      className="flex-none h-11 w-11 items-center justify-center p-0 text-kin-muted! sm:h-6 sm:w-6"
    >
      <IconSearch size={13} />
    </Button>
  );

  const closeAction = onClose && (
    <Button
      variant="quiet"
      onClick={closePanel}
      className="flex-none h-11 w-11 items-center justify-center p-0 text-kin-muted sm:h-6 sm:w-6"
      aria-label={
        surface === "pr"
          ? tr("pr.close")
          : surface === "publish"
            ? tr("publish.close")
            : tr("workspace.close")
      }
    >
      <IconX size={14} />
    </Button>
  );

  const endSidebarDrag = (
    event: React.PointerEvent<HTMLDivElement>,
    checkId: boolean,
  ) => {
    if (checkId) {
      const drag = dragRef.current;
      if (!drag || drag.pointerId !== event.pointerId) return;
    }
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    persistSidebarWidth(sidebarWidthRef.current);
  };

  const dismissSelected = () => {
    if (!selectedPath) return;
    setDismissedPaths((prev) => new Set(prev).add(selectedPath));
  };

  return (
    <div
      ref={rootRef}
      onKeyDown={handlePanelKeyDown}
      className="h-full min-h-0 flex flex-col bg-[var(--kin-inspector)]"
    >
      {surface !== "files" ? (
        <>
          <div className="flex-none flex items-center gap-1 border-b border-[var(--kin-hairline)] px-2 py-1.5">
            {strip}
            {finderAction}
            {closeAction}
          </div>
          <div className="min-w-0 flex-1 min-h-0">{surface === "pr" ? prPane : publishPane}</div>
        </>
      ) : (
        <>
      <div className="flex-none flex items-center gap-2 border-b border-[var(--kin-hairline)] px-3 py-2">
        {/* The narrow container's way back to the list. A wide container shows
            both panes at once, so there is nothing to go back to and the
            control is not drawn. */}
        {phoneView === "file" && !panesWide && (
          <Button
            ref={backRef}
            variant="quiet"
            onClick={goBackToFiles}
            title={tr("workspace.backToFiles")}
            aria-label={tr("workspace.backToFiles")}
            className="flex-none -ml-1 h-11 w-11 items-center justify-center p-0 text-kin-muted"
          >
            <IconBack size={16} />
          </Button>
        )}
        <IconPanel size={14} className="text-kin-muted flex-none" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="text-body font-semibold text-kin-text truncate">
              {tr("workspace.title")}
            </span>
            {onSelectWorkspace && (
              <WorkspaceGenerationPicker
                generations={generations}
                loading={generationsLoading}
                selectedId={viewedWorkspaceId}
                onChange={onSelectWorkspace}
              />
            )}
          </div>
          <div className="text-caption text-kin-muted font-mono truncate" title={cwd}>
            {projectLabel(cwd)} · {shortPath(cwd, 48)}
          </div>
        </div>
        {workspaceView.editable && reviewActions && onDiscardAll && (
          <Button
            variant="secondary"
            disabled={actionsBusy || !hasChanges}
            onClick={() => void onDiscardAll()}
            title={tr("workspace.changed.discardAllHint")}
            className="md:min-h-0 md:px-2.5 md:py-1 text-caption"
          >
            {tr("workspace.changed.discardAll")}
          </Button>
        )}
        {closeAction}
      </div>

      {/* Dual pane: sidebar (list/tree) | resizer | viewer. Side-by-side while
          this container is wide enough for both; stacked, one pane at a time,
          when it is not — the container, not the viewport, because the panel
          is a 380px column on a wide screen. */}
      <div
        ref={panesRef}
        data-phone-view={phoneView}
        data-panes={panesWide ? "split" : "stacked"}
        className={`flex-1 min-h-0 flex ${panesWide ? "flex-row" : "flex-col"}`}
      >
        <aside
          ref={asideRef}
          className={[
            phoneView === "file" && !panesWide ? "hidden" : "flex",
            "flex-col min-h-0 border-[var(--kin-hairline)] bg-[var(--kin-fill)]",
            panesWide
              ? "h-auto max-h-none w-[var(--ws-sidebar)] border-b-0 shrink-0"
              : "h-full w-full border-b",
          ].join(" ")}
          style={
            {
              ["--ws-sidebar" as string]: `${sidebarWidth}px`,
            } as CSSProperties
          }
        >
          <div className="flex-none flex items-center gap-1 px-2 py-1.5 border-b border-[var(--kin-hairline)]">
            {/* The one strip: the lenses and the panel's other surfaces, with
                the finder as an action beside them — never a tab that selects
                nothing. */}
            {strip}
            {finderAction}
          </div>
          {/*
            The answer to "what did this round do?", before any scrolling: how
            much changed and how many files, then which changes are in front.
            It belongs to the changes lens — the tree has nothing to summarize.
          */}
          {lens === "changes" && hasChanges && (
            <div
              data-testid="workspace-turn-summary"
              className="flex-none flex flex-wrap items-center gap-x-2 gap-y-1 px-3 py-1 border-b border-[var(--kin-hairline)] text-body md:text-caption"
            >
              <span className="flex-none font-mono tabular-nums text-kin-text">
                {summaryStats.hasStats ? (
                  <DeltaInline
                    additions={summaryStats.additions}
                    deletions={summaryStats.deletions}
                  />
                ) : (
                  <span className="font-sans text-kin-muted">
                    {tr("workspace.changed.noLineDelta")}
                  </span>
                )}
              </span>
              <span className="flex-none text-kin-muted">
                {tr("chat.evidence.files", { count: summaryFiles.length })}
              </span>
              {scopeAvailable && (
                <span className="ml-auto flex flex-none items-center gap-0.5 rounded-lg bg-kin-elevated/50 p-0.5 md:rounded-md md:bg-transparent md:p-0">
                  {(
                    [
                      { turn: false, label: tr("workspace.tabChanges") },
                      { turn: true, label: tr("chat.evidence.title"), title: tr("chat.evidence.scope") },
                    ] as const
                  ).map((item) => {
                    const activeBtn = showingTurn === item.turn;
                    return (
                      <Button
                        key={String(item.turn)}
                        variant="quiet"
                        aria-pressed={activeBtn}
                        title={"title" in item ? item.title : undefined}
                        onClick={() => setTurnOnly(item.turn)}
                        className={[
                          "rounded-md px-3 py-1.5 text-body md:px-2 md:py-0.5 md:text-caption",
                          activeBtn ? "bg-kin-elevated! shadow-e1" : "text-kin-muted!",
                        ].join(" ")}
                      >
                        {item.label}
                      </Button>
                    );
                  })}
                </span>
              )}
            </div>
          )}
          {lens === "changes" &&
            !viewedWorkspaceId &&
            sourceChangesFor(sourceChanges, taskId)?.truncated === true && (
              <div className="flex-none px-3 py-1.5 text-caption text-kin-muted border-b border-[var(--kin-hairline)]">
                {tr("workspace.changed.truncated")}
              </div>
            )}
          <div className="flex-1 min-h-0">
            {lens === "changes" ? (
              <ChangedFilesList
                files={summaryFiles}
                selectedPath={selectedPath}
                onSelect={selectFile}
              />
            ) : (
              <FileTree
                taskId={taskId}
                selectedPath={selectedPath}
                openPath={openPath}
                openNonce={openNonce}
                onSelect={selectFile}
                view={workspaceView}
              />
            )}
          </div>
        </aside>

        {/* Horizontal resize handle — only while the two panes are side by side. */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label={tr("workspace.resizeSidebar")}
          aria-valuenow={sidebarWidth}
          aria-valuemin={MIN_SIDEBAR_WIDTH}
          aria-valuemax={MAX_SIDEBAR_WIDTH}
          tabIndex={0}
          className={`${panesWide ? "block" : "hidden"} flex-none w-1.5 cursor-col-resize border-r border-[var(--kin-hairline)] hover:bg-[var(--kin-fill-strong)] active:bg-kin-blue/15 transition-colors`}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            dragRef.current = {
              pointerId: event.pointerId,
              startX: event.clientX,
              startWidth: sidebarWidthRef.current,
            };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={(event) => {
            const drag = dragRef.current;
            if (!drag || drag.pointerId !== event.pointerId) return;
            updateSidebarWidth(drag.startWidth + (event.clientX - drag.startX));
          }}
          onPointerUp={(event) => endSidebarDrag(event, true)}
          onPointerCancel={(event) => endSidebarDrag(event, false)}
          onKeyDown={(event) => {
            const step = event.shiftKey ? 32 : 12;
            const widthActions: Record<string, number> = {
              ArrowLeft: sidebarWidthRef.current - step,
              ArrowRight: sidebarWidthRef.current + step,
              Home: MIN_SIDEBAR_WIDTH,
              End: MAX_SIDEBAR_WIDTH,
            };
            const target = widthActions[event.key];
            if (target === undefined) return;
            event.preventDefault();
            updateSidebarWidth(target, true);
          }}
          onDoubleClick={() => updateSidebarWidth(DEFAULT_SIDEBAR_WIDTH, true)}
        />

        <div
          data-pane="viewer"
          className={[
            panesWide || phoneView === "file" ? "flex" : "hidden",
            "flex-1 min-w-0 min-h-0 overflow-hidden bg-[var(--kin-bg)] flex-col",
          ].join(" ")}
        >
          <div className="flex-1 min-h-0 flex flex-col">
            {(() => {
              if (!selectedPath) {
                return (
                  <div className="h-full flex items-center justify-center text-strong leading-5 text-kin-muted px-6 text-center">
                    {tr("workspace.viewer.empty")}
                  </div>
                );
              }
              if (error && !loading) {
                return (
                  <FilePaneNotice
                    kind="error"
                    action={
                      toWorkspaceRelativePath(cwd, selectedPath) ? (
                        <Button
                          variant="secondary"
                          onClick={() => loadFile(selectedPath)}
                          className="min-h-11 px-3 text-body"
                        >
                          {tr("workspace.viewer.retry")}
                        </Button>
                      ) : undefined
                    }
                  >
                    {error}
                  </FilePaneNotice>
                );
              }
              const previewKey = `${selectedPath}:${previewNonce}`;
              if (fileBytes) {
                if (preview === "image") {
                  return <ImagePreview key={previewKey} name={selectedPath} previewURL={fileBytes.preview} downloadURL={fileBytes.download} />;
                }
                if (preview === "media") {
                  return active ? (
                    <MediaPreview
                      key={previewKey}
                      name={selectedPath}
                      previewURL={fileBytes.preview}
                      downloadURL={fileBytes.download}
                      openIn={binaryOpenIn ?? undefined}
                      canRetry={Boolean(toWorkspaceRelativePath(cwd, selectedPath))}
                    />
                  ) : null;
                }
                if (preview === "binary") {
                  return (
                    <DownloadPreview
                      key={previewKey}
                      name={selectedPath}
                      downloadURL={fileBytes.download}
                      message={tr(isKinDesktop() && binaryOpenIn ? "workspace.viewer.binaryHintDesktop" : "workspace.viewer.binaryHint")}
                      openIn={binaryOpenIn ?? undefined}
                    />
                  );
                }
              }
              if (preview === "table" && !tableAsCode) {
                return (
                  <DelimitedTablePane
                    path={selectedPath}
                    content={file?.content ?? null}
                    loading={loading}
                    error={error}
                    truncated={file?.truncated ?? false}
                    onShowCode={() => setTableAsCode(true)}
                  />
                );
              }
              if (preview === "text" && isHtmlPath(selectedPath) && !htmlAsCode) {
                return (
                  <HtmlPreviewPane
                    path={selectedPath}
                    content={file?.content ?? null}
                    size={file?.size ?? null}
                    openRoot={normalizedFile?.root || cwd}
                    loading={loading}
                    error={error}
                    truncated={file?.truncated ?? false}
                    onShowCode={() => setHtmlAsCode(true)}
                  />
                );
              }
              return (
                <>
                  {preview === "text" && isHtmlPath(selectedPath) && (
                    <div className="flex-none px-3 pt-2">
                      <HtmlViewToggle view="code" onChange={(view) => setHtmlAsCode(view === "code")} />
                    </div>
                  )}
                  <div className="flex-1 min-h-0 min-w-0">
                    <Suspense fallback={<ViewerLoading />}>
                      <CodeViewer
                        path={selectedPath}
                        file={normalizedFile}
                        loading={loading}
                        error={error}
                        diff={enrichedDiff}
                        cwd={cwd}
                        taskId={taskId}
                        workspaceId={workspaceView.kind === "generation" ? workspaceView.workspaceId : null}
                        editable={workspaceView.editable}
                        onSaved={(updated) => setFile(updated)}
                        reviewActions={workspaceView.editable && reviewActions && Boolean(selectedPath)}
                        reviewPrimary={diffComments.length === 0}
                        actionsBusy={actionsBusy}
                        onKeep={dismissSelected}
                        onDiscard={dismissSelected}
                        onCommentLine={(anchor) => {
                          lastDiffLineRef.current = anchor.line;
                          setCommentTarget(anchor);
                          setCommentsCollapsed(false);
                        }}
                        comments={diffComments}
                        onCommentsReanchored={reanchorCommentsForViewer}
                        focusLine={commentFocus}
                      />
                    </Suspense>
                  </div>
                </>
              );
            })()}
          </div>
          {/* The comment box docks over the bottom of the diff, then the tray
              of everything saved for this conversation. Both are ordinary
              React next to the editor, so the phone gets the same surface at
              full width and every target keeps its 44px floor. */}
          {commentTarget && (
            <DiffCommentGutter
              anchor={commentTarget}
              initialDraft={commentDrafts[draftKeyFor(commentTarget)] ?? ""}
              onSave={saveComment}
              onCancel={cancelComment}
            />
          )}
          {(diffComments.length > 0 || commentUndo) &&
            (commentsCollapsed && diffComments.length > 0 ? (
              <div className="flex-none border-t border-[var(--kin-hairline)] px-3 py-1">
                <Button
                  variant="quiet"
                  className="text-caption"
                  onClick={() => setCommentsCollapsed(false)}
                >
                  {tr("workspace.comments.showTray", { count: diffComments.length })}
                </Button>
              </div>
            ) : (
              <DiffCommentsTray
                comments={diffComments}
                anchors={commentAnchors}
                undo={commentUndo}
                onJump={jumpToComment}
                onDelete={deleteComment}
                onRestore={restoreComment}
                onEdit={editComment}
                onSend={sendComments}
                onClose={() => setCommentsCollapsed(true)}
                returnFocus={() => focusDiffLine(lastDiffLineRef.current)}
              />
            ))}
          {diffComments.length === 0 && commentsSent && (
            <p className="px-3 py-2 text-caption text-kin-green-ink">
              {tr("workspace.comments.sent")}
            </p>
          )}
        </div>
      </div>
        </>
      )}
    </div>
  );
}

/** Shown while the editor chunk is still downloading. */
function ViewerLoading() {
  const t = useT();
  return (
    <div
      role="status"
      className="flex flex-1 items-center justify-center gap-2 text-strong text-kin-muted"
    >
      <IconSpinner size={14} strokeWidth={2} />
      {t("workspace.viewer.loading")}
    </div>
  );
}

/** Normalize WorkspaceFileResponse to TaskWorkspaceFileResponse shape for CodeViewer. */
function normalizeFileResponse(
  f: TaskWorkspaceFileResponse | WorkspaceFileResponse | null,
): TaskWorkspaceFileResponse | null {
  if (!f) return null;
  // TaskWorkspaceFileResponse has root, path, size, truncated, content
  if ("root" in f) return f as TaskWorkspaceFileResponse;
  // WorkspaceFileResponse has workspace_id, generation, view, path, size, truncated, content
  const wf = f as WorkspaceFileResponse;
  return {
    root: "",
    path: wf.path,
    size: wf.size,
    truncated: wf.truncated ?? false,
    content: wf.content,
  };
}

function workspacePathKey(cwd: string, path: string): string | null {
  const relative = toWorkspaceRelativePath(cwd, path);
  return relative && relative !== "." ? relative : null;
}

function currentRoundPaths(events: TaskEvent[] | undefined): string[] | null {
  if (!events || events.length === 0) return null;
  let boundary: number | null = null;
  const consider = (seq: number) => {
    if (boundary === null || seq > boundary) boundary = seq;
  };
  for (const event of events) {
    const payload = (event.payload ?? {}) as Record<string, unknown>;
    if (event.type === "message" && (payload.speaker === "user" || payload.role === "user")) {
      consider(event.seq);
      continue;
    }
    const toSeq = payload.to_seq;
    if (event.type === "round_changed" && typeof toSeq === "number") consider(toSeq);
  }
  if (boundary === null) return null;
  const afterSeq = boundary;
  const files = extractChangedFiles(events.filter((event) => event.seq > afterSeq));
  return files.length > 0 ? files.map((file) => file.path) : null;
}
