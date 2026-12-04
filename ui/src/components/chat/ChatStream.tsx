import {
  Fragment, memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState,
  type MouseEvent as ReactMouseEvent, type ReactNode,
} from "react";
import type { TaskEvent } from "../../api/client";
import { formatDuration } from "../../lib/duration";
import { findMatches, stepMatch } from "../../lib/findInTranscript";
import { friendlyErrorLabel } from "../../lib/friendlyError";
import { useLocale, useT } from "../../i18n/react";
import { isImeKeyEvent } from "../../lib/ime";
import { isMessageQueued } from "../../lib/queuedPrompts";
import { overlayOwnsKeyboard } from "../../lib/overlayOwnsKeyboard";
import { agentAvatarMeta } from "../../lib/agentMention";
import { isMessageActionsToggleTap, toggleMobileMessageActions, useMobileMessageActionsRevealed } from "../../lib/mobileMessageActions";
import { useCoarsePointer } from "../../hooks/useMediaQuery";
import { useAppStore } from "../../store/appStore";
import { IconChevron, IconCopy, IconDownload, IconSearch, IconShare, IconX } from "../icons";
import Button from "../ui/Button";
import Markdown from "../Markdown";
import RoundEvidenceCard from "./RoundEvidenceCard";
import ToolStepRow from "./ToolStepRow";
import { formatSharedHTML, formatSharedText, type SharedMessage } from "./shareExport";
import UserAttachments from "./UserAttachments";
import type { UserImage } from "../../lib/attachments";
import {
  buildChatItems, findSpeakerModel, groupIntoTurns, isProgressCardRunning, mergeProcessRuns, noteLabelKey,
  noteNeedsAttribution, normalizeModel, prettyToolName, progressRows, roundEvidenceByTurn,
  shouldShowGenericThinking, summarizeProgressDetails, summarizeProgressStatus,
  type ChatItem, type CompactionItem, type NoteStep, type ProgressItem, type Turn,
} from "./transcriptProjection";

const EMPTY_QUEUED: Set<number> = new Set();
const NO_FIND_HITS: readonly string[] = [];

function messageSurfaceClass(findActive: boolean, selected: boolean): string {
  return [
    findActive ? "ring-2 ring-kin-blue/45" : "",
    selected ? "ring-1 ring-kin-blue/40 bg-kin-blue/15 p-2 -m-2" : "",
  ].filter(Boolean).join(" ");
}

/** One local copy of a send the daemon has not echoed yet. */
export type PendingUserMessage = { key: string; text: string; images?: UserImage[] };

type Props = {
  events: TaskEvent[];
  /** Fallback first user bubble when create hasn't seeded events yet. */
  fallbackUserPrompt?: string;
  /** Pictures that fallback prompt carried; the text alone no longer names them. */
  fallbackUserPromptImages?: UserImage[];
  pendingUserMessages?: readonly PendingUserMessage[];
  /** Approvals / cards rendered after messages. */
  trailing?: ReactNode;
  loading?: boolean;
  taskStatus?: string | null;
  /** Avatar speaker for the loading row (pass the session host). */
  loadingSpeaker?: string;
  hostSpeaker?: string;
  /** Selected main-agent model; adapter events may replace it with the reported model. */
  hostModel?: string | null;
  queuedSeqs?: Set<number>;
  onUnqueue?: (seq: number) => void;
  onEditQueued?: (seq: number) => void;
  queuePositions?: ReadonlyMap<number, number>;
  /** How many prompts are queued, so a lone one shows no place in line. */
  queueLength?: number;
  onMoveQueued?: (seq: number, delta: -1 | 1) => void;
  messageScope?: string;
  pendingSlots?: Record<string, ReactNode>;
  /** When true, show Retry / Fork on user messages (terminal tasks). */
  showMessageActions?: boolean;
  /** Busy flag while retry/fork request is in flight. */
  actionsBusy?: boolean;
  onRetry?: (fromSeq: number) => void;
  onFork?: (fromSeq: number) => void;
  /** Open a workspace path in the Files panel (from tool rows). */
  onOpenPath?: (path: string) => void;
  canOpenPath?: (path: string) => boolean;
  findOpen?: boolean;
  onFindOpenChange?: (open: boolean) => void;
  findShortcut?: boolean;
  findSeed?: string;
  hideFirstSpeaker?: boolean;
};

export default function ChatStream(props: Props) {
  const {
    events, fallbackUserPrompt, fallbackUserPromptImages, pendingUserMessages, trailing,
    loading = false, taskStatus, loadingSpeaker = "", hostSpeaker = "", hostModel,
    queuedSeqs, onUnqueue, onEditQueued, queuePositions, queueLength, onMoveQueued,
    messageScope = "", pendingSlots, showMessageActions = false, actionsBusy = false,
    onRetry, onFork, onOpenPath, canOpenPath, findOpen: findOpenProp, onFindOpenChange,
    findShortcut = true, findSeed, hideFirstSpeaker = false,
  } = props;
  const { locale } = useLocale();
  const tr = useT();
  const pushToast = useAppStore((s) => s.pushToast);
  const [sharing, setSharing] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set());
  const items = useMemo(() => {
    const built = mergeProcessRuns(buildChatItems(events, hostSpeaker, hostModel, !loading, taskStatus), loading);
    if (!pendingUserMessages?.length) return built;
    return [
      ...built,
      ...pendingUserMessages.map((m): ChatItem => ({ kind: "message", key: m.key, speaker: "user", text: m.text, images: m.images, partial: false })),
    ];
  }, [events, locale, hostSpeaker, hostModel, loading, taskStatus, pendingUserMessages]);
  const turns = useMemo(() => groupIntoTurns(items, hostSpeaker, normalizeModel(hostModel)), [items, hostSpeaker, hostModel]);
  const resolvedHostModel = useMemo(() => findSpeakerModel(events, hostSpeaker) ?? normalizeModel(hostModel), [events, hostSpeaker, hostModel]);
  const evidenceByTurn = useMemo(() => roundEvidenceByTurn(events, turns), [turns, events]);

  const [findOpenSelf, setFindOpenSelf] = useState(false);
  const findOpen = findOpenProp ?? findOpenSelf;
  const [findQuery, setFindQuery] = useState("");
  const [findIndex, setFindIndex] = useState(0);
  const [findNav, setFindNav] = useState(0);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const findInputRef = useRef<HTMLInputElement | null>(null);
  const findReturnFocusRef = useRef<HTMLElement | null>(null);

  const setFindOpen = useCallback((open: boolean) => {
    setFindOpenSelf(open);
    onFindOpenChange?.(open);
  }, [onFindOpenChange]);

  useEffect(() => {
    if (!findSeed) return;
    setFindQuery(findSeed);
    setFindIndex(0);
    setFindOpen(true);
  }, [findSeed, setFindOpen]);

  const findHits = useMemo(() => {
    if (!findOpen) return NO_FIND_HITS;
    const findable = items.flatMap((item) => {
      if (item.kind === "message") return item.text.trim() ? [{ key: item.key, text: item.text }] : [];
      if (item.kind !== "progress") return [];
      return item.steps.flatMap((s) => (s.kind === "note" && s.text.trim() ? [{ key: s.key, text: s.text }] : []));
    });
    return findMatches(findable, findQuery);
  }, [findOpen, items, findQuery]);
  const findActiveIndex = stepMatch(findIndex, 0, findHits.length);
  const activeFindKey = findActiveIndex >= 0 ? findHits[findActiveIndex] : null;

  useEffect(() => {
    if (findOpen) {
      const prev = document.activeElement;
      findReturnFocusRef.current = prev instanceof HTMLElement && prev !== document.body ? prev : null;
      findInputRef.current?.focus();
      findInputRef.current?.select();
      return;
    }
    const prev = findReturnFocusRef.current;
    findReturnFocusRef.current = null;
    prev?.focus?.();
  }, [findOpen]);

  useEffect(() => {
    if (!findOpen || !activeFindKey) return;
    Array.from(rootRef.current?.querySelectorAll<HTMLElement>("[data-message-key]") ?? [])
      .find((el) => el.getAttribute("data-message-key") === activeFindKey)
      ?.scrollIntoView?.({ block: "center", behavior: "smooth" });
  }, [findOpen, activeFindKey, findNav]);

  useEffect(() => {
    if (!findShortcut) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (isImeKeyEvent(event) || event.defaultPrevented || overlayOwnsKeyboard()) return;
      if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "f") {
        event.preventDefault();
        setFindOpen(true);
        findInputRef.current?.focus();
        findInputRef.current?.select();
      } else if (findOpen && event.key === "Escape") {
        window.setTimeout(() => {
          if (event.defaultPrevented) return;
          event.preventDefault();
          setFindOpen(false);
        }, 0);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [findOpen, findShortcut, setFindOpen]);

  const stepFind = (delta: number) => {
    if (findHits.length === 0) return;
    setFindIndex((index) => stepMatch(index, delta, findHits.length));
    setFindNav((nav) => nav + 1);
  };

  const findStatus = !findQuery.trim()
    ? ""
    : findHits.length > 0
      ? tr("chat.find.count", { index: findActiveIndex + 1, total: findHits.length })
      : tr("chat.find.noMatches");

  const hasUserMsg = items.some((i) => i.kind === "message" && i.speaker === "user");
  const selectableMessages = useMemo(
    () => items.filter((item): item is Extract<ChatItem, { kind: "message" }> => item.kind === "message" && !item.partial && item.text.trim().length > 0),
    [items],
  );
  const selectableKeys = useMemo(() => new Set(selectableMessages.map((item) => item.key)), [selectableMessages]);
  const selectedMessages = useMemo<SharedMessage[]>(
    () => selectableMessages.filter((item) => selectedKeys.has(item.key)).map((item) => ({ role: item.speaker === "user" ? "user" : "assistant", text: item.text })),
    [selectableMessages, selectedKeys],
  );

  useEffect(() => {
    setSelectedKeys((prev) => {
      const next = new Set([...prev].filter((key) => selectableKeys.has(key)));
      return next.size === prev.size ? prev : next;
    });
  }, [selectableKeys]);

  const copyAndToast = async (text: string, okKey: string) => {
    try { await copyToClipboard(text); pushToast(tr(okKey), "info"); }
    catch { pushToast(tr("chat.message.copyFailed"), "error"); }
  };

  const startSharing = (key: string) => { setSelectedKeys(new Set([key])); setSharing(true); };
  const toggleSelection = (key: string) =>
    setSelectedKeys((prev) => { const next = new Set(prev); if (next.has(key)) next.delete(key); else next.add(key); return next; });

  const shareLabels = { title: tr("chat.message.exportTitle"), user: tr("chat.message.user"), assistant: tr("chat.message.assistant") };
  const copySelected = () => selectedMessages.length && void copyAndToast(formatSharedText(selectedMessages, shareLabels), "chat.message.textCopied");
  const downloadSelectedHTML = () => {
    if (!selectedMessages.length) return;
    const url = URL.createObjectURL(new Blob([formatSharedHTML(selectedMessages, shareLabels)], { type: "text/html;charset=utf-8" }));
    const anchor = Object.assign(document.createElement("a"), { href: url, download: "kin-conversation.html" });
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
    pushToast(tr("chat.message.htmlDownloaded"), "info");
  };

  const showLoading = shouldShowGenericThinking(items, loading);
  const lastTurn = turns[turns.length - 1];
  const loadingInsideAgent = showLoading && lastTurn?.kind === "agent";

  function renderTurn(turn: Turn, turnIdx: number): ReactNode {
    if (turn.kind === "user") {
      const seq = turn.item.seq;
      const queued = isMessageQueued(seq, queuedSeqs ?? EMPTY_QUEUED);
      return (
        <MessageRow
          key={turn.item.key}
          messageKey={turn.item.key}
          activeFindKey={activeFindKey}
          speaker={turn.item.speaker}
          text={turn.item.text}
          images={turn.item.images}
          partial={turn.item.partial}
          queued={queued}
          onUnqueue={onUnqueue && seq !== undefined ? () => onUnqueue(seq) : undefined}
          onEditQueued={onEditQueued && seq !== undefined ? () => onEditQueued(seq) : undefined}
          queuePlace={queued && seq !== undefined ? queuePositions?.get(seq) : undefined}
          queueLength={queueLength}
          onMoveQueued={onUnqueue && onMoveQueued && seq !== undefined ? (delta) => onMoveQueued(seq, delta) : undefined}
          selectionMode={sharing}
          selected={selectedKeys.has(turn.item.key)}
          onToggleSelection={() => toggleSelection(turn.item.key)}
        />
      );
    }
    if (turn.kind === "standalone") {
      return <StandaloneRow key={turn.item.key} item={turn.item} slot={turn.item.kind === "meta" ? pendingSlots?.[turn.item.pending?.id ?? ""] : undefined} />;
    }
    return (
      <AgentTurn
        key={`turn-${turn.items[0]?.key ?? turnIdx}`}
        speaker={turn.speaker}
        model={turn.model}
        items={turn.items}
        hostSpeaker={hostSpeaker}
        hideIdentity={hideFirstSpeaker && turnIdx === 0 && turn.speaker === hostSpeaker}
        pendingSlots={pendingSlots}
        loading={loading}
        allItems={items}
        showThinking={turnIdx === turns.length - 1 && loadingInsideAgent}
        messageScope={messageScope}
        showMessageActions={showMessageActions}
        actionsBusy={actionsBusy}
        onRetry={onRetry}
        onFork={onFork}
        onOpenPath={onOpenPath}
        canOpenPath={canOpenPath}
        activeFindKey={activeFindKey}
        selectionMode={sharing}
        selectedKeys={selectedKeys}
        onToggleSelection={toggleSelection}
        onCopyMessage={(text) => void copyAndToast(text, "chat.message.copied")}
        onShareMessage={startSharing}
      />
    );
  }

  const findButtons = [
    { key: "prev", onClick: () => stepFind(-1), disabled: findHits.length === 0, label: tr("chat.find.prev"), icon: <IconChevron size={15} className="-rotate-90" /> },
    { key: "next", onClick: () => stepFind(1), disabled: findHits.length === 0, label: tr("chat.find.next"), icon: <IconChevron size={15} className="rotate-90" /> },
    { key: "close", onClick: () => setFindOpen(false), disabled: false, label: tr("chat.find.close"), icon: <IconX size={15} /> },
  ];

  return (
    <div ref={rootRef} data-conversation-pane className="max-w-conversation w-full min-w-0 mx-auto px-4 sm:px-7 flex flex-col gap-4">
      {findOpen && (
        <div role="search" aria-label={tr("chat.find.label")} className="sticky top-0 z-20 -mx-4 -mt-1 flex items-center gap-1.5 border-b border-[var(--kin-hairline)] bg-[var(--kin-page)] px-4 py-2 sm:-mx-7 sm:px-7">
          <div className="flex min-h-9 min-w-0 flex-1 items-center gap-1.5 rounded-full bg-[var(--kin-fill)] pl-2.5 pr-1 focus-within:ring-2 focus-within:ring-kin-focus-ring">
            <IconSearch size={14} className="flex-none text-kin-muted" />
            <input
              ref={findInputRef}
              value={findQuery}
              onChange={(event) => { setFindQuery(event.target.value); setFindIndex(0); }}
              onKeyDown={(event) => {
                if (isImeKeyEvent(event.nativeEvent)) return;
                if (event.key === "Enter") { event.preventDefault(); stepFind(event.shiftKey ? -1 : 1); }
              }}
              placeholder={tr("chat.find.placeholder")}
              aria-label={tr("chat.find.label")}
              type="text"
              enterKeyHint="search"
              className="min-h-9 min-w-0 flex-1 appearance-none bg-transparent text-body text-kin-text outline-none placeholder:text-kin-muted"
            />
          </div>
          <span className="flex-none whitespace-nowrap text-caption tabular-nums text-kin-muted" aria-live="polite">{findStatus}</span>
          {findButtons.map((btn) => (
            <Button key={btn.key} variant="quiet" onClick={btn.onClick} disabled={btn.disabled} aria-label={btn.label} title={btn.label} className="h-8 w-8 flex-none rounded-full p-0">
              <span className="flex h-8 w-8 items-center justify-center text-kin-muted transition-colors hover:text-kin-text">{btn.icon}</span>
            </Button>
          ))}
        </div>
      )}
      {sharing && (
        <ShareSelectionBar count={selectedMessages.length} onCancel={() => { setSharing(false); setSelectedKeys(new Set()); }} onCopy={copySelected} onDownload={downloadSelectedHTML} />
      )}
      {!hasUserMsg && fallbackUserPrompt?.trim() && <MessageRow speaker="user" text={fallbackUserPrompt} images={fallbackUserPromptImages} partial={false} />}

      {turns.map((turn, turnIdx) => {
        const rendered = renderTurn(turn, turnIdx);
        const evidence = evidenceByTurn.get(turn);
        return evidence ? (
          <Fragment key={`round-${turnIdx}`}>
            {rendered}
            <RoundEvidenceCard evidence={evidence} onOpenPath={onOpenPath} canOpenPath={canOpenPath} />
          </Fragment>
        ) : rendered;
      })}

      {showLoading && !loadingInsideAgent && <ThinkingRow speaker={loadingSpeaker} model={resolvedHostModel} />}
      {trailing}
    </div>
  );
}

type AgentTurnProps = {
  speaker: string;
  model?: string;
  items: ChatItem[];
  /** The session's host agent, which is what a step's attribution compares to. */
  hostSpeaker: string;
  /** See ChatStream's `hideFirstSpeaker`: drop this turn's avatar and name. */
  hideIdentity?: boolean;
  /** Pending cards by id: an asking event inside this column draws its own. */
  pendingSlots?: Record<string, ReactNode>;
  loading: boolean;
  allItems: ChatItem[];
  showThinking: boolean;
  /** See ChatStream's `messageScope`. */
  messageScope?: string;
  showMessageActions?: boolean;
  actionsBusy?: boolean;
  onRetry?: (fromSeq: number) => void;
  onFork?: (fromSeq: number) => void;
  onOpenPath?: (path: string) => void;
  /** See ChatStream's `canOpenPath`: whether the task checkout can name a path. */
  canOpenPath?: (path: string) => boolean;
  /** The message the find bar is pointing at, if any. */
  activeFindKey?: string | null;
  selectionMode?: boolean;
  selectedKeys: Set<string>;
  onToggleSelection: (key: string) => void;
  onCopyMessage: (text: string) => void;
  onShareMessage: (key: string) => void;
};

/** One left avatar for the whole agent reply after a user message. */
function AgentTurn(props: AgentTurnProps) {
  const {
    speaker, model, items, hostSpeaker, hideIdentity = false, pendingSlots, loading, allItems,
    showThinking, messageScope = "", showMessageActions = false, actionsBusy = false, onRetry,
    onFork, onOpenPath, canOpenPath, activeFindKey, selectionMode = false, selectedKeys,
    onToggleSelection, onCopyMessage, onShareMessage,
  } = props;
  const tr = useT();
  const meta = agentAvatarMeta(speaker);
  const hasPartial = items.some((i) => i.kind === "message" && i.partial);

  return (
    <div className="flex gap-2.5 items-start">
      {hideIdentity ? <div className="w-[28px] flex-none" aria-hidden="true" /> : <AgentAvatar meta={meta} title={agentIdentityTitle(meta.label, model)} />}
      <div className="flex-1 min-w-0 flex flex-col gap-2.5 pt-0.5">
        {!hideIdentity && (
          <div className="flex items-start gap-2">
            <AgentIdentity name={meta.label} model={model} />
            {hasPartial && <StreamingBadge label={tr("chat.streaming")} className="mt-px" />}
          </div>
        )}
        {items.map((item) => {
          switch (item.kind) {
            case "message":
              return (
                <AssistantMessageItem
                  key={item.key}
                  item={item}
                  messageScope={messageScope}
                  showMessageActions={showMessageActions}
                  actionsBusy={actionsBusy}
                  onRetry={onRetry}
                  onFork={onFork}
                  activeFindKey={activeFindKey}
                  selectionMode={selectionMode}
                  selected={selectedKeys.has(item.key)}
                  onToggleSelection={() => onToggleSelection(item.key)}
                  onCopyMessage={onCopyMessage}
                  onShareMessage={onShareMessage}
                />
              );
            case "progress":
              return item.prose === true && item.steps.length > 0 && item.steps.every((step) => step.kind === "note") ? (
                <Fragment key={item.key}>
                  {item.steps.map((step) => <NoteStepRow key={step.key} note={step} index={1} hostSpeaker={hostSpeaker} findActive={step.key === activeFindKey} showIndex={false} />)}
                </Fragment>
              ) : (
                <ProgressCard
                  key={item.key}
                  item={item}
                  hostSpeaker={hostSpeaker}
                  running={isProgressCardRunning(allItems, item, loading) || (item.live === true && item.steps.some((step) => step.kind === "tool" && step.status === "running"))}
                  onOpenPath={onOpenPath}
                  canOpenPath={canOpenPath}
                  activeFindKey={activeFindKey}
                />
              );
            case "error":
              return <div key={item.key} className="rounded-xl border border-kin-red/30 bg-kin-red/10 px-3.5 py-2.5 text-strong text-kin-red-ink">{item.message}</div>;
            case "compaction":
              return <CompactionRow key={item.key} item={item} />;
            case "meta": {
              const slot = item.pending ? pendingSlots?.[item.pending.id] : undefined;
              return slot ? <Fragment key={item.key}>{slot}</Fragment> : <p key={item.key} className="text-caption text-kin-muted">{item.label}</p>;
            }
          }
        })}
        {showThinking && !hasPartial && <ThinkingDots label={tr("chat.thinking")} />}
      </div>
    </div>
  );
}

export type AssistantMessageItemProps = {
  item: Extract<ChatItem, { kind: "message" }>;
  messageScope?: string;
  showMessageActions: boolean;
  actionsBusy: boolean;
  onRetry?: (fromSeq: number) => void;
  onFork?: (fromSeq: number) => void;
  activeFindKey?: string | null;
  selectionMode: boolean;
  selected: boolean;
  onToggleSelection: () => void;
  onCopyMessage: (text: string) => void;
  onShareMessage: (key: string) => void;
};

const AssistantMessageItem = memo(function AssistantMessageItem(props: AssistantMessageItemProps) {
  const {
    item, messageScope = "", showMessageActions, actionsBusy, onRetry, onFork,
    activeFindKey, selectionMode, selected, onToggleSelection, onCopyMessage, onShareMessage,
  } = props;
  const tr = useT();
  const canRetryFork = showMessageActions && !item.partial && typeof item.seq === "number";
  const canCopy = !item.partial && item.text.trim().length > 0;
  const storeKey = messageScope ? `${messageScope}:${item.key}` : item.key;
  const revealed = useMobileMessageActionsRevealed(storeKey);
  const coarsePointer = useCoarsePointer();
  const actionsInert = coarsePointer && !revealed;
  const msgActions: { key: string; label: string; title: string; ariaLabel?: string; disabled?: boolean; icon?: ReactNode; onClick: () => void }[] = [
    ...(canRetryFork ? [
      { key: "retry", label: tr("task.retry"), title: tr("task.retryTitle"), disabled: actionsBusy, onClick: () => onRetry?.(item.seq!) },
      { key: "fork", label: tr("task.fork"), title: tr("task.forkTitle"), disabled: actionsBusy, onClick: () => onFork?.(item.seq!) },
    ] : []),
    ...(canCopy ? [
      { key: "copy", label: tr("chat.message.copy"), title: tr("chat.message.copyTitle"), ariaLabel: tr("chat.message.copyTitle"), icon: <IconCopy size={13} />, onClick: () => onCopyMessage(item.text) },
      { key: "share", label: tr("chat.message.share"), title: tr("chat.message.shareTitle"), ariaLabel: tr("chat.message.shareTitle"), icon: <IconShare size={13} />, onClick: () => onShareMessage(item.key) },
    ] : []),
  ];

  return (
    <div
      data-message-key={item.key}
      data-find-active={item.key === activeFindKey ? "true" : undefined}
      className={`group/msg space-y-1 rounded-lg ${messageSurfaceClass(item.key === activeFindKey, selectionMode && selected)}`.trim()}
      {...(msgActions.length > 0 && !selectionMode ? {
        onClick: (event: ReactMouseEvent) => {
          if ((coarsePointer || window.matchMedia("(max-width: 639px)").matches) && isMessageActionsToggleTap(event.target)) {
            toggleMobileMessageActions(storeKey);
          }
        },
      } : {})}
    >
      {selectionMode && <MessageSelectionControl role="assistant" selected={selected} onToggle={onToggleSelection} />}
      <MessageBody text={item.text} partial={item.partial} />
      {msgActions.length > 0 && (
        <div
          className={[
            "flex items-center gap-1 transition-opacity",
            coarsePointer
              ? revealed ? "opacity-100" : "opacity-0 pointer-events-none focus-within:opacity-100 focus-within:pointer-events-auto"
              : revealed
                ? "max-sm:opacity-100 sm:opacity-0 sm:group-hover/msg:opacity-100 sm:focus-within:opacity-100"
                : "max-sm:opacity-0 max-sm:pointer-events-none sm:opacity-0 sm:group-hover/msg:opacity-100 sm:focus-within:opacity-100",
          ].join(" ")}
          data-message-actions=""
          data-actions-state={revealed ? "revealed" : "hidden"}
          data-actions-inert={actionsInert ? "true" : undefined}
          role="group"
          aria-label={tr("task.actions")}
        >
          {msgActions.map((action) => (
            <Button key={action.key} variant="quiet" disabled={action.disabled} title={action.title} aria-label={action.ariaLabel} onClick={action.onClick} className={`group rounded-md px-2 py-0.5 text-caption font-medium ${coarsePointer ? "min-w-11" : ""}`}>
              <span className={`${action.icon ? "inline-flex items-center gap-1 " : ""}text-kin-muted transition-colors group-hover:text-kin-text`}>
                {action.icon}
                {action.label}
              </span>
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}, sameMessage);

export function sameMessage(a: AssistantMessageItemProps, b: AssistantMessageItemProps): boolean {
  return (
    a.item.key === b.item.key &&
    a.item.text === b.item.text &&
    a.item.partial === b.item.partial &&
    a.item.seq === b.item.seq &&
    a.messageScope === b.messageScope &&
    a.showMessageActions === b.showMessageActions &&
    a.actionsBusy === b.actionsBusy &&
    a.activeFindKey === b.activeFindKey &&
    a.selectionMode === b.selectionMode &&
    a.selected === b.selected
  );
}

function StandaloneRow({
  item,
  slot,
}: {
  item: Extract<ChatItem, { kind: "error" | "meta" | "compaction" }>;
  /** The card this event asked for, when the console still holds one. */
  slot?: ReactNode;
}) {
  const tr = useT();
  if (slot) return <>{slot}</>;
  if (item.kind === "compaction") return <CompactionRow item={item} />;
  if (item.kind === "error") {
    return (
      <div className="rounded-xl border border-kin-red/30 bg-kin-red/10 px-3.5 py-2.5 text-strong text-kin-red-ink">
        {friendlyErrorLabel(item.message, tr)}
      </div>
    );
  }
  return <p className="text-center text-caption text-kin-muted">{item.label}</p>;
}

function DisclosureRow({
  expanded,
  onClick,
  controls,
  children,
}: {
  expanded: boolean;
  onClick: () => void;
  controls?: string;
  children: ReactNode;
}) {
  return (
    <Button
      variant="quiet"
      onClick={onClick}
      aria-expanded={expanded}
      aria-controls={controls}
      className="flex w-full justify-start rounded-md p-0 text-left text-caption font-normal cursor-pointer hover:bg-transparent"
    >
      <span className="flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-kin-muted transition-colors hover:bg-[var(--kin-fill)]">
        {children}
      </span>
    </Button>
  );
}

function CompactionRow({ item }: { item: CompactionItem }) {
  const tr = useT();
  const [expanded, setExpanded] = useState(false);
  const summaryId = useId();
  if (item.partial) {
    return (
      <p data-compaction-hint aria-live="polite" className="flex items-center gap-1.5 text-caption text-kin-muted">
        <span className="w-1.5 h-1.5 flex-none rounded-full bg-kin-blue animate-breathe" aria-hidden="true" />
        {tr("chat.compaction.running")}
      </p>
    );
  }
  if (!item.text.trim()) return <p data-compaction-hint className="text-caption text-kin-muted">{tr("chat.compaction.label")}</p>;
  return (
    <div data-compaction-hint>
      <DisclosureRow expanded={expanded} onClick={() => setExpanded((value) => !value)} controls={expanded ? summaryId : undefined}>
        <span className="min-w-0 flex-1 truncate">{tr(expanded ? "chat.compaction.hide" : "chat.compaction.show")}</span>
      </DisclosureRow>
      {expanded && (
        <div id={summaryId} role="region" aria-label={tr("chat.compaction.label")} tabIndex={0} className="mt-0.5 ml-3 max-h-64 overflow-y-auto border-t border-[var(--kin-hairline)] px-2 py-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-kin-focus-ring">
          <p className="whitespace-pre-wrap break-words text-body leading-prose text-kin-text">{item.text}</p>
        </div>
      )}
    </div>
  );
}

function ThinkingRow({ speaker, model }: { speaker: string; model?: string }) {
  const tr = useT();
  const meta = agentAvatarMeta(speaker);
  return (
    <div className="flex gap-2.5 items-start" role="status" aria-live="polite" aria-label={tr("chat.thinking")}>
      <AgentAvatar meta={meta} title={agentIdentityTitle(meta.label, model)} />
      <div className="flex-1 min-w-0 flex flex-col gap-1.5 pt-0.5">
        <div className="flex items-start gap-2"><AgentIdentity name={meta.label} model={model} /></div>
        <ThinkingDots />
      </div>
    </div>
  );
}

function AgentAvatar({ meta, title }: { meta: ReturnType<typeof agentAvatarMeta>; title: string }) {
  return <div className={`w-[28px] h-[28px] flex-none rounded-lg flex items-center justify-center text-caption font-bold ${meta.className}`} title={title}>{meta.initials}</div>;
}

function StreamingBadge({ label, className = "" }: { label: string; className?: string }) {
  return <span className={`${className ? `${className} ` : ""}inline-flex items-center gap-1.5 text-caption text-kin-muted`}><span className="w-1.5 h-1.5 rounded-full bg-kin-blue animate-breathe" />{label}</span>;
}

function AgentIdentity({ name, model }: { name: string; model?: string }) {
  return (
    <span className="flex min-w-0 max-w-[70%] flex-col leading-flush">
      <span className="truncate text-body font-semibold leading-4 text-kin-text">{name}</span>
      {model && <span className="mt-0.5 truncate font-mono text-micro font-normal leading-3 text-kin-muted/80" title={model}>{model}</span>}
    </span>
  );
}

function ThinkingDots({ label }: { label?: string }) {
  return (
    <div className="inline-flex items-center gap-1.5 h-7 px-3 rounded-2xl border border-[var(--kin-hairline)] bg-[var(--kin-fill)] w-fit" role="status" aria-live="polite" aria-label={label}>
      {[0, 160, 320].map((delay) => <span key={delay} className="kin-dot" style={{ animationDelay: `${delay}ms` }} />)}
    </div>
  );
}

function ProgressCard({ item, hostSpeaker, running, onOpenPath, canOpenPath, activeFindKey }: {
  item: ProgressItem; hostSpeaker: string; running: boolean; onOpenPath?: (path: string) => void;
  canOpenPath?: (path: string) => boolean; activeFindKey?: string | null;
}) {
  const tr = useT();
  const steps = item.steps;
  const rows = progressRows(steps);
  const [collapsed, setCollapsed] = useState(true);
  const [dismissedReveal, setDismissedReveal] = useState<string | null>(null);
  useEffect(() => setDismissedReveal(null), [activeFindKey]);
  const revealKey = activeFindKey && steps.some((step) => step.kind === "note" && step.key === activeFindKey) ? activeFindKey : null;
  const revealed = revealKey !== null && dismissedReveal !== revealKey;
  const expanded = revealed || !collapsed;
  const [openStep, setOpenStep] = useState<string | null>(null);
  const details = summarizeProgressDetails(steps);
  const status = summarizeProgressStatus(steps, running);
  const hasFailure = status.state === "failed" || status.state === "partial_failed";

  const calling = rows.flatMap((row) => (row.step.kind === "tool" && row.step.status === "running" ? [prettyToolName(row.step.name)] : [])).join(" · ");
  const notesSentence = tr("chat.progress.notes", { count: details.noteCount });
  const failed = status.failedTools + status.failedNotes;
  const summary = status.state === "running" && calling
    ? tr("chat.progress.summaryRunning", { activity: calling })
    : status.state === "failed"
      ? tr("chat.progress.summaryFailed", { failed })
      : status.state === "partial_failed"
        ? tr("chat.progress.summaryMixed", { failed, activity: details.toolCounts || notesSentence })
        : details.toolCounts ? tr("chat.progress.summaryDone", { activity: details.toolCounts }) : notesSentence;

  if (rows.length === 0) return null;

  return (
    <div>
      <DisclosureRow expanded={expanded} onClick={() => (revealed ? setDismissedReveal(revealKey) : setCollapsed((v) => !v))}>
        {status.state === "running" && <span className="w-1.5 h-1.5 flex-none rounded-full bg-kin-blue animate-breathe" aria-hidden="true" />}
        {hasFailure && <span data-progress-state={status.state} className="w-1.5 h-1.5 flex-none rounded-full bg-kin-red" aria-hidden="true" />}
        <span className={`min-w-0 flex-1 truncate ${hasFailure ? "text-kin-red-ink" : ""}`} title={summary}>{summary}</span>
        {!running && item.durationMs != null && <span className="flex-none tabular-nums text-kin-muted" data-progress-duration={item.durationMs}>· {formatDuration(item.durationMs)}</span>}
        {expanded && <span className="flex-none text-kin-muted">{tr("chat.progress.hide")}</span>}
      </DisclosureRow>
      {expanded && (
        <div className="mt-0.5 ml-3 border-t border-[var(--kin-hairline)] divide-y divide-[var(--kin-hairline)]">
          {rows.map(({ step, depth, index }) => step.kind === "tool" ? (
            <ToolStepRow
              key={step.key}
              tool={step}
              index={index}
              depth={depth}
              open={openStep === step.key}
              onOpenPath={onOpenPath}
              canOpenPath={canOpenPath}
              onToggle={() => setOpenStep((cur) => (cur === step.key ? null : step.key))}
            />
          ) : (
            <NoteStepRow key={step.key} note={step} index={index} hostSpeaker={hostSpeaker} findActive={step.key === activeFindKey} />
          ))}
        </div>
      )}
    </div>
  );
}

const NOTE_DOT: Record<NoteStep["status"], string> = {
  error: "bg-kin-red",
  running: "bg-kin-blue animate-breathe",
  done: "bg-kin-green",
};

function NoteStepRow({ note, index, hostSpeaker, findActive = false, showIndex = true }: {
  note: NoteStep; index: number; hostSpeaker: string; findActive?: boolean; showIndex?: boolean;
}) {
  const tr = useT();
  const labelKey = noteLabelKey(note.source);
  const attribution = noteNeedsAttribution(note, hostSpeaker) ? [agentAvatarMeta(note.speaker).label, note.model].filter(Boolean).join(" · ") : "";
  return (
    <div data-message-key={note.key} data-find-active={findActive ? "true" : undefined} className={`flex items-start gap-2 px-3 py-1.5 text-body${findActive ? " ring-2 ring-kin-blue/45" : ""}`}>
      {showIndex && (
        <>
          <span aria-hidden="true" className="flex-none w-5 text-caption tabular-nums text-kin-muted pt-0.5">{index}</span>
          <span className="sr-only">{tr("chat.progress.step", { n: index })}</span>
        </>
      )}
      <span className={`mt-1.5 w-1.5 h-1.5 rounded-full flex-none ${NOTE_DOT[note.status]}`} />
      {labelKey && <span className="font-mono text-caption text-kin-muted flex-none pt-px">{tr(labelKey)}</span>}
      {attribution && <span className="min-w-0 truncate text-caption text-kin-muted pt-px" title={attribution}>{attribution}</span>}
      <span className="flex-1 min-w-0 whitespace-pre-wrap break-words text-kin-secondary">{note.text}</span>
    </div>
  );
}

const MessageBody = memo(function MessageBody({ text, partial }: { text: string; partial?: boolean }) {
  const body = text ?? "";
  return (
    <div className="text-strong sm:text-subtitle leading-prose text-kin-text">
      <Markdown text={body} />
      {partial && !body.trim() && <ThinkingDots />}
      {partial && body.trim() && <span className="inline-block w-[2px] h-[1em] ml-0.5 align-[-2px] bg-kin-blue animate-pulse" aria-hidden />}
    </div>
  );
});

function messageExcerpt(text: string): string {
  const runes = Array.from(text.replace(/\s+/g, " ").trim());
  return runes.length > 24 ? `${runes.slice(0, 24).join("")}…` : runes.join("");
}

export type MessageRowProps = {
  /** The transcript item this bubble renders; the find bar scrolls to it. */
  messageKey?: string;
  /** Set when the find bar is pointing at this message. */
  activeFindKey?: string | null;
  speaker: string;
  text: string;
  /** Pictures this user message carried, drawn above its body. */
  images?: UserImage[];
  partial?: boolean;
  /** Still waiting for a turn: the daemon has it queued, not answered. */
  queued?: boolean;
  onUnqueue?: () => void;
  onEditQueued?: () => void;
  /** This message's place in the delivery queue, one for the first. */
  queuePlace?: number;
  /** How many messages are waiting; a lone one shows no place. */
  queueLength?: number;
  /** Move this message one slot. Undefined hides the arrows. */
  onMoveQueued?: (delta: -1 | 1) => void;
  selectionMode?: boolean;
  selected?: boolean;
  onToggleSelection?: () => void;
};

const MessageRow = memo(function MessageRow(props: MessageRowProps) {
  const {
    messageKey, activeFindKey, speaker, text, images, partial, queued = false, onUnqueue,
    onEditQueued, queuePlace, queueLength, onMoveQueued, selectionMode = false, selected = false, onToggleSelection,
  } = props;
  const tr = useT();
  const isUser = speaker === "user";
  const meta = agentAvatarMeta(speaker);
  const excerpt = queued ? messageExcerpt(text) : "";
  const qLabel = (plain: string, named: string) => (excerpt ? tr(named, { text: excerpt }) : tr(plain));
  const place = queued && queuePlace !== undefined && (queueLength ?? 0) > 1 ? queuePlace : null;
  const moveFocusedRef = useRef(false);
  const moveUpRef = useRef<HTMLButtonElement>(null);
  const moveDownRef = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (!moveFocusedRef.current) return;
    moveFocusedRef.current = false;
    if (document.activeElement !== document.body && document.activeElement !== null) return;
    (moveUpRef.current ?? moveDownRef.current)?.focus();
  }, [place, queueLength]);

  const moveQueued = (target: HTMLButtonElement, delta: -1 | 1) => {
    if (document.activeElement === target) moveFocusedRef.current = true;
    onMoveQueued?.(delta);
  };

  if (isUser) {
    return (
      <div
        data-message-key={messageKey}
        data-find-active={messageKey && messageKey === activeFindKey ? "true" : undefined}
        className={`flex min-w-0 w-full justify-end gap-2.5 items-start rounded-lg ${messageSurfaceClass(Boolean(messageKey && messageKey === activeFindKey), selectionMode && selected)}`.trim()}
      >
        <div className="min-w-0 max-w-[85%] sm:max-w-[78%] flex flex-col items-end gap-1">
          {selectionMode && <MessageSelectionControl role="user" selected={selected} onToggle={onToggleSelection ?? (() => undefined)} />}
          <div className="flex items-center gap-1.5 px-1">
            <div className="text-caption font-medium text-kin-muted">{meta.label}</div>
            {queued && (
              <span data-kin-hit-row="" className="inline-flex items-center gap-1 rounded-full bg-kin-blue/15 px-1.5 py-px text-caption font-medium text-kin-blue-ink">
                <span className="w-1.5 h-1.5 rounded-full bg-kin-blue animate-breathe" />
                {place !== null && <span data-queue-place={place} className="min-w-[1ch] text-center font-semibold tabular-nums">{place}</span>}
                {tr("chat.queued")}
                {onMoveQueued && place !== null && (
                  <>
                    {place > 1 && <QueueChipButton btnRef={moveUpRef} onClick={(e) => moveQueued(e.currentTarget, -1)} title={tr("chat.moveQueuedUp")} label={qLabel("chat.moveQueuedUp", "chat.moveQueuedUpNamed")} d="M6.5 1.5L3 5l3.5 3.5" strokeWidth="1.4" extraClass="ml-0.5" />}
                    {place < (queueLength ?? 0) && <QueueChipButton btnRef={moveDownRef} onClick={(e) => moveQueued(e.currentTarget, 1)} title={tr("chat.moveQueuedDown")} label={qLabel("chat.moveQueuedDown", "chat.moveQueuedDownNamed")} d="M3.5 1.5L7 5l-3.5 3.5" strokeWidth="1.4" />}
                  </>
                )}
                {onEditQueued && <QueueChipButton onClick={onEditQueued} title={tr("chat.editQueued")} label={qLabel("chat.editQueued", "chat.editQueuedNamed")} d="M1 9l.6-2.2 5.4-5.4 1.6 1.6-5.4 5.4L1 9z" strokeWidth="1.1" extraClass="ml-0.5" />}
                {onUnqueue && <QueueChipButton onClick={onUnqueue} title={tr("chat.withdraw")} label={qLabel("chat.withdraw", "chat.withdrawNamed")} d="M1 1l8 8M9 1l-8 8" strokeWidth="1.6" extraClass="ml-0.5 md:-mr-1" roundJoin={false} />}
              </span>
            )}
          </div>
          {images && images.length > 0 && <UserAttachments images={images} />}
          <div className="max-w-full min-w-0 px-3.5 py-2.5 rounded-2xl rounded-br-md text-strong sm:text-subtitle leading-prose whitespace-pre-wrap break-words [overflow-wrap:anywhere]" style={{ background: "var(--kin-bubble-user)", color: "var(--kin-on-brand)" }}>
            {text}
          </div>
        </div>
        <div className={`w-[28px] h-[28px] flex-none rounded-full flex items-center justify-center text-caption font-bold ${meta.className}`} title={meta.label}>
          {meta.initials}
        </div>
      </div>
    );
  }

  return (
    <div
      data-message-key={messageKey}
      data-find-active={messageKey && messageKey === activeFindKey ? "true" : undefined}
      className={`flex gap-2.5 items-start rounded-lg ${messageSurfaceClass(Boolean(messageKey && messageKey === activeFindKey), false)}`.trim()}
    >
      <AgentAvatar meta={meta} title={meta.label} />
      <div className="flex-1 min-w-0 flex flex-col gap-1 pt-0.5">
        <div className="flex items-center gap-2">
          <span className="text-body font-semibold text-kin-text">{meta.label}</span>
          {partial && <StreamingBadge label={tr("chat.streaming")} />}
        </div>
        <MessageBody text={text} partial={partial} />
      </div>
    </div>
  );
}, sameRow);

function QueueChipButton({ btnRef, label, title, onClick, d, strokeWidth, extraClass = "", roundJoin = true }: {
  btnRef?: React.RefObject<HTMLButtonElement | null>; label: string; title: string;
  onClick: (event: ReactMouseEvent<HTMLButtonElement>) => void; d: string; strokeWidth: string;
  extraClass?: string; roundJoin?: boolean;
}) {
  return (
    <button
      ref={btnRef}
      type="button"
      onClick={onClick}
      title={title}
      aria-label={label}
      className={`flex h-5 w-5 flex-none items-center justify-center rounded-full text-kin-blue-ink/80 transition-colors hover:bg-kin-blue/15 hover:text-kin-blue-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-kin-focus-ring md:-my-1${extraClass ? ` ${extraClass}` : ""}`}
    >
      <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true">
        <path d={d} stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" {...(roundJoin ? { strokeLinejoin: "round", fill: "none" } : {})} />
      </svg>
    </button>
  );
}

function sameImages(a?: readonly UserImage[], b?: readonly UserImage[]): boolean {
  return a === b || (!!a && !!b && a.length === b.length && a.every((image, i) => image.name === b[i].name && image.src === b[i].src));
}

/** Same reasoning as `sameMessage`: compare what is drawn, not the closures. */
export function sameRow(a: MessageRowProps, b: MessageRowProps): boolean {
  return (
    a.messageKey === b.messageKey && a.activeFindKey === b.activeFindKey && a.speaker === b.speaker &&
    a.text === b.text && sameImages(a.images, b.images) && a.partial === b.partial && a.queued === b.queued &&
    !!a.onUnqueue === !!b.onUnqueue && !!a.onEditQueued === !!b.onEditQueued && a.queuePlace === b.queuePlace &&
    a.queueLength === b.queueLength && !!a.onMoveQueued === !!b.onMoveQueued &&
    a.selectionMode === b.selectionMode && a.selected === b.selected
  );
}

function ShareSelectionBar({ count, onCancel, onCopy, onDownload }: { count: number; onCancel: () => void; onCopy: () => void; onDownload: () => void }) {
  const tr = useT();
  const disabled = count === 0;
  return (
    <div className="sticky top-2 z-10 flex flex-wrap items-center gap-2 rounded-xl border border-kin-blue/30 bg-kin-elevated/95 px-3 py-2 shadow-e1 backdrop-blur" role="region" aria-label={tr("chat.message.selection")}>
      <span className="mr-auto text-body font-medium text-kin-text">{tr("chat.message.selected", { count })}</span>
      <Button onClick={onCopy} disabled={disabled} className="h-8 rounded-md px-2.5 py-1 text-body font-medium">
        <span className="inline-flex items-center gap-1"><IconCopy size={14} />{tr("chat.message.copyText")}</span>
      </Button>
      <Button variant="secondary" onClick={onDownload} disabled={disabled} className="h-8 rounded-md px-2.5 py-1 text-body font-medium hover:bg-[var(--kin-fill)]">
        <span className="inline-flex items-center gap-1"><IconDownload size={14} />{tr("chat.message.downloadHTML")}</span>
      </Button>
      <Button variant="quiet" onClick={onCancel} className="group h-8 rounded-md px-2 py-1 text-body font-medium">
        <span className="text-kin-muted transition-colors group-hover:text-kin-text">{tr("chat.message.cancel")}</span>
      </Button>
    </div>
  );
}

function MessageSelectionControl({ role, selected, onToggle }: { role: "user" | "assistant"; selected: boolean; onToggle: () => void }) {
  const tr = useT();
  const label = tr(role === "user" ? "chat.message.user" : "chat.message.assistant");
  return (
    <label className="inline-flex w-fit cursor-pointer items-center gap-1.5 text-caption font-medium text-kin-muted">
      <input type="checkbox" checked={selected} onChange={onToggle} className="h-4 w-4 accent-kin-blue" aria-label={tr("chat.message.selectMessage", { role: label })} />
      {label}
    </label>
  );
}

async function copyToClipboard(text: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    try { await navigator.clipboard.writeText(text); return; } catch {}
  }
  const textarea = Object.assign(document.createElement("textarea"), { value: text });
  textarea.setAttribute("readonly", "");
  Object.assign(textarea.style, { position: "fixed", opacity: "0" });
  document.body.appendChild(textarea);
  textarea.select();
  const copied = document.execCommand("copy");
  textarea.remove();
  if (!copied) throw new Error("clipboard unavailable");
}

function agentIdentityTitle(name: string, model?: string): string {
  return model ? `${name} · ${model}` : name;
}
