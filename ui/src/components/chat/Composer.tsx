import {
  FormEvent, KeyboardEvent, useEffect, useMemo, useRef, useState,
  type Dispatch, type PointerEvent as ReactPointerEvent, type ReactNode, type RefObject, type SetStateAction,
} from "react";
import type { AgentInfo, Upload } from "../../api/client";
import { authenticatedURL, formatBytes, isImageMime, MAX_UPLOAD_BYTES, uploadFileWithProgress } from "../../api/client";
import { useT } from "../../i18n/react";
import { isImeKeyEvent } from "../../lib/ime";
import { filterRoles, insertRole, type AgentRole } from "../../lib/agentRoles";
import { agentDisplayName } from "../../lib/agentMention";
import { agentCatalogState } from "../../lib/agentCatalog";
import type { UserImage } from "../../lib/attachments";
import { useAppStore } from "../../store/appStore";
import Button from "../ui/Button";
import { ImageViewer } from "./UserAttachments";
import { IconAlert, IconFile, IconImage, IconPlus, IconSend, IconSpinner, IconStop, IconX } from "../icons";

export type SubmitFailure = Error & { keepComposer?: boolean };

type Props = {
  placeholder?: string;
  disabled?: boolean;
  busy?: boolean;
  /** Current round is running — show Stop and allow insert-guide submits. */
  running?: boolean;
  stopping?: boolean;
  onStop?: () => void | Promise<void>;
  /** Prefill once (e.g. deep-link /new?q=). */
  initialValue?: string;
  focusSignal?: number;
  /** Restore already-uploaded files when a draft composer remounts. */
  initialAttachments?: Upload[];
  /** Fired whenever the textarea value changes (for draft persistence). */
  onValueChange?: (value: string) => void;
  /** Fired whenever uploaded attachments change (for draft persistence). */
  onAttachmentsChange?: (attachments: Upload[]) => void;
  /** Available agents for @mention menu. */
  agents?: AgentInfo[];
  roles?: readonly AgentRole[] | null;
  /** Current session host; used only for mention role labels. */
  hostAgentId?: string;
  fileSearch?: (query: string) => Promise<string[]>;
  footer?: ReactNode;
  footerWide?: boolean;
  blockSend?: boolean;
  sendLabel?: string;
  /** What interrupt and stop cost, said where the pointer rests on each. */
  runHints?: { interrupt: string; stop: string };
  onSubmit: (text: string, opts?: { interrupt?: boolean }) => void | Promise<void>;
};

type Attachment = Upload & {
  /** Local blob URL for immediate image preview (no auth needed). */
  previewUrl?: string;
};

type PendingAttachment = {
  pending: true;
  /** Local id; replaced by the server `id` when the upload lands. */
  id: string;
  name: string;
  mime: string;
  size: number;
  progress: number | null;
  previewUrl?: string;
  file: File;
};

type StripItem = Attachment | PendingAttachment;

function isPending(item: StripItem): item is PendingAttachment {
  return "pending" in item;
}

function completedOf(items: readonly StripItem[]): Attachment[] {
  return items.filter((item): item is Attachment => !isPending(item));
}

/** One row of the @ menu: a delegation, or a file to point the agent at. */
type MentionOption =
  { kind: "agent"; key: string; agent: AgentInfo } | { kind: "file"; key: string; path: string };

/** How long typing settles before the workspace is asked. */
const FILE_SEARCH_DEBOUNCE_MS = 200;

const MENTION_TOKEN_RE = /(?:^|\s)@([^\s@]*)$/;

const MENTION_TAIL_RE = /[\p{L}\p{N}_/-]$/u;

/** Whether a just-typed `@token` is still asking to be completed. */
function isMentionQuery(token: string): boolean {
  return token === "" || MENTION_TAIL_RE.test(token);
}

const SLASH_TOKEN_RE = /^\/(\S*)$/;

/** The list a composer with no roles prop filters: nothing to offer. */
const NO_ROLES: readonly AgentRole[] = [];

/** The first non-empty line of a saved prompt, for the menu's second line. */
function rolePreview(prompt: string): string {
  for (const line of prompt.split("\n")) {
    const text = line.trim();
    if (text) return text;
  }
  return "";
}

function useMenuIndex(
  query: string,
  count: number,
  listRef: RefObject<HTMLDivElement | null>,
): [number, Dispatch<SetStateAction<number>>] {
  const [index, setIndex] = useState(0);
  useEffect(() => {
    setIndex(0);
  }, [query]);
  useEffect(() => {
    setIndex((i) => (count === 0 ? 0 : Math.min(i, count - 1)));
  }, [count]);
  useEffect(() => {
    // jsdom lays nothing out and has no scrollIntoView; a browser has both.
    listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest" });
  }, [index, count, listRef]);
  return [index, setIndex];
}

function AttachmentTile({ item, onView, onRemove }: {
  item: StripItem;
  onView: (image: UserImage) => void;
  onRemove: (id: string) => void;
}) {
  const tr = useT();
  const image = isImageMime(item.mime);
  const pending = isPending(item);
  const remote = pending ? "" : item.url;
  // The tile authenticates its <img>; the viewer does its own.
  const src = item.previewUrl || authenticatedURL(remote);
  const viewerSrc = item.previewUrl || remote;
  const progressText = pending
    ? item.progress == null ? tr("composer.uploadQueued") : tr("composer.uploadingPercent", { percent: String(item.progress) })
    : "";
  return (
    <div
      data-testid="composer-attachment"
      data-pending={pending ? "true" : undefined}
      className={
        image
          ? "relative group w-14 h-14 rounded-lg overflow-hidden border border-[var(--kin-hairline-strong)] bg-[var(--kin-fill-strong)]"
          : "relative group flex items-center gap-2 max-w-[220px] rounded-lg border border-[var(--kin-hairline-strong)] bg-[var(--kin-fill-strong)] px-2 py-1.5"
      }
      title={`${item.name} (${formatBytes(item.size)})`}
    >
      {image ? (
        <Button
          variant="quiet"
          onClick={() => onView({ name: item.name, src: viewerSrc })}
          aria-label={pending ? `${tr("composer.viewImage", { name: item.name })} · ${progressText}` : tr("composer.viewImage", { name: item.name })}
          className="block h-full w-full rounded-lg p-0 hover:bg-transparent"
        >
          <img src={src} alt={item.name} className="w-full h-full object-cover" />
          {pending && (
            <span data-testid="composer-upload-progress" className="pointer-events-none absolute inset-x-0 bottom-0 bg-black/60 py-0.5 text-center text-micro leading-3 text-white">
              {item.progress == null ? "…" : `${item.progress}%`}
            </span>
          )}
        </Button>
      ) : (
        <>
          <IconFile size={14} className="text-kin-muted shrink-0" />
          <div className="min-w-0">
            <div className="text-body text-kin-text truncate">{item.name}</div>
            <div className={pending ? "text-caption text-kin-blue" : "text-caption text-kin-muted"}>
              {pending ? progressText : formatBytes(item.size)}
            </div>
          </div>
        </>
      )}
      <button
        type="button"
        onClick={(event) => { event.stopPropagation(); onRemove(item.id); }}
        data-touch-mini
        className={
          image
            ? "touch-mini absolute top-0.5 right-0.5 w-4 h-4 rounded-full bg-black/60 text-white flex items-center justify-center opacity-100 sm:opacity-0 sm:group-hover:opacity-100 focus-visible:opacity-100 transition-opacity"
            : "touch-mini ml-1 w-4 h-4 rounded-full bg-black/40 text-white flex items-center justify-center opacity-70 hover:opacity-100 shrink-0"
        }
        aria-label={tr("composer.removeFile")}
        title={tr("composer.removeFile")}
      >
        <IconX size={10} strokeWidth={2.5} />
      </button>
    </div>
  );
}

export default function Composer({
  placeholder, disabled, busy, running, stopping, onStop, initialValue = "", initialAttachments = [],
  focusSignal = 0, onValueChange, onAttachmentsChange, agents = [], roles = [], hostAgentId, fileSearch,
  footer, footerWide = false, blockSend = false, sendLabel, runHints, onSubmit,
}: Props) {
  const tr = useT();
  const pushToast = useAppStore((s) => s.pushToast);
  const resolvedPlaceholder = placeholder ?? tr("composer.placeholder");
  const [value, setValue] = useState(initialValue);
  const [menu, setMenu] = useState<"slash" | "mention" | null>(null);
  const [mentionQuery, setMentionQuery] = useState("");
  const [slashQuery, setSlashQuery] = useState("");
  const [fileMatches, setFileMatches] = useState<string[]>([]);
  const [fileSearching, setFileSearching] = useState(false);
  const fileSearchSeq = useRef(0);
  const [items, setItems] = useState<StripItem[]>(initialAttachments);
  const uploading = items.some(isPending);
  const [viewing, setViewing] = useState<UserImage | null>(null);
  const itemsRef = useRef<StripItem[]>(items);
  const pendingSeq = useRef(0);
  const controllers = useRef(new Map<string, AbortController>());
  const cancelled = useRef(new Set<string>());
  const mounted = useRef(true);
  const [focused, setFocused] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const restoreFocusAfterSend = useRef(false);
  const inputWasDisabled = useRef(!!(disabled || busy || stopping));
  const mentionListRef = useRef<HTMLDivElement>(null);
  const slashListRef = useRef<HTMLDivElement>(null);
  const submitIntent = useRef<"queue" | "interrupt">("queue");
  const consumedKey = useRef("");
  const dismissedSlash = useRef<string | null>(null);

  function commitItems(next: StripItem[]) {
    const before = completedOf(itemsRef.current);
    const after = completedOf(next);
    itemsRef.current = next;
    setItems(next);
    if (before.length !== after.length || before.some((item, i) => item.id !== after[i]?.id)) {
      onAttachmentsChange?.(after);
    }
  }

  const updateItems = (fn: (prev: StripItem[]) => StripItem[]) => commitItems(fn(itemsRef.current));

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      for (const controller of controllers.current.values()) controller.abort();
      controllers.current.clear();
      for (const item of itemsRef.current) if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
    };
  }, []);

  useEffect(() => {
    setValue(initialValue);
    if (initialValue !== value) {
      if (menu === "slash") closeSlash();
      else if (menu === "mention") setMenu(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialValue]);

  useEffect(() => {
    if (focusSignal) textareaRef.current?.focus({ preventScroll: true });
  }, [focusSignal, disabled]);

  useEffect(() => {
    const inputDisabled = !!(disabled || busy || stopping);
    const wasDisabled = inputWasDisabled.current;
    inputWasDisabled.current = inputDisabled;
    if (!wasDisabled || inputDisabled) return;
    const owed = restoreFocusAfterSend.current;
    restoreFocusAfterSend.current = false;
    if (!owed || !mounted.current || document.activeElement !== document.body) return;
    requestAnimationFrame(() => {
      if (mounted.current && document.activeElement === document.body) textareaRef.current?.focus({ preventScroll: true });
    });
  }, [disabled, busy, stopping]);

  function adjustTextareaHeight() {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    const maxH = parseFloat(getComputedStyle(el).maxHeight);
    const contentH = el.scrollHeight;
    const capped = Number.isFinite(maxH) && maxH > 0 ? Math.min(contentH, maxH) : contentH;
    el.style.height = `${capped}px`;
    el.style.overflowY = contentH > capped ? "auto" : "hidden";
  }

  useEffect(() => { adjustTextareaHeight(); }, [value]);

  useEffect(() => {
    const onResize = () => adjustTextareaHeight();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const available = agents.filter((a) => a.available);
  const agentMatches = useMemo(() => available.filter((a) => a.id.toLowerCase().includes(mentionQuery.toLowerCase())), [available, mentionQuery]);

  useEffect(() => {
    const query = mentionQuery.trim();
    const seq = ++fileSearchSeq.current;
    setFileMatches((prev) => (prev.length === 0 ? prev : []));
    if (menu !== "mention" || !fileSearch || query === "") return setFileSearching(false);
    setFileSearching(true);
    const timer = window.setTimeout(() => {
      void fileSearch(query)
        .then((files) => { if (seq === fileSearchSeq.current) setFileMatches(files); })
        .catch(() => { if (seq === fileSearchSeq.current) setFileMatches([]); })
        .finally(() => { if (seq === fileSearchSeq.current) setFileSearching(false); });
    }, FILE_SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [mentionQuery, menu, fileSearch]);

  const mentionOptions = useMemo<MentionOption[]>(() => [
    ...agentMatches.map((a): MentionOption => ({ kind: "agent", key: `agent:${a.id}`, agent: a })),
    ...fileMatches.map((path): MentionOption => ({ kind: "file", key: `file:${path}`, path })),
  ], [agentMatches, fileMatches]);

  const [mentionIndex, setMentionIndex] = useMenuIndex(mentionQuery, mentionOptions.length, mentionListRef);
  const roleList = roles ?? NO_ROLES;
  const slashMatches = useMemo(() => filterRoles(roleList, slashQuery), [roleList, slashQuery]);
  const [slashIndex, setSlashIndex] = useMenuIndex(slashQuery, slashMatches.length, slashListRef);

  function resetMenus(clearDismissedSlash = true) {
    setMenu(null);
    setMentionQuery("");
    setMentionIndex(0);
    setSlashQuery("");
    setSlashIndex(0);
    if (clearDismissedSlash) dismissedSlash.current = null;
  }

  function closeSlash() { resetMenus(); }

  function focusAndResizeTextarea() {
    requestAnimationFrame(() => {
      textareaRef.current?.focus();
      adjustTextareaHeight();
    });
  }

  function pickSlashRole(index = slashIndex) {
    const role = slashMatches[index] ?? slashMatches[0];
    if (!role) return;
    const next = insertRole(value.replace(SLASH_TOKEN_RE, ""), role);
    setValue(next);
    onValueChange?.(next);
    closeSlash();
    focusAndResizeTextarea();
  }

  async function addFiles(files: FileList | File[] | null) {
    const list = Array.from(files ?? []);
    if (list.length === 0) return;

    const placeholders: PendingAttachment[] = [];
    for (const f of list) {
      if (f.size > MAX_UPLOAD_BYTES) {
        pushToast(tr("composer.fileTooLarge", { name: f.name || "file", max: String(MAX_UPLOAD_BYTES >> 20) }), "error");
        continue;
      }
      placeholders.push({
        pending: true, id: `pending-${Date.now()}-${pendingSeq.current++}`, name: f.name || "file",
        mime: f.type, size: f.size, progress: null,
        previewUrl: isImageMime(f.type) ? URL.createObjectURL(f) : undefined, file: f,
      });
    }
    if (placeholders.length === 0) {
      if (fileRef.current) fileRef.current.value = "";
      return;
    }
    commitItems([...itemsRef.current, ...placeholders]);
    const patchPending = (id: string, progress: number) =>
      updateItems((prev) => prev.map((it) => (it.id === id && isPending(it) && it.progress !== progress ? { ...it, progress } : it)));
    try {
      for (const entry of placeholders) {
        const controller = new AbortController();
        controllers.current.set(entry.id, controller);
        patchPending(entry.id, 0);
        try {
          const up = await uploadFileWithProgress(
            entry.file,
            (percent) => { if (mounted.current) patchPending(entry.id, percent); },
            { signal: controller.signal },
          );
          controllers.current.delete(entry.id);
          if (!mounted.current) return;
          if (cancelled.current.has(entry.id)) {
            if (entry.previewUrl) URL.revokeObjectURL(entry.previewUrl);
            continue;
          }
          updateItems((prev) => prev.map((it) => (it.id === entry.id ? { ...up, previewUrl: entry.previewUrl } : it)));
        } catch (err) {
          controllers.current.delete(entry.id);
          if (!mounted.current) return;
          if (cancelled.current.has(entry.id) || (err as { name?: string } | null)?.name === "AbortError") continue;
          const msg = err instanceof Error && err.message ? err.message : tr("composer.uploadFailed");
          pushToast(msg.replace(new RegExp('^\\{.*"error"\\s*:\\s*"([^"]+)".*$', "s"), "$1") || tr("composer.uploadFailed"), "error");
          if (entry.previewUrl) URL.revokeObjectURL(entry.previewUrl);
          updateItems((prev) => prev.filter((item) => item.id !== entry.id));
        }
      }
    } finally {
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  function removeAttachment(id: string) {
    const target = itemsRef.current.find((item) => item.id === id);
    if (!target) return;
    if (target.previewUrl) URL.revokeObjectURL(target.previewUrl);
    if (isPending(target)) {
      cancelled.current.add(id);
      controllers.current.get(id)?.abort();
      controllers.current.delete(id);
    }
    commitItems(itemsRef.current.filter((item) => item.id !== id));
  }

  function withAttachments(text: string, ready: Attachment[]): string {
    if (ready.length === 0) return text;
    const lines = ready.map((a) => `- ${a.name || a.id}: ${a.path}`).join("\n");
    const noun = ready.length === 1 ? (isImageMime(ready[0].mime) ? "image" : "file") : "files";
    const block = `Attached ${noun}:\n${lines}`;
    return text ? `${text}\n\n${block}` : block;
  }

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    restoreFocusAfterSend.current = false;
    const text = value.trim();
    const interrupt = submitIntent.current === "interrupt";
    submitIntent.current = "queue";
    const ready = completedOf(itemsRef.current);
    if ((!text && ready.length === 0) || disabled || blockSend || busy || stopping || itemsRef.current.some(isPending)) return;
    const form = textareaRef.current?.form;
    restoreFocusAfterSend.current = document.activeElement === textareaRef.current || !!form?.contains(document.activeElement);
    const payload = withAttachments(text, ready);
    const prevValue = value;
    const prevItems = itemsRef.current;
    for (const a of prevItems) if (a.previewUrl) URL.revokeObjectURL(a.previewUrl);
    setValue("");
    onValueChange?.("");
    resetMenus();
    commitItems([]);
    try {
      await onSubmit(payload, interrupt ? { interrupt: true } : undefined);
    } catch (err) {
      if (!(err as SubmitFailure | undefined)?.keepComposer) {
        const restored = completedOf(prevItems).map(({ previewUrl: _p, ...rest }) => rest);
        setValue(prevValue);
        onValueChange?.(prevValue);
        commitItems(restored);
      }
      useAppStore.getState().pushToast(err instanceof Error ? err.message : "Send failed", "error");
    }
  }

  function onChange(v: string, caret?: number) {
    setValue(v);
    onValueChange?.(v);
    const upto = caret == null ? v : v.slice(0, caret);
    const at = upto.match(MENTION_TOKEN_RE);
    const slash = SLASH_TOKEN_RE.exec(v);
    if (at && isMentionQuery(at[1] ?? "")) {
      setMentionQuery(at[1] ?? "");
      setMenu("mention");
    } else if (slash) {
      if (dismissedSlash.current === v) { setMenu(null); setSlashQuery(""); }
      else { dismissedSlash.current = null; setMenu("slash"); setSlashQuery(slash[1]); }
    } else if (menu === "slash") closeSlash();
    else if (menu === "mention") resetMenus(false);
    if (v.length === 0) resetMenus();
  }

  function insertMentionToken(token: string) {
    const next = MENTION_TOKEN_RE.test(value)
      ? value.replace(MENTION_TOKEN_RE, (m) => `${m.startsWith(" ") || m.startsWith("\n") ? m[0] : ""}@${token} `)
      : (() => {
          const idx = value.toLowerCase().lastIndexOf(`@${mentionQuery.toLowerCase()}`);
          return idx >= 0 ? value.slice(0, idx) + `@${token} ` + value.slice(idx + 1 + mentionQuery.length) : `${value}@${token} `;
        })();
    setValue(next);
    onValueChange?.(next);
    resetMenus(false);
    focusAndResizeTextarea();
  }

  function pickMention() {
    const pick = mentionOptions[mentionIndex] ?? mentionOptions[0];
    if (pick) insertMentionToken(pick.kind === "agent" ? pick.agent.id : pick.path);
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (isImeKeyEvent(e.nativeEvent) || (e.repeat && (e.key === "Enter" || e.key === "Tab"))) return;
    function consume() {
      e.preventDefault();
      consumedKey.current = e.key;
    }
    const handleMenuNav = (count: number, setIdx: Dispatch<SetStateAction<number>>, onPick: () => void, onEsc: () => void): boolean => {
      if (e.key === "Escape") { consume(); onEsc(); return true; }
      if (count === 0) return false;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        consume();
        setIdx((i) => (i + (e.key === "ArrowDown" ? 1 : -1) + count) % count);
        return true;
      }
      if ((e.key === "Enter" && !e.metaKey && !e.ctrlKey && !e.shiftKey) || (e.key === "Tab" && !e.shiftKey)) {
        consume();
        onPick();
        return true;
      }
      return false;
    };
    if (menu === "slash" && handleMenuNav(slashMatches.length, setSlashIndex, pickSlashRole, () => { closeSlash(); dismissedSlash.current = value; })) return;
    if (menu === "mention" && mentionOptions.length > 0 && handleMenuNav(mentionOptions.length, setMentionIndex, pickMention, () => resetMenus(false))) return;
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void submit(); }
  }

  const expanded = Boolean(value.trim()) || items.length > 0 || focused || uploading || focusSignal > 0;
  function focusFromCardSurface(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.target instanceof Element && event.target.closest("button, a, input, textarea, select, [contenteditable='true'], [role='listbox'], [role='menu']")) return;
    event.preventDefault();
    textareaRef.current?.focus();
  }
  const canSend = !disabled && !blockSend && !busy && !stopping && !uploading && (value.trim().length > 0 || completedOf(items).length > 0);
  const menuTitle = fileSearch && (fileMatches.length > 0 || fileSearching) ? "composer.mentionTitleFiles" : "composer.mentionTitle";
  const sendButtonClass = (roundedPill: boolean) => [
    "flex items-center justify-center",
    canSend ? "bg-kin-text text-kin-bg sm:bg-kin-blue sm:text-kin-on-brand" : "",
    roundedPill ? "h-11 rounded-full px-4 text-body font-semibold @xl:h-8" : "h-11 w-11 rounded-full p-0 @xl:h-7 @xl:w-7 @xl:rounded-lg",
  ].join(" ");
  const navHint = `↑↓ ${tr("composer.mentionNav")} · ↵ ${tr("composer.mentionSelect")}`;
  const optionRowClass = (active: boolean, base: string) =>
    `${base} ${active ? "bg-kin-blue/15 text-kin-text" : "hover:bg-[var(--kin-fill-strong)]"}`;

  return (
    <form onSubmit={submit} className="relative">
      {menu === "slash" && (
        <div className="absolute bottom-full left-0 right-0 mb-2 rounded-xl bg-kin-elevated shadow-e2 overflow-hidden z-20">
          <ComposerMenuHeader title={tr("composer.slashActions")} hint={slashMatches.length > 0 ? navHint : undefined} />
          {roleList.length === 0 ? (
            <div className="px-3 py-2.5 text-strong text-kin-secondary">{tr(roles === null ? "composer.slashRolesUnavailable" : "composer.slashNoRoles")}</div>
          ) : slashMatches.length === 0 ? (
            <div className="px-3 py-2.5 text-strong text-kin-secondary">{tr("composer.slashNoMatch")}</div>
          ) : (
            <div
              ref={slashListRef}
              // eslint-disable-next-line kin/no-raw-overlay-role -- slash menu navigation
              role="listbox"
              aria-label={tr("composer.slashActions")}
              className="max-h-[min(40vh,18rem)] overflow-y-auto kin-scroll"
            >
              {slashMatches.map((role, i) => (
                <button
                  key={role.id}
                  type="button"
                  role="option"
                  aria-selected={i === slashIndex}
                  className={optionRowClass(i === slashIndex, "w-full flex flex-col items-start gap-0.5 px-3 py-2.5 text-left text-strong")}
                  onMouseEnter={() => setSlashIndex(i)}
                  onClick={() => pickSlashRole(i)}
                >
                  <span className="w-full truncate font-semibold text-kin-text">{role.name}</span>
                  <span className="w-full truncate text-caption text-kin-muted">{rolePreview(role.prompt)}</span>
                </button>
              ))}
            </div>
          )}
          {slashMatches.length > 0 && <div className="border-t border-[var(--kin-hairline)] px-3 py-2 text-caption text-kin-muted">{tr("composer.slashTip")}</div>}
        </div>
      )}
      {menu === "mention" && (mentionOptions.length > 0 || fileSearching) && (
        <div
          className="absolute bottom-full left-0 right-0 mb-2 rounded-xl bg-kin-elevated shadow-e2 overflow-hidden z-20"
          // eslint-disable-next-line kin/no-raw-overlay-role -- mention menu navigation
          role="listbox"
          aria-label={tr(menuTitle)}
        >
          <ComposerMenuHeader title={tr(menuTitle)} hint={navHint} />
          <div ref={mentionListRef} className="max-h-[min(40vh,18rem)] overflow-y-auto kin-scroll">
            {mentionOptions.map((option, i) => {
              const active = i === mentionIndex;
              const heading = option.kind === "file" && mentionOptions[i - 1]?.kind !== "file" ? (
                <div key={`${option.key}:heading`} className="px-3 py-1.5 text-caption font-semibold uppercase tracking-label text-kin-muted border-t border-[var(--kin-hairline)]">
                  {tr("composer.fileMentionTitle")}
                </div>
              ) : null;
              const row = (
                <button
                  key={option.key}
                  type="button"
                  role="option"
                  aria-selected={active}
                  className={optionRowClass(active, "w-full flex items-center gap-3 px-3 py-2.5 text-left text-strong")}
                  onMouseEnter={() => setMentionIndex(i)}
                  onClick={() => insertMentionToken(option.kind === "agent" ? option.agent.id : option.path)}
                >
                  {option.kind === "agent" ? (
                    <>
                      <span className="font-mono text-kin-blue-ink font-semibold">@{option.agent.id}</span>
                      <span className="text-kin-secondary">
                        {agentDisplayName(option.agent.id)}
                        {` · ${tr(hostAgentId && option.agent.id === hostAgentId ? "composer.roleMain" : "composer.roleWorker")}`}
                        {agentCatalogState(option.agent) === "generic" ? ` · ${tr("agentCatalog.generic")}` : ""}
                      </span>
                    </>
                  ) : (
                    <>
                      <IconFile size={14} className="text-kin-muted shrink-0" />
                      <span className="font-mono text-kin-text truncate">{option.path}</span>
                    </>
                  )}
                </button>
              );
              return heading ? [heading, row] : row;
            })}
            {fileSearching && fileMatches.length === 0 ? <div className="px-3 py-2.5 text-caption text-kin-muted">{tr("composer.fileMentionSearching")}</div> : null}
          </div>
        </div>
      )}

      <div
        data-kin-composer-card
        onPointerDown={focusFromCardSurface}
        className={[
          "@container rounded-2xl border border-transparent bg-kin-elevated px-2.5 py-2 max-sm:shadow-e2 transition-[padding] duration-150 focus-within:border-kin-blue/40",
          "sm:rounded-xl sm:border-[var(--kin-hairline-strong)] sm:bg-[var(--kin-fill)]",
          expanded ? "sm:px-3 sm:py-2.5" : "sm:px-2.5 sm:py-1.5",
        ].join(" ")}
      >
        {items.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-2">
            {items.map((item) => (
              <AttachmentTile key={item.id} item={item} onView={setViewing} onRemove={removeAttachment} />
            ))}
          </div>
        )}
        <input ref={fileRef} type="file" multiple className="hidden" onChange={(e) => void addFiles(e.target.files)} />
        <div className={expanded ? "flex flex-col" : "flex flex-col @xl:flex-row @xl:items-center @xl:gap-1.5"}>
          <textarea
            ref={textareaRef}
            rows={1}
            value={value}
            disabled={disabled || busy || stopping}
            onPaste={(e) => {
              const files = Array.from(e.clipboardData.files);
              if (files.length > 0) { e.preventDefault(); void addFiles(files); }
            }}
            onChange={(e) => { onChange(e.target.value, e.target.selectionStart ?? undefined); requestAnimationFrame(adjustTextareaHeight); }}
            onClick={(e) => onChange(e.currentTarget.value, e.currentTarget.selectionStart ?? undefined)}
            onKeyUp={(e) => {
              if (consumedKey.current === e.key) { consumedKey.current = ""; return; }
              if ((menu === "mention" || menu === "slash") && (e.key === "ArrowDown" || e.key === "ArrowUp")) return;
              onChange(e.currentTarget.value, e.currentTarget.selectionStart ?? undefined);
            }}
            onKeyDown={onKeyDown}
            onInput={adjustTextareaHeight}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
            placeholder={resolvedPlaceholder}
            className={`kin-scroll resize-none bg-transparent text-strong text-kin-text placeholder:text-kin-muted outline-none max-h-[min(40vh,280px)] overflow-y-auto transition-[min-height] duration-150 ${
              expanded ? "w-full min-h-11 leading-ui" : "kin-composer-input w-full min-w-0 min-h-11 flex-none py-[11px] leading-ui @xl:flex-1 @xl:min-h-7 @xl:py-0"
            }`}
          />
          <div data-kin-composer-row className={`flex min-w-0 flex-nowrap items-center gap-1.5 [&>button]:shrink-0 ${expanded ? "mt-2" : "mt-1.5 @xl:mt-0"}`}>
            <Button
              type="button"
              variant="quiet"
              onClick={() => fileRef.current?.click()}
              disabled={disabled || busy || stopping || uploading}
              className={`rounded-lg p-0 text-kin-muted hover:text-kin-text hover:bg-[var(--kin-fill-strong)] flex items-center justify-center ${
                expanded ? "w-11 h-11 @xl:w-7 @xl:h-7 @xl:-ml-1" : "w-11 h-11 @xl:w-6 @xl:h-6"
              }`}
              aria-label={tr("composer.attachFile")}
              title={tr("composer.attachFile")}
            >
              <IconPlus size={expanded ? 18 : 17} className="sm:hidden" strokeWidth={2} />
              <IconImage size={expanded ? 15 : 14} className="hidden sm:block" />
            </Button>
            {footer ? (
              <div
                className={[
                  "min-w-0 flex-1",
                  footerWide ? "overflow-x-auto" : "",
                  footerWide ? "" : "md:hidden",
                ].join(" ")}
              >
                {footer}
              </div>
            ) : null}
            {uploading && (
              <span className="text-caption text-kin-muted">{tr("composer.uploading")}</span>
            )}
            <span
              className={[
                "flex-none text-caption text-kin-muted items-center gap-1",
                expanded ? "hidden @xl:inline-flex" : "hidden",
              ].join(" ")}
            >
              <kbd className="rounded border border-[var(--kin-hairline-strong)] px-1 font-semibold">
                @
              </kbd>
              {tr("composer.agent")}
            </span>
            <span
              className={[
                "flex-none text-caption text-kin-muted items-center gap-1",
                expanded ? "hidden @xl:inline-flex" : "hidden",
              ].join(" ")}
            >
              <kbd className="rounded border border-[var(--kin-hairline-strong)] px-1 font-semibold">⌘↵</kbd>
              {sendLabel ?? tr("composer.send")}
            </span>
            {running && onStop ? (
              <Button
                type="button"
                variant="secondary"
                onClick={() => void onStop()}
                disabled={stopping || busy}
                className="ml-auto h-11 w-11 rounded-full border-kin-red/35 bg-kin-red/15 p-0 text-kin-red-ink @xl:h-7 @xl:w-7 @xl:rounded-lg"
                aria-label={tr("composer.stop")}
                title={runHints?.stop ?? tr("composer.stop")}
              >
                <IconStop size={13} strokeWidth={2} />
              </Button>
            ) : (
              <Button
                type="submit"
                variant={canSend ? "default" : "quiet"}
                disabled={!canSend}
                className={`ml-auto ${sendButtonClass(Boolean(sendLabel))}`}
                aria-label={busy ? tr("composer.sending") : (sendLabel ?? tr("composer.send"))}
              >
                {busy ? <IconSpinner size={15} strokeWidth={2} /> : sendLabel ? <span>{sendLabel}</span> : <IconSend size={15} strokeWidth={2} />}
              </Button>
            )}
            {running && value.trim() ? (
              <>
                <Button
                  type="submit"
                  variant="secondary"
                  onClick={() => { submitIntent.current = "interrupt"; }}
                  disabled={disabled || blockSend || busy || stopping || uploading}
                  className="h-11 w-11 rounded-full border-kin-orange/40 bg-kin-orange/15 p-0 text-kin-orange-ink @xl:h-7 @xl:w-7 @xl:rounded-lg"
                  aria-label={tr("composer.interruptSend")}
                  title={runHints?.interrupt ?? tr("composer.interruptSend")}
                >
                  <IconAlert size={13} strokeWidth={2} />
                </Button>
                <Button
                  type="submit"
                  variant={canSend ? "default" : "quiet"}
                  onClick={() => { submitIntent.current = "queue"; }}
                  disabled={disabled || blockSend || busy || stopping || uploading}
                  className={sendButtonClass(false)}
                  aria-label={tr("composer.send")}
                  title={tr("composer.sendQueuedHint")}
                >
                  {busy ? <IconSpinner size={15} strokeWidth={2} /> : <IconSend size={15} strokeWidth={2} />}
                </Button>
              </>
            ) : null}
          </div>
        </div>
      </div>
      <ImageViewer image={viewing} onClose={() => setViewing(null)} />
    </form>
  );
}

function ComposerMenuHeader({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="px-3 py-2 text-caption font-semibold uppercase tracking-label text-kin-muted flex items-center justify-between">
      <span>{title}</span>
      {hint && <span className="normal-case tracking-normal font-normal text-caption">{hint}</span>}
    </div>
  );
}
