import {
  Component,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import Editor, { DiffEditor, type Monaco } from "@monaco-editor/react";
import type { editor as MonacoEditor } from "monaco-editor";
import {
  formatBytes,
  writeTaskWorkspaceFile,
  writeWorkspaceFile,
  type TaskWorkspaceFileResponse,
  type WorkspaceFileResponse,
} from "../../api/client";
import { useT } from "../../i18n/react";
import { useCoarsePointer } from "../../hooks/useMediaQuery";
import { t as translate } from "../../i18n";
import type { FileDiffSnippet } from "../../lib/changedFiles";
import Markdown from "../Markdown";
import { IconCheck, IconChevron, IconX } from "../icons";
import Button from "../ui/Button";
import {
  anchorForLine,
  isChangedLine,
  reanchorComments,
  type DiffAnchor,
  type DiffComment,
  type ReanchoredComment,
} from "./diffCommentAnchor";
import OpenInMenu from "./OpenInMenu";
import { SegmentedToggle } from "./FilePreview";
import "./monacoSetup";

type Props = {
  path: string | null;
  file: TaskWorkspaceFileResponse | null;
  loading: boolean;
  error: string | null;
  /** When set, render a Monaco DiffEditor (original vs modified). */
  diff?: FileDiffSnippet | null;
  /** Task workspace root — used to resolve absolute path for "Open in…". */
  cwd?: string;
  /** Show keep/discard controls for the open file. */
  reviewActions?: boolean;
  reviewPrimary?: boolean;
  onKeep?: () => void;
  onDiscard?: () => void;
  actionsBusy?: boolean;
  /** Task id — required to persist edits. */
  taskId?: string;
  /** Selected generation id for generation-aware writes. */
  workspaceId?: string | null;
  /** Allow editing + saving the open file (plain view only, never diff). */
  editable?: boolean;
  /** Called with the server response after a successful save. */
  onSaved?: (updated: TaskWorkspaceFileResponse | WorkspaceFileResponse) => void;
  onCommentLine?: (anchor: DiffAnchor) => void;
  comments?: readonly DiffComment[];
  /** Called after every diff update with the saved comments' current lines. */
  onCommentsReanchored?: (results: ReanchoredComment[]) => void;
  focusLine?: { line: number; nonce: number; path?: string } | null;
};

type MdViewMode = "preview" | "code";
type DiffLayout = "inline" | "sideBySide";

const EDITOR_OPTIONS = {
  readOnly: true,
  minimap: { enabled: false },
  fontSize: 13,
  wordWrap: "on" as const,
  scrollBeyondLastLine: false,
  automaticLayout: true,
  renderLineHighlight: "none" as const,
  padding: { top: 12, bottom: 12 },
  scrollbar: {
    verticalScrollbarSize: 10,
    horizontalScrollbarSize: 10,
  },
};

const MD_EXT_RE = /\.(md|mdx|markdown|mkd|mkdn|mdown)$/i;
const HEADER_BTN_CLASS =
  "md:h-auto! md:min-h-0 md:py-1 md:px-2 text-caption [&>span>span]:flex [&>span>span]:items-center [&>span>span]:gap-2";

function isMarkdownPath(filePath: string | null | undefined): boolean {
  if (!filePath) return false;
  return MD_EXT_RE.test(filePath);
}

export default function CodeViewer({
  path,
  file,
  loading,
  error,
  diff,
  cwd,
  reviewActions = false,
  reviewPrimary = true,
  onKeep,
  onDiscard,
  actionsBusy = false,
  taskId,
  workspaceId,
  editable = false,
  onSaved,
  onCommentLine,
  comments,
  onCommentsReanchored,
  focusLine,
}: Props) {
  const t = useT();
  const coarseCommentEntries = useCoarsePointer() && Boolean(onCommentLine);
  const [draft, setDraft] = useState("");
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [saveError, setSaveError] = useState<string | null>(null);
  // Markdown files default to rendered preview; user can switch to source.
  const [mdView, setMdView] = useState<MdViewMode>("preview");
  // Diff defaults to same-file (inline) layout.
  const [diffLayout, setDiffLayout] = useState<DiffLayout>("inline");
  const serverContent = file?.content ?? "";
  const saveRef = useRef<(() => void) | null>(null);
  const diffEditorRef = useRef<MonacoEditor.IStandaloneDiffEditor | null>(null);
  const [diffLineChanges, setDiffLineChanges] = useState<MonacoEditor.ILineChange[] | null>(null);
  const [diffTrailingGhostLine, setDiffTrailingGhostLine] = useState<number | null>(null);
  const [cursorLine, setCursorLine] = useState(1);
  const monacoRef = useRef<Monaco | null>(null);
  const glyphsRef = useRef<MonacoEditor.IEditorDecorationsCollection | null>(null);
  const flashRef = useRef<MonacoEditor.IEditorDecorationsCollection | null>(null);
  const flashTimerRef = useRef<number | null>(null);
  const pendingFocusRef = useRef<{ line: number; nonce: number } | null>(null);
  const appliedFocusNonceRef = useRef(0);
  const revealLineRef = useRef<(line: number) => boolean>(() => false);
  const requestCommentRef = useRef<(line: number) => void>(() => {});
  const onCommentLineRef = useRef(onCommentLine);
  onCommentLineRef.current = onCommentLine;
  const commentsRef = useRef(comments);
  commentsRef.current = comments;
  const onCommentsReanchoredRef = useRef(onCommentsReanchored);
  onCommentsReanchoredRef.current = onCommentsReanchored;
  const pathRef = useRef(path);
  pathRef.current = path;

  // Reset draft + view modes when the open path changes.
  useEffect(() => {
    setDraft(serverContent);
    setSaveState("idle");
    setSaveError(null);
    setMdView("preview");
    setDiffLayout("inline");
    setDiffLineChanges(null);
    setDiffTrailingGhostLine(null);
    setCursorLine(1);
  }, [path]); // eslint-disable-line react-hooks/exhaustive-deps -- only on path change

  useEffect(() => {
    if (saveState === "idle" || saveState === "saved") {
      setDraft(serverContent);
      if (saveState === "saved") setSaveState("idle");
    }
  }, [serverContent]); // eslint-disable-line react-hooks/exhaustive-deps -- reading `saveState` is the point: depending on it would re-sync the draft every time the save state moves, which is while the user is typing

  // Drop the ref when the path changes so stale goToDiff calls never target a disposed instance.
  useEffect(() => {
    return () => {
      diffEditorRef.current = null;
      monacoRef.current = null;
      glyphsRef.current = null;
      flashRef.current?.clear();
      flashRef.current = null;
      if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
    };
  }, [path]);

  /** Reveal a modified line, flash it, and put keyboard focus there. */
  const revealLine = useCallback((line: number): boolean => {
    const editor = diffEditorRef.current;
    const monaco = monacoRef.current;
    const modified = editor?.getModifiedEditor();
    const model = modified?.getModel();
    if (!editor || !monaco || !modified || !model || line < 1 || line > model.getLineCount()) {
      return false;
    }
    modified.revealLineInCenter(line);
    modified.setPosition({ lineNumber: line, column: 1 });
    modified.focus();
    flashRef.current?.clear();
    flashRef.current = modified.createDecorationsCollection([
      {
        range: new monaco.Range(line, 1, line, model.getLineMaxColumn(line)),
        options: { isWholeLine: true, className: "kin-diff-comment-flash bg-kin-blue/20" },
      },
    ]);
    if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
    flashTimerRef.current = window.setTimeout(() => {
      flashRef.current?.clear();
      flashRef.current = null;
      flashTimerRef.current = null;
    }, 1400);
    return true;
  }, []);
  revealLineRef.current = revealLine;

  useEffect(() => {
    if (!focusLine || focusLine.nonce === appliedFocusNonceRef.current) return;
    if (focusLine.path && focusLine.path !== path) return;
    pendingFocusRef.current = focusLine;
    if (revealLine(focusLine.line)) {
      appliedFocusNonceRef.current = focusLine.nonce;
      pendingFocusRef.current = null;
    }
  }, [focusLine, path, revealLine]);

  const onDiffMount = useCallback(
    (editor: MonacoEditor.IStandaloneDiffEditor, monaco: Monaco) => {
      diffEditorRef.current = editor;
      monacoRef.current = monaco;
      const modified = editor.getModifiedEditor();
      let autoSelected = false;

      const applyLineChanges = () => {
        const changes = editor.getLineChanges();
        setDiffLineChanges(changes ?? []);
        const model = modified.getModel();
        const trailingGhostLine =
          model !== null && model.getLineContent(model.getLineCount()) === ""
            ? model.getLineCount()
            : null;
        setDiffTrailingGhostLine(trailingGhostLine);
        const isTrailingGhostLine = (line: number) => line === trailingGhostLine;
        if (!autoSelected && changes && changes.length > 0) {
          autoSelected = true;
          const first = changes.find((change) => change.modifiedEndLineNumber !== 0);
          const current = modified.getPosition()?.lineNumber ?? 1;
          if (first && !isChangedLine(changes, current)) {
            setCursorLine(first.modifiedStartLineNumber);
            modified.setPosition({ lineNumber: first.modifiedStartLineNumber, column: 1 });
          }
        }
        const report = onCommentsReanchoredRef.current;
        const saved = commentsRef.current;
        if (report && saved && saved.length > 0 && changes && changes.length > 0) {
          const currentPath = pathRef.current;
          if (model && currentPath) {
            report(
              reanchorComments(saved, {
                path: currentPath,
                lineChanges: changes,
                lines: model.getLinesContent(),
              }),
            );
          }
        }
        if (!onCommentLineRef.current) return;
        glyphsRef.current?.clear();
        glyphsRef.current = modified.createDecorationsCollection(
          (changes ?? [])
            .filter((change) => change.modifiedEndLineNumber !== 0)
            .flatMap((change) =>
              Array.from(
                {
                  length: change.modifiedEndLineNumber - change.modifiedStartLineNumber + 1,
                },
                (_, offset) => change.modifiedStartLineNumber + offset,
              )
                .filter((line) => !isTrailingGhostLine(line))
                .map((line) => ({
                  range: new monaco.Range(line, 1, line, 1),
                  options: {
                    glyphMarginClassName: "kin-diff-comment-glyph",
                    glyphMarginHoverMessage: {
                      value: translate("workspace.comments.actionHint"),
                    },
                  },
                })),
            ),
        );
      };
      applyLineChanges();

      const requestComment = (line: number | undefined) => {
        const changes = editor.getLineChanges();
        const model = modified.getModel();
        const currentPath = pathRef.current;
        if (!line || !path || !currentPath || !model || !onCommentLineRef.current) return;
        // The empty line after the file's last newline is not commentable.
        if (line === model.getLineCount() && model.getLineContent(line) === "") return;
        const anchor = anchorForLine({
          path: currentPath,
          line,
          lineContent: model.getLineContent(line),
          lineChanges: changes,
        });
        if (anchor) onCommentLineRef.current(anchor);
      };
      requestCommentRef.current = requestComment;

      modified.onDidChangeCursorPosition((event) => setCursorLine(event.position.lineNumber));
      modified.onMouseDown((event) => {
        if (event.target.type !== monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN) return;
        requestComment(event.target.position?.lineNumber);
      });
      modified.addCommand(monaco.KeyMod.Alt | monaco.KeyCode.KeyC, () => {
        requestComment(modified.getPosition()?.lineNumber);
      });
      const diffListener = editor.onDidUpdateDiff(() => applyLineChanges());

      const pending = pendingFocusRef.current;
      if (pending) {
        // One frame lets the diff's own layout settle before revealing.
        window.requestAnimationFrame(() => {
          if (revealLineRef.current(pending.line)) {
            appliedFocusNonceRef.current = pending.nonce;
            pendingFocusRef.current = null;
          }
        });
      }

      editor.onDidDispose?.(() => {
        diffListener.dispose();
        glyphsRef.current?.clear();
        glyphsRef.current = null;
      });
    },
    [path],
  );

  const goToHunk = useCallback((target: "next" | "previous") => {
    const ed = diffEditorRef.current;
    if (!ed) return;
    try {
      ed.goToDiff(target);
    } catch {
      // Editor may be mid-dispose during path switches.
    }
  }, []);

  const dirty = draft !== serverContent;

  const doSave = useCallback(async () => {
    if (!taskId || !path || saveState === "saving") return;
    setSaveState("saving");
    setSaveError(null);
    try {
      const updated = workspaceId
        ? await writeWorkspaceFile(taskId, workspaceId, path, draft)
        : await writeTaskWorkspaceFile(taskId, path, draft);
      setSaveState("saved");
      onSaved?.(updated);
    } catch (err) {
      setSaveState("error");
      setSaveError(err instanceof Error ? err.message : String(err));
    }
  }, [taskId, workspaceId, path, draft, saveState, onSaved]);

  saveRef.current = doSave;

  const onEditorMount = useCallback((editor: unknown, monaco: Monaco) => {
    const ed = editor as MonacoEditor.IStandaloneCodeEditor;
    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
      void saveRef.current?.();
    });
  }, []);

  const diffOptions = useMemo(
    () => ({
      ...EDITOR_OPTIONS,
      renderSideBySide: diffLayout === "sideBySide",
      originalEditable: false,
      readOnly: true,
      renderIndicators: true,
      ignoreTrimWhitespace: false,
      glyphMargin: Boolean(onCommentLine),
      ...(coarseCommentEntries ? { lineHeight: 44 } : {}),
    }),
    [diffLayout, onCommentLine, coarseCommentEntries],
  );

  if (!path) {
    return (
      <div className="h-full flex items-center justify-center text-strong leading-5 text-kin-muted px-6 text-center">
        {t("workspace.viewer.empty")}
      </div>
    );
  }

  // Prefer tool-derived diff when available; fall back to plain file view.
  const useDiff = Boolean(diff && (diff.original.length > 0 || diff.modified.length > 0));
  const isMd = isMarkdownPath(path);
  // Markdown preview is only available in plain (non-diff) view.
  const showMdPreview = isMd && !useDiff && mdView === "preview" && Boolean(file);
  const canEdit = Boolean(
    editable && taskId && file && !useDiff && !file.truncated && !(isMd && mdView === "preview"),
  );
  const showEditor = (Boolean(file) || useDiff) && (!error || loading);
  const showError = Boolean(error) && !loading;
  const showInitialLoading = loading && !file && !useDiff;
  const editorLoading = (
    <div className="h-full flex items-center justify-center text-strong leading-5 text-kin-muted">
      {t("workspace.viewer.loading")}
    </div>
  );
  const openRoot = file?.root || cwd || "";
  const cursorOnChangedLine = isChangedLine(diffLineChanges, cursorLine);
  const cursorOnCommentableLine = cursorOnChangedLine && cursorLine !== diffTrailingGhostLine;
  const modifiedContent =
    file?.content != null && file.content.length > 0 ? file.content : (diff?.modified ?? "");

  return (
    <div className="h-full min-h-0 flex flex-col">
      {/*
        One rule Monaco renders by class name. It lives here rather than in the
        global stylesheet because it exists only while this viewer does: the
        comment glyph in the diff's gutter. The flash that marks the line a
        tray row jumped to is the token class `bg-kin-blue/20` on the
        decoration itself.
      */}
      <style>{`
        .kin-diff-comment-glyph { cursor: pointer; }
        .kin-diff-comment-glyph::after {
          content: "💬";
          display: block;
          font-size: 11px;
          line-height: 19px;
          text-align: center;
          opacity: 0.65;
        }
        .kin-diff-comment-glyph:hover::after { opacity: 1; }
        .kin-diff-coarse-comments .kin-diff-comment-glyph { width: 44px !important; }
        .kin-diff-coarse-comments .kin-diff-comment-glyph::after { line-height: 44px; }
      `}</style>
      {/*
        Two compact rows, not one wrapping row. The file's own facts and the
        single review decision stay on top; every reading control sits below.
        Wrapped as one row, a 380px panel turned this header into three, and
        `保留` fell alone onto the last one — paid for out of the diff's own
        height.
      */}
      <div className="flex-none border-b border-[var(--kin-hairline)] px-3 py-2 text-caption text-kin-muted">
        <div className="flex items-center gap-2">
          <span className="font-mono text-kin-secondary truncate min-w-0" title={path}>
            {path}
          </span>
          {useDiff && (
            <span className="flex-none rounded bg-kin-blue/15 px-1.5 py-0.5 text-micro font-semibold uppercase tracking-label text-kin-blue-ink">
              {t("workspace.viewer.diff")}
            </span>
          )}
          {file && (
            <span className="flex-none tabular-nums">
              {formatBytes(file.size)}
              {file.truncated ? ` · ${t("workspace.viewer.truncated")}` : ""}
              {loading ? " · …" : ""}
            </span>
          )}
          {!file && loading && <span className="flex-none tabular-nums">…</span>}
          {editable && file?.truncated && !useDiff && (
            <span
              className="flex-none rounded bg-kin-orange/15 px-1.5 py-0.5 text-micro font-semibold uppercase tracking-label text-kin-orange-ink"
              title={t("workspace.viewer.readOnlyTruncated")}
            >
              {t("workspace.viewer.readOnlyTruncated")}
            </span>
          )}
          <div className="ml-auto flex flex-none items-center justify-end gap-2">
            {reviewActions &&
              path &&
              (
                [
                  {
                    variant: "secondary" as const,
                    onClick: onDiscard,
                    hint: t("workspace.changed.discardHint"),
                    label: t("workspace.changed.discard"),
                    icon: <IconX size={12} />,
                  },
                  {
                    variant: reviewPrimary ? ("default" as const) : ("secondary" as const),
                    onClick: onKeep,
                    hint: t("workspace.changed.keepHint"),
                    label: t("workspace.changed.keep"),
                    icon: <IconCheck size={12} />,
                  },
                ] as const
              ).map((action) => (
                <Button
                  key={action.label}
                  variant={action.variant}
                  disabled={actionsBusy}
                  onClick={() => action.onClick?.()}
                  title={action.hint}
                  aria-label={action.label}
                  className={HEADER_BTN_CLASS}
                >
                  {action.icon}
                  {action.label}
                </Button>
              ))}
            {canEdit && (
              <>
                {saveState === "error" && saveError && (
                  <span className="text-kin-red-ink" title={saveError}>
                    {t("workspace.viewer.saveFailed")}
                  </span>
                )}
                {saveState === "saved" && !dirty && (
                  <span className="text-kin-green-ink">{t("workspace.viewer.saved")}</span>
                )}
                <Button
                  variant="default"
                  disabled={!dirty || saveState === "saving"}
                  onClick={() => void doSave()}
                  title={t("workspace.viewer.save")}
                  aria-label={
                    saveState === "saving"
                      ? t("workspace.viewer.saving")
                      : t("workspace.viewer.save")
                  }
                  className={HEADER_BTN_CLASS}
                >
                  <IconCheck size={12} />
                  {saveState === "saving"
                    ? t("workspace.viewer.saving")
                    : t("workspace.viewer.save")}
                </Button>
              </>
            )}
          </div>
        </div>
        {/* Reading controls. Absent ones render nothing; `empty:hidden` keeps
            a plain file view from paying for the row's margin. */}
        <div className="mt-1 flex flex-wrap items-center gap-2 empty:hidden">
          {useDiff && (
            <SegmentedToggle
              value={diffLayout}
              onChange={setDiffLayout}
              ariaLabel={t("workspace.viewer.diffLayout")}
              options={[
                { value: "inline", label: t("workspace.viewer.diffInline"), title: t("workspace.viewer.diffInline") },
                { value: "sideBySide", label: t("workspace.viewer.diffSideBySide"), title: t("workspace.viewer.diffSideBySide") },
              ]}
            />
          )}
          {useDiff && (
            <div
              className="flex items-center gap-0.5 rounded-md border border-[var(--kin-hairline)] bg-[var(--kin-fill)] p-0.5"
              role="group"
              aria-label={t("workspace.viewer.diffNav")}
            >
              {(
                [
                  { target: "previous", label: t("workspace.viewer.prevHunk"), rotate: "-rotate-90" },
                  { target: "next", label: t("workspace.viewer.nextHunk"), rotate: "rotate-90" },
                ] as const
              ).map((nav) => (
                <Button
                  key={nav.target}
                  variant="quiet"
                  onClick={() => goToHunk(nav.target)}
                  title={nav.label}
                  aria-label={nav.label}
                  className="h-auto! p-1 rounded text-kin-muted! hover:text-kin-text! hover:bg-[var(--kin-fill-strong)]!"
                >
                  {/* Chevron points right by default; rotate for up/down. */}
                  <IconChevron size={13} className={nav.rotate} />
                </Button>
              ))}
            </div>
          )}
          {useDiff && onCommentLine && (
            <Button
              variant="quiet"
              className="h-auto! px-2 py-1 text-caption"
              disabled={!cursorOnCommentableLine}
              aria-label={t("workspace.comments.action")}
              title={
                cursorOnCommentableLine
                  ? t("workspace.comments.actionHint")
                  : t("workspace.comments.notChanged")
              }
              onClick={() => requestCommentRef.current(cursorLine)}
            >
              {t("workspace.comments.action")}
            </Button>
          )}
          {isMd && !useDiff && file && (
            <SegmentedToggle
              value={mdView}
              onChange={setMdView}
              ariaLabel={t("workspace.viewer.mdView")}
              options={[
                {
                  value: "preview",
                  label: t("workspace.viewer.preview"),
                  title: t("workspace.viewer.preview"),
                },
                {
                  value: "code",
                  label: t("workspace.viewer.code"),
                  title: t("workspace.viewer.code"),
                },
              ]}
            />
          )}
          <OpenInMenu root={openRoot} relativePath={path} />
        </div>
      </div>

      <div className="flex-1 min-h-0 relative">
        {showInitialLoading && (
          <div className="absolute inset-0 z-10 flex items-center justify-center text-strong leading-5 text-kin-secondary bg-[var(--kin-bg)]">
            {t("workspace.viewer.loading")}
          </div>
        )}
        {showError && !showEditor && (
          <div className="h-full flex items-center justify-center text-strong leading-5 text-kin-red-ink px-6 text-center">
            {error}
          </div>
        )}
        {/* A status fill takes the status foreground, and it is solid: white on
            the dark red is 3.0:1, near-black is 5.1:1, and the old 90% alpha
            pulled the fill toward the backdrop until even that was 4.3:1 — an
            error toast is the wrong place to be translucent. */}
        {showError && showEditor && (
          <div className="absolute top-2 left-1/2 -translate-x-1/2 z-10 rounded-md bg-kin-red px-3 py-1 text-body text-kin-on-status shadow-e2">
            {error}
          </div>
        )}
        {showEditor && useDiff && diff && (
          <MonacoSafe fallback={<FallbackPre text={diff.modified || diff.original} />}>
            {/* The key lives on the owner, not the inner DiffEditor: a layout
                or path remount must dispose the old models through the same
                cleanup as closing the panel. */}
            <OwnedDiffEditor
              key={`diff-${diffLayout}-${path}`}
              className={coarseCommentEntries ? "kin-diff-coarse-comments" : undefined}
              height="100%"
              theme="vs-dark"
              language={languageForPath(path)}
              original={diff.original}
              modified={modifiedContent}
              options={diffOptions}
              onMount={onDiffMount}
              loading={editorLoading}
            />
          </MonacoSafe>
        )}
        {showEditor && !useDiff && file && showMdPreview && (
          <div className="h-full overflow-auto kin-scroll px-5 py-4">
            {/* Prefer draft so unsaved Code-mode edits still preview correctly. */}
            <Markdown text={draft || file.content} />
          </div>
        )}
        {showEditor && !useDiff && file && !showMdPreview && (
          <MonacoSafe fallback={<FallbackPre text={file.content} />}>
            <Editor
              height="100%"
              theme="vs-dark"
              language={languageForPath(path)}
              value={canEdit ? draft : file.content}
              onChange={canEdit ? (next) => setDraft(next ?? "") : undefined}
              onMount={canEdit ? onEditorMount : undefined}
              options={canEdit ? { ...EDITOR_OPTIONS, readOnly: false } : EDITOR_OPTIONS}
              loading={editorLoading}
            />
          </MonacoSafe>
        )}
      </div>
    </div>
  );
}

type DiffEditorProps = ComponentProps<typeof DiffEditor>;

function OwnedDiffEditor({ onMount, ...props }: DiffEditorProps) {
  const editorRef = useRef<MonacoEditor.IStandaloneDiffEditor | null>(null);
  const modelsRef = useRef<MonacoEditor.IDiffEditorModel | null>(null);

  useEffect(() => {
    return () => {
      const editor = editorRef.current;
      const models = modelsRef.current;
      editorRef.current = null;
      modelsRef.current = null;
      if (!models) return;
      try {
        editor?.setModel(null);
      } catch {
        // The widget is already gone; its own cleanup left the models alone.
      }
      for (const model of [models.original, models.modified]) {
        if (model.isDisposed()) continue;
        try {
          model.dispose();
        } catch {
          // `isDisposed()` raced another owner; the model is gone either way.
        }
      }
    };
  }, []);

  return (
    <DiffEditor
      {...props}
      keepCurrentOriginalModel
      keepCurrentModifiedModel
      onMount={(editor, monaco) => {
        editorRef.current = editor;
        modelsRef.current = editor.getModel();
        onMount?.(editor, monaco);
      }}
    />
  );
}

function FallbackPre({ text }: { text: string }) {
  return (
    <pre className="h-full overflow-auto kin-scroll p-4 text-body font-mono text-kin-secondary whitespace-pre">
      {text}
    </pre>
  );
}

class MonacoSafe extends Component<
  { children: ReactNode; fallback: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (this.state.failed) return this.props.fallback;
    return this.props.children;
  }
}

const EXT_LANGUAGES: readonly (readonly [string[], string])[] = [
  [[".tsx", ".ts"], "typescript"],
  [[".jsx", ".js", ".mjs", ".cjs"], "javascript"],
  [[".go"], "go"],
  [[".rs"], "rust"],
  [[".py"], "python"],
  [[".json"], "json"],
  [[".md", ".mdx", ".markdown"], "markdown"],
  [[".css"], "css"],
  [[".html"], "html"],
  [[".xml"], "xml"],
  [[".java"], "java"],
  [[".kt"], "kotlin"],
  [[".sh", ".bash", ".zsh"], "shell"],
  [[".yml", ".yaml"], "yaml"],
  [[".sql"], "sql"],
  [[".toml"], "toml"],
  [[".ini"], "ini"],
];

function languageForPath(filePath: string): string {
  const name = filePath.toLowerCase();
  return EXT_LANGUAGES.find(([exts]) => exts.some((ext) => name.endsWith(ext)))?.[1] ?? "plaintext";
}
