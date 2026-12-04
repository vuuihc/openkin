import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useT } from "../../i18n/react";
import Button from "../ui/Button";
import TextArea from "../ui/TextArea";
import type { CommentAnchorState, DiffComment } from "./diffCommentAnchor";

const ROW_ACTION_CLASS = "min-h-11 sm:min-h-0 px-2 py-1 text-caption";

export type DiffCommentsTrayProps = {
  /** The conversation's saved comments, oldest first. */
  comments: DiffComment[];
  anchors?: Record<string, CommentAnchorState>;
  undo?: { comment: DiffComment; index: number } | null;
  /** Reveal and highlight the line a row points at. */
  onJump: (comment: DiffComment) => void;
  /** Remove one comment immediately — the page keeps it as an undo slot. */
  onDelete: (id: string) => void;
  /** Put an undone comment back at the position it held. */
  onRestore: (comment: DiffComment, index: number) => void;
  /** Save a row's new words; the anchor (path, hunk, quote, line) stays. */
  onEdit: (id: string, text: string) => void;
  /** Send the whole tray as one ordinary follow-up. Rejects on failure. */
  onSend: () => Promise<void>;
  /** Esc: close the tray and hand focus back to the diff. */
  onClose: () => void;
  returnFocus?: () => void;
};

export default function DiffCommentsTray({
  comments,
  anchors,
  undo,
  onJump,
  onDelete,
  onRestore,
  onEdit,
  onSend,
  onClose,
  returnFocus,
}: DiffCommentsTrayProps) {
  const tr = useT();
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [failed, setFailed] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [editEmpty, setEditEmpty] = useState(false);
  const rowsRef = useRef<Array<HTMLButtonElement | null>>([]);
  const pendingFocus = useRef<number | null>(null);
  const editFieldRef = useRef<HTMLTextAreaElement | null>(null);
  // Where focus goes once the editor closes — the row it belonged to.
  const focusRowAfterEdit = useRef<number | null>(null);
  // The delete that emptied the tray hands focus back to the diff, once.
  const focusDiffAfterEmpty = useRef(false);

  useEffect(() => {
    const index = pendingFocus.current;
    if (index === null) return;
    pendingFocus.current = null;
    rowsRef.current[Math.min(index, comments.length - 1)]?.focus();
  }, [comments]);

  useEffect(() => {
    if (comments.length > 0 || !focusDiffAfterEmpty.current) return;
    focusDiffAfterEmpty.current = false;
    returnFocus?.();
  }, [comments, returnFocus]);

  // Opening the editor starts a keyboard flow: the field takes focus.
  useEffect(() => {
    if (editingId === null) return;
    editFieldRef.current?.focus();
  }, [editingId]);

  useEffect(() => {
    if (editingId !== null) return;
    const index = focusRowAfterEdit.current;
    if (index === null) return;
    focusRowAfterEdit.current = null;
    rowsRef.current[index]?.focus();
  }, [editingId]);

  const send = async () => {
    if (sending) return;
    setSending(true);
    setFailed(false);
    try {
      await onSend();
      setSent(true);
      returnFocus?.();
    } catch {
      setFailed(true);
    } finally {
      setSending(false);
    }
  };

  const startEdit = (comment: DiffComment) => {
    setEditingId(comment.id);
    setEditDraft(comment.text);
    setEditEmpty(false);
  };

  const closeEditor = () => {
    const index = comments.findIndex((comment) => comment.id === editingId);
    focusRowAfterEdit.current = index === -1 ? null : index;
    setEditingId(null);
    setEditDraft("");
    setEditEmpty(false);
  };

  const saveEdit = () => {
    if (editingId === null) return;
    const text = editDraft.trim();
    if (!text) {
      // An edit may not empty a comment; the tray says so and keeps the box.
      setEditEmpty(true);
      return;
    }
    onEdit(editingId, text);
    closeEditor();
  };

  const undoDelete = () => {
    if (!undo) return;
    // The restored row is the one that should hold focus, at its old place.
    pendingFocus.current = undo.index;
    onRestore(undo.comment, undo.index);
  };

  // The one-line undo, shared by the full tray and the empty-tray state.
  const undoLine = undo ? (
    <div className="flex items-center gap-1.5 px-3 py-2 text-caption text-kin-secondary">
      <span>{tr("workspace.comments.deleted")}</span>
      <span aria-hidden="true">·</span>
      <Button
        variant="quiet"
        className="min-h-11 sm:min-h-0 px-2 py-1 text-caption"
        onClick={undoDelete}
      >
        {tr("workspace.comments.undo")}
      </Button>
    </div>
  ) : null;

  if (comments.length === 0) {
    if (undoLine) return undoLine;
    return sent ? (
      <p className="px-3 py-2 text-caption text-kin-green-ink">{tr("workspace.comments.sent")}</p>
    ) : null;
  }

  const runShortcut = (
    event: ReactKeyboardEvent<HTMLElement>,
    onCommit: () => void,
    onEscape: () => void,
  ): boolean => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onEscape();
      return true;
    }
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      event.stopPropagation();
      onCommit();
      return true;
    }
    return false;
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (editingId !== null) return;
    if (
      runShortcut(
        event,
        () => void send(),
        () => {
          onClose();
          returnFocus?.();
        },
      )
    ) {
      return;
    }
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    const stops = rowsRef.current.filter((row): row is HTMLButtonElement => Boolean(row));
    const index = stops.indexOf(document.activeElement as HTMLButtonElement);
    if (index === -1) return;
    event.preventDefault();
    stops[index + (event.key === "ArrowDown" ? 1 : -1)]?.focus();
  };

  return (
    <section
      aria-label={tr("workspace.comments.trayTitle")}
      className="flex-none flex flex-col border-t border-[var(--kin-hairline)] bg-[var(--kin-bg)]"
      onKeyDown={handleKeyDown}
    >
      <div className="flex items-center gap-2 px-3 py-2">
        <span className="text-caption font-semibold text-kin-secondary">
          {tr("workspace.comments.showTray", { count: comments.length })}
        </span>
        <Button
          className="ml-auto text-caption md:min-h-0 md:py-1 md:px-2"
          variant={editingId !== null ? "secondary" : "default"}
          disabled={sending || editingId !== null}
          isLoading={sending}
          title={editingId !== null ? tr("workspace.comments.sendBlockedByEdit") : undefined}
          onClick={() => void send()}
        >
          {sending
            ? tr("workspace.comments.sending")
            : tr("workspace.comments.send", { count: comments.length })}
        </Button>
      </div>
      {failed && (
        <p className="px-3 pb-1 text-caption text-kin-red-ink">
          {tr("workspace.comments.sendFailed")}
        </p>
      )}
      {undoLine}
      <ul className="max-h-64 overflow-y-auto kin-scroll">
        {comments.map((comment, index) => {
          const anchor = anchors?.[comment.id];
          const line = anchor?.line ?? comment.line;
          const stale = anchor?.stale === true;
          const editing = editingId === comment.id;
          return (
            <li
              key={comment.id}
              className="flex items-start gap-1 border-t border-[var(--kin-hairline)] px-1"
            >
              {editing ? (
                <div
                  className="flex-1 min-w-0 flex flex-col gap-1.5 px-2 py-2"
                  onKeyDown={(event) => void runShortcut(event, saveEdit, closeEditor)}
                >
                  <span className="font-mono text-caption text-kin-secondary">
                    {comment.path}:{line}
                  </span>
                  <TextArea
                    ref={editFieldRef}
                    label={tr("workspace.comments.fieldLabel")}
                    isLabelHidden
                    rows={2}
                    value={editDraft}
                    status={
                      editEmpty
                        ? { type: "error", message: tr("workspace.comments.empty") }
                        : undefined
                    }
                    onChange={(event) => {
                      setEditDraft(event.target.value);
                      if (editEmpty && event.target.value.trim()) setEditEmpty(false);
                    }}
                  />
                  <div className="flex items-center justify-end gap-2">
                    <Button variant="secondary" className={ROW_ACTION_CLASS} onClick={closeEditor}>
                      {tr("workspace.comments.cancel")}
                    </Button>
                    <Button className={ROW_ACTION_CLASS} onClick={saveEdit}>
                      {tr("workspace.comments.save")}
                    </Button>
                  </div>
                </div>
              ) : (
                <>
                  <Button
                    ref={(element) => {
                      rowsRef.current[index] = element;
                    }}
                    variant="quiet"
                    aria-label={
                      stale
                        ? tr("workspace.comments.staleRow", { path: comment.path, line })
                        : tr("workspace.comments.jumpToRow", { path: comment.path, line })
                    }
                    className="flex-1 min-w-0 min-h-11 sm:min-h-0 h-auto! flex-col items-start justify-start gap-0.5 px-2 py-2 text-left"
                    onClick={() => onJump(comment)}
                  >
                    {/* Astryx wraps `children` in its own row-direction label span,
                        so the stack has to be one child of our own. */}
                    <span className="flex w-full min-w-0 flex-col items-start gap-0.5">
                      <span className="font-mono text-caption text-kin-secondary">
                        {comment.path}:{line}
                      </span>
                      <span className="w-full truncate font-mono text-micro text-kin-muted">
                        {comment.quote === "" ? tr("workspace.comments.blankLine") : comment.quote}
                      </span>
                      {stale && (
                        <span className="flex w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                          <span className="rounded bg-[var(--kin-fill-strong)] px-1.5 py-0.5 text-micro font-semibold text-kin-secondary">
                            {tr("workspace.comments.stale")}
                          </span>
                          <span className="truncate font-mono text-micro text-kin-muted">
                            {comment.hunkHeader}
                          </span>
                        </span>
                      )}
                      <span className="w-full text-body text-kin-text whitespace-pre-wrap break-words">
                        {comment.text}
                      </span>
                    </span>
                  </Button>
                  <Button
                    variant="quiet"
                    aria-label={tr("workspace.comments.editRow", { path: comment.path, line })}
                    className={`flex-none ${ROW_ACTION_CLASS}`}
                    onClick={() => startEdit(comment)}
                  >
                    {tr("workspace.comments.edit")}
                  </Button>
                  <Button
                    variant="quiet-danger"
                    aria-label={tr("workspace.comments.deleteRow", { path: comment.path, line })}
                    className={`flex-none ${ROW_ACTION_CLASS}`}
                    onClick={() => {
                      if (comments.length === 1) focusDiffAfterEmpty.current = true;
                      else pendingFocus.current = index;
                      onDelete(comment.id);
                    }}
                  >
                    {tr("workspace.comments.delete")}
                  </Button>
                </>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
