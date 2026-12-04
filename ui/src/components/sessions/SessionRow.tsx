import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { useT } from "../../i18n/react";
import { agentAvatarMeta, agentDisplayName } from "../../lib/agentMention";
import { isImeKeyEvent } from "../../lib/ime";
import type { PendingCounts } from "../../lib/pendingCounts";
import type { PhoneSessionRow } from "../../lib/phoneSessionBuckets";
import { formatRelativeTime } from "../../lib/relativeTime";
import { rowSelectable } from "../../lib/sessionSelection";
import { sessionStatusDotClass } from "../../lib/sessionViewed";
import { taskCardStatusView } from "../../lib/taskCardStatus";
import HighlightedText from "../HighlightedText";
import {
  IconArchive,
  IconCheck,
  IconMore,
  IconPencil,
  IconPin,
  IconRestore,
  IconTrash,
  IconX,
} from "../icons";
import SessionRowActions, {
  sessionRowActionsWidth,
  type SessionRowActionMode,
} from "../mobile/SessionRowActions";
import SwipeReveal, { type SwipeReorder } from "../mobile/SwipeReveal";
import ActionSheet, { type ActionSheetRow } from "../ui/ActionSheet";
import Button from "../ui/Button";
import Menu, { type MenuItem } from "../ui/Menu";
import type { SessionScopeFilter } from "../ui/SessionFilters";
import TextInput from "../ui/TextInput";

export type SessionRowProps = {
  row: PhoneSessionRow;
  deviceLabel: string;
  query: string;
  now: number;
  viewedIds: ReadonlySet<string>;
  pending: PendingCounts;
  active: boolean;
  onOpen: () => void;
  shell: "sidebar" | "page";
  coarse: boolean;
  selectionMode: boolean;
  selectionLocked: boolean;
  selected: boolean;
  onToggleSelect: () => void;
  onStartSelection: () => void;
  onExitSelection: () => void;
  swipeOpen: boolean;
  onSwipeOpenChange: (open: boolean) => void;
  pinned: boolean;
  onPin: () => void;
  onRename: (title: string) => void;
  onArchive: () => void;
  onDelete: () => void;
  onRestore: () => void;
  scope: SessionScopeFilter;
  /** True while Alt+↑/↓ would move this row; the row then carries the hint. */
  reorderHint?: boolean;
  reorder?: SwipeReorder;
  /** This row is the one currently being dragged. */
  dragging?: boolean;
  /** How far the dragged row follows the finger, in px. */
  dragOffsetY?: number;
};

const TONE_STATUS_KEY: Record<string, string> = {
  running: "sessions.statusRunning",
  failed: "sessions.statusFailed",
  completed: "sessions.statusSucceeded",
  canceled: "sessions.statusCanceled",
};

function resolveTaskStatus(
  status: string | undefined,
  tone: string | undefined,
  routineRun: boolean,
  tr: ReturnType<typeof useT>,
): string {
  if (tone === "approval") {
    return tr(
      status === "waiting_input" ? "sessions.statusWaitingInput" : "sessions.statusWaitingApproval",
    );
  }
  if (tone === "running" || tone === "failed") return tr(TONE_STATUS_KEY[tone]);
  if (routineRun) return tr("sessions.routineRun");
  return tone && TONE_STATUS_KEY[tone] ? tr(TONE_STATUS_KEY[tone]) : "";
}
export default function SessionRow(props: SessionRowProps) {
  const {
    row, deviceLabel, now, viewedIds, pending, active, onOpen, shell, coarse,
    selectionMode, selectionLocked, selected, onToggleSelect, onStartSelection, onExitSelection,
    swipeOpen, onSwipeOpenChange, pinned, onPin, onRename, onArchive, onDelete, onRestore,
    scope, query, reorderHint = false, reorder, dragging = false, dragOffsetY = 0,
  } = props;
  const tr = useT();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [draftTitle, setDraftTitle] = useState("");
  const [renameError, setRenameError] = useState(false);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const shellRef = useRef<HTMLElement | null>(null);
  const returnFocusToShell = useRef(false);
  const setShell = useCallback((node: HTMLElement | null) => {
    shellRef.current = node;
  }, []);
  const dot = row.task ? sessionStatusDotClass(row.task.status, viewedIds.has(row.task.id)) : null;
  const avatar = agentAvatarMeta(row.agentId);
  const routineRun = Boolean(row.task?.routine_id);
  const agent = agentDisplayName(row.agentId);
  const at = formatRelativeTime(row.at, now);
  const statusView = row.task ? taskCardStatusView(row.task.status) : null;
  const taskStatus = resolveTaskStatus(row.task?.status, statusView?.tone, routineRun, tr);
  const status =
    pending.total === 0
      ? taskStatus
      : pending.approvals > 0 && pending.questions === 0
        ? tr("sessions.statusPendingCount", { count: String(pending.approvals) })
        : pending.questions > 0 && pending.approvals === 0
          ? tr("sessions.statusPendingQuestions", { count: String(pending.questions) })
          : tr("sessions.pendingApprovals", { count: String(pending.total) });
  const label = [row.title, agent, at, status, deviceLabel].filter(Boolean).join(" · ");
  const desktop = shell === "sidebar" && !coarse;
  const rowId = row.task?.id ?? row.session?.id;
  const titleId = `session-row-title-${rowId}`;

  const mode: SessionRowActionMode | null = !row.task
    ? null
    : row.task.archived_at ? "archived" : scope === "archived" ? null : "active";
  const canSelect = rowSelectable(row, scope);
  const showsActions = mode !== null && (selectionMode ? canSelect : true);
  const runningNow = statusView?.tone === "running";
  useEffect(() => {
    if (showsActions && !selectionMode) return;
    setMenuOpen(false);
    setSheetOpen(false);
    returnFocusToShell.current = false;
    setRenaming(false);
  }, [showsActions, selectionMode]);

  useEffect(() => {
    if (!renaming) return;
    const field = renameInputRef.current;
    field?.focus({ preventScroll: true });
    field?.select();
  }, [renaming]);

  useEffect(() => {
    if (renaming || !returnFocusToShell.current) return;
    returnFocusToShell.current = false;
    shellRef.current?.focus({ preventScroll: true });
  }, [renaming]);

  function startRename() {
    setMenuOpen(false);
    setSheetOpen(false);
    setDraftTitle(row.title);
    setRenameError(false);
    setRenaming(true);
  }

  function cancelRename(restoreFocus = true) {
    if (!renaming) return;
    returnFocusToShell.current = restoreFocus;
    setRenaming(false);
  }

  /** Enter and the touch Save do exactly the same thing. */
  function commitRename() {
    const title = draftTitle.trim();
    if (!title) {
      setRenameError(true);
      renameInputRef.current?.focus({ preventScroll: true });
      return;
    }
    returnFocusToShell.current = true;
    setRenaming(false);
    if (title !== row.title.trim()) onRename(title);
  }

  function onRenameKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (isImeKeyEvent(event.nativeEvent)) return;
    if (event.key === "Enter") {
      event.preventDefault();
      commitRename();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      cancelRename();
    }
  }

  const shellClassName = [
    renaming ? "" : "kin-row-press",
    "flex w-full items-center gap-2.5 text-left",
    desktop ? "min-h-9 py-1.5" : "min-h-11 py-2.5",
    shell === "sidebar" ? "px-2" : "px-4",
    selectionMode && selected ? "bg-[var(--kin-fill)]" : "",
    active ? "bg-[var(--kin-fill-strong)]" : "",
  ].filter(Boolean).join(" ");

  const rowContent = (
    <>
      <span className="flex w-2 flex-none justify-center">
        {selectionMode && rowSelectable(row, scope) ? (
          <span
            className={`flex h-4 w-4 items-center justify-center rounded-full border ${selected ? "border-kin-blue bg-kin-blue text-kin-on-brand" : "border-[var(--kin-hairline-strong)]"}`}
            aria-hidden
          >
            {selected ? <IconCheck size={10} strokeWidth={2.5} /> : null}
          </span>
        ) : dot ? (
          <span className={`h-1.5 w-1.5 rounded-full ${dot}`} aria-hidden />
        ) : null}
      </span>
      <span className={`flex h-5 w-5 flex-none items-center justify-center rounded-full text-micro font-semibold ${avatar.className}`} title={agent}>
        {avatar.initials}
      </span>
      {renaming ? (
        <div
          id={titleId}
          className="flex min-w-0 flex-1 items-center gap-1"
          onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) cancelRename(false); }}
        >
          <div className="min-w-0 flex-1">
            <TextInput
              ref={renameInputRef}
              isLabelHidden
              label={tr("sessions.renameFieldLabel")}
              value={draftTitle}
              onChange={(event) => { setDraftTitle(event.target.value); setRenameError(false); }}
              onKeyDown={onRenameKeyDown}
              className="h-7 min-h-0 px-1.5"
              status={renameError ? { type: "error", message: tr("sessions.renameEmpty") } : undefined}
              autoFocus
            />
          </div>
          {!desktop && [
            { key: "save", label: tr("common.save"), onClick: commitRename, color: "text-kin-blue-ink", icon: <IconCheck size={16} strokeWidth={2.25} /> },
            { key: "cancel", label: tr("common.cancel"), onClick: () => cancelRename(), color: "text-kin-muted", icon: <IconX size={16} /> },
          ].map((btn) => (
            <Button
              key={btn.key}
              variant="default"
              aria-label={btn.label}
              onMouseDown={(event) => event.preventDefault()}
              onClick={btn.onClick}
              className={`h-11 w-11 flex-none rounded-md bg-transparent p-0 ${btn.color} hover:bg-[var(--kin-fill)] hover:brightness-100`}
            >
              {btn.icon}
            </Button>
          ))}
        </div>
      ) : (
        <span className="flex min-w-0 flex-1 flex-col justify-center">
          <span
            id={titleId}
            data-session-title
            className={`block min-w-0 truncate leading-ui text-kin-text ${shell === "sidebar" ? "text-body font-normal" : "text-subtitle font-medium"}`}
          >
            <HighlightedText text={row.title} query={query} />
          </span>
          {/* Two lines at 1.375 leading keep row > 44px; status keeps shrink-0 so agent/time ellipsize first. */}
          <span data-session-meta className="flex min-w-0 items-center text-caption leading-ui text-kin-secondary">
            <span className="min-w-0 truncate">{agent}</span>
            {at ? <span className="shrink-0 whitespace-pre">{agent ? ` · ${at}` : at}</span> : null}
            {status ? (
              <span data-session-status className="shrink-0 whitespace-pre">
                {agent || at ? ` · ${status}` : status}
              </span>
            ) : null}
            {deviceLabel ? <span className="shrink-0 whitespace-pre">{agent || at || status ? ` · ${deviceLabel}` : deviceLabel}</span> : null}
          </span>
        </span>
      )}
    </>
  );

  const rowButton = renaming ? (
    <div data-session-row={rowId} ref={setShell} className={shellClassName}>{rowContent}</div>
  ) : (
    <button
      type="button"
      data-session-row={rowId}
      ref={setShell}
      onClick={() => {
        if (selectionMode) {
          if (rowSelectable(row, scope) && !selectionLocked) onToggleSelect();
        } else if (swipeOpen) {
          onSwipeOpenChange(false);
        } else {
          onOpen();
        }
      }}
      onKeyDown={(event) => {
        if (event.key !== "Enter" || !event.shiftKey) return;
        event.preventDefault();
        if (!rowSelectable(row, scope) || selectionLocked) return;
        if (selectionMode) onToggleSelect();
        else onStartSelection();
      }}
      aria-disabled={selectionMode && selectionLocked ? true : undefined}
      aria-label={label}
      aria-pressed={selectionMode ? selected : undefined}
      title={reorderHint ? tr("sessions.reorderHint") : undefined}
      className={shellClassName}
    >
      {rowContent}
    </button>
  );

  if (!showsActions) return rowButton;

  const actionsLabel = `${tr("common.more")}: ${row.title}`;
  const rowActions: (MenuItem & ActionSheetRow)[] = selectionMode
    ? [{ id: "exit-selection", label: tr("sessions.exitSelection"), icon: <IconX size={12} />, onSelect: onExitSelection }]
    : [
        ...(runningNow ? [{ id: "running", label: tr("sessions.statusRunning"), disabled: true, onSelect: () => {} }] : []),
        ...(mode === "active" ? [{ id: "rename", label: tr("sessions.rename"), icon: <IconPencil size={12} />, onSelect: startRename }] : []),
        ...(canSelect ? [{ id: "select", label: tr("sessions.select"), icon: <IconCheck size={12} />, onSelect: onStartSelection }] : []),
        ...(mode === "archived"
          ? [{ id: "restore", label: tr("sessions.restore"), icon: <IconRestore size={12} />, onSelect: onRestore }]
          : [
              { id: "pin", label: pinned ? tr("sessions.unpin") : tr("sessions.pin"), icon: <IconPin size={12} />, onSelect: onPin },
              { id: "archive", label: tr("sessions.archive"), icon: <IconArchive size={12} />, onSelect: onArchive },
            ]),
        { id: "delete", label: tr("sessions.delete"), icon: <IconTrash size={12} className="text-kin-red-ink" />, destructive: true, onSelect: onDelete },
      ];

  const trigger = (
    <Button
      ref={triggerRef}
      variant="default"
      data-row-actions=""
      aria-label={tr("common.more")}
      aria-describedby={titleId}
      aria-haspopup={desktop ? "menu" : "dialog"}
      aria-expanded={desktop ? menuOpen : undefined}
      onClick={() => (desktop ? setMenuOpen((o) => !o) : setSheetOpen(true))}
      onPointerDown={desktop ? undefined : (event) => event.stopPropagation()}
      className={[
        "h-11 w-11 flex-none rounded-md bg-transparent p-0 text-kin-muted hover:bg-[var(--kin-fill)] hover:text-kin-text hover:brightness-100",
        desktop
          ? "touch-hide opacity-0 transition-opacity focus-visible:opacity-100 group-hover/session:opacity-100 sm:h-6 sm:w-6"
          : `mr-1${swipeOpen ? " invisible" : ""}`,
      ].join(" ")}
    >
      <IconMore size={desktop ? 14 : 16} />
    </Button>
  );

  const rowWithTrigger = (outerClass: string, children?: ReactNode) => (
    <div className={outerClass}>
      <div className="min-w-0 flex-1">{rowButton}</div>
      <div className={`flex flex-none items-center${desktop ? " pr-2" : ""}`}>{renaming ? null : trigger}</div>
      {children}
    </div>
  );

  if (desktop) {
    return rowWithTrigger(
      `group/session flex items-center rounded-lg${active ? " bg-[var(--kin-fill-strong)]" : ""}`,
      <Menu open={menuOpen} onOpenChange={setMenuOpen} triggerRef={triggerRef} label={actionsLabel} items={rowActions} align="right" />,
    );
  }

  const touchRow = rowWithTrigger("flex items-stretch");
  const sheet = <ActionSheet open={sheetOpen} onClose={() => setSheetOpen(false)} title={row.title} anyWidth={coarse} rows={rowActions} />;

  if (selectionMode || renaming) return <>{touchRow}{sheet}</>;

  return (
    <>
      <div
        className={dragging ? "relative z-10 shadow-e2" : undefined}
        style={dragging ? { transform: `translateY(${dragOffsetY}px)` } : undefined}
        data-dragging={dragging ? "" : undefined}
      >
        <SwipeReveal
          open={swipeOpen}
          onOpenChange={onSwipeOpenChange}
          onLongPress={() => setSheetOpen(true)}
          reorder={reorder}
          width={sessionRowActionsWidth(mode)}
          actions={<SessionRowActions mode={mode} pinned={pinned} onPin={onPin} onArchive={onArchive} onRestore={onRestore} onDelete={onDelete} />}
        >
          {touchRow}
        </SwipeReveal>
      </div>
      {sheet}
    </>
  );
}
