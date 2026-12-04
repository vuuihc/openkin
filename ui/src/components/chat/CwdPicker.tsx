import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { recentCwds } from "../../api/client";
import { useCoarsePointer } from "../../hooks/useMediaQuery";
import { useT } from "../../i18n/react";
import { cwdPickerMode } from "../../lib/devices";
import { isKinDesktop, pickDirectory } from "../../lib/desktop";
import { projectLabel, shortPath } from "../../lib/paths";
import { useAppStore } from "../../store/appStore";
import Button from "../ui/Button";
import MachineBrowser from "./MachineBrowser";

function sameDirs(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((dir, i) => dir === b[i]);
}

type Props = {
  cwd: string;
  onChange: (cwd: string) => void;
  /** Once a real task has started, cwd is locked. */
  locked?: boolean;
  /** Single-row footer: tighter path chip. */
  compact?: boolean;
  className?: string;
  suggestions?: string[];
  device?: string;
};

export default function CwdPicker({ cwd, onChange, locked, compact, className, suggestions, device }: Props) {
  const tr = useT();
  const [editing, setEditing] = useState(false);
  const [browsing, setBrowsing] = useState(false);
  const [dirs, setDirs] = useState<string[]>([]);
  const [draft, setDraft] = useState(cwd);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const chipRef = useRef<HTMLButtonElement>(null);
  const native = cwdPickerMode(isKinDesktop(), device) === "native";

  useEffect(() => setDraft(cwd), [cwd]);

  useEffect(() => {
    if (suggestions) setDirs((prev) => (sameDirs(prev, suggestions) ? prev : suggestions));
    else recentCwds().then(setDirs).catch(() => setDirs([]));
    if (!editing) return;
    const t = window.setTimeout(() => inputRef.current?.focus(), 20);
    return () => window.clearTimeout(t);
  }, [editing, suggestions]);

  function commit(value: string) {
    const v = value.trim();
    if (v) onChange(v);
    setEditing(false);
  }

  async function openNativePicker() {
    if (locked || busy) return;
    setBusy(true);
    try {
      const path = await pickDirectory({ defaultPath: cwd || undefined, title: tr("cwd.selectTitle") });
      if (path) onChange(path);
    } finally {
      setBusy(false);
    }
  }

  const openBrowser = () => {
    if (native) void openNativePicker();
    else { setEditing(false); setBrowsing(true); }
  };

  const rowClass = `flex items-center text-kin-muted min-w-0 ${compact ? "gap-1.5 text-caption px-0" : "gap-2 text-body px-0.5"} ${className ?? ""}`.trim();

  if (locked) {
    return (
      <div className={rowClass}>
        <FolderIcon />
        <span className="font-medium text-kin-secondary shrink-0">{projectLabel(cwd)}</span>
        {cwd && <PathHoverTag cwd={cwd} compact={compact} />}
        {!compact && <span className="ml-auto text-caption uppercase tracking-label opacity-70">{tr("cwd.locked")}</span>}
      </div>
    );
  }

  if (editing) {
    return (
      <div className={`flex items-center gap-2 ${className ?? ""}`}>
        <FolderIcon />
        <input
          ref={inputRef}
          list="kin-cwd-suggestions"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") { e.preventDefault(); commit(draft); }
            else if (e.key === "Escape") { setDraft(cwd); setEditing(false); }
          }}
          onBlur={() => commit(draft)}
          placeholder={native ? "/Users/… or use Browse" : processPlaceholder()}
          className="flex-1 min-w-0 rounded-md border border-kin-blue/40 bg-[var(--kin-fill)] px-2 py-1 text-body font-mono text-kin-text outline-none"
        />
        <datalist id="kin-cwd-suggestions">{dirs.map((d) => <option key={d} value={d} />)}</datalist>
        <Button variant="quiet" onMouseDown={(e) => e.preventDefault()} onClick={openBrowser} className="flex-none px-1.5 py-1 text-caption font-medium text-kin-blue-ink!">
          {tr("cwd.browseEllipsis")}
        </Button>
      </div>
    );
  }

  const chipTitle = cwd ? tr("cwd.workingDir", { path: cwd }) : tr(native ? "cwd.browseForFolder" : "cwd.setCwd");

  return (
    <div className={`rounded-md ${rowClass}`}>
      <MachineBrowser
        open={browsing}
        device={device}
        initialPath={cwd}
        anchorRef={chipRef}
        onClose={() => setBrowsing(false)}
        onTypePath={() => { setBrowsing(false); setEditing(true); }}
        onPick={(path) => { setBrowsing(false); onChange(path); }}
      />
      <Button
        ref={chipRef}
        variant="quiet"
        disabled={busy}
        onClick={openBrowser}
        aria-label={chipTitle}
        aria-haspopup={native ? undefined : "dialog"}
        aria-expanded={native ? undefined : browsing}
        title={chipTitle}
        className={`min-w-0 flex-none justify-start rounded-md text-left font-normal [&>span]:min-w-0 [&>span>span]:min-w-0 ${compact ? "px-1 py-0.5" : "px-1 py-1"}`}
      >
        <span className={`inline-flex min-w-0 items-center ${compact ? "gap-1.5" : "gap-2"}`}>
          <FolderIcon />
          {cwd
            ? <span className="truncate font-medium text-kin-secondary">{projectLabel(cwd)}</span>
            : <span className="truncate text-kin-orange-ink">{tr(native ? "cwd.chooseFolder" : "cwd.chooseCwd")}</span>}
        </span>
      </Button>
      {cwd && <PathHoverTag cwd={cwd} compact={compact} />}
      <Button variant="quiet" disabled={busy} onClick={openBrowser} className="flex-none px-1.5 text-caption font-medium text-kin-blue-ink!">
        {busy ? "…" : tr("cwd.browse")}
      </Button>
      <Button variant="quiet" onClick={() => setEditing(true)} className="flex-none px-1.5 text-caption text-kin-muted! hover:text-kin-secondary!" title={tr("cwd.typePath")}>
        {tr("cwd.edit")}
      </Button>
      {dirs.length > 0 && !cwd && <div className="hidden" />}
    </div>
  );
}

function processPlaceholder(): string {
  const ua = typeof navigator !== "undefined" ? navigator.userAgent : "";
  return /Win/i.test(ua) ? "C:\\Users\\…\\project" : "/Users/…/project";
}

function PathHoverTag({ cwd, compact }: { cwd: string; compact?: boolean }) {
  const tr = useT();
  const coarse = useCoarsePointer();
  const pushToast = useAppStore((s) => s.pushToast);
  const anchorRef = useRef<HTMLSpanElement>(null);
  const closeTimerRef = useRef<number | null>(null);
  const [rect, setRect] = useState<{ left: number; bottom: number } | null>(null);

  const cancelHide = () => {
    if (closeTimerRef.current == null) return;
    window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = null;
  };
  useEffect(() => cancelHide, []);

  function show() {
    cancelHide();
    const r = anchorRef.current?.getBoundingClientRect();
    if (!r) return;
    setRect({
      left: Math.min(Math.max(8, r.left), Math.max(8, window.innerWidth - 348)),
      bottom: window.innerHeight - r.top + 4,
    });
  }

  function scheduleHide() {
    cancelHide();
    closeTimerRef.current = window.setTimeout(() => setRect(null), 120);
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(cwd);
      pushToast(tr("cwd.copied"), "info");
    } catch {
      pushToast(tr("cwd.copyFailed"), "error");
    }
  }

  return (
    <span
      ref={anchorRef}
      className={["relative flex min-h-11 min-w-0 flex-1 items-center rounded-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-kin-focus-ring", coarse ? "" : "sm:min-h-0"].filter(Boolean).join(" ")}
      role="button"
      tabIndex={0}
      aria-label={`${tr("cwd.workingDir", { path: cwd })}. ${tr("cwd.copy")}`}
      title={cwd}
      onMouseEnter={show}
      onMouseLeave={scheduleHide}
      onFocus={show}
      onBlur={scheduleHide}
      onClick={() => void copy()}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          void copy();
        } else if (event.key === "Escape") {
          cancelHide();
          setRect(null);
        }
      }}
    >
      <span className="min-w-0 truncate font-mono opacity-80 text-caption">{shortPath(cwd, compact ? 18 : 48)}</span>
      {rect && createPortal(
        <span
          className="fixed z-50 flex max-w-popover items-center gap-1.5 rounded-lg border border-[var(--kin-hairline-strong)] bg-kin-panel px-2 py-1 shadow-e2"
          style={{ left: rect.left, bottom: rect.bottom }}
          onMouseEnter={cancelHide}
          onMouseLeave={scheduleHide}
          onFocus={cancelHide}
          onBlur={scheduleHide}
        >
          <span className="max-w-path truncate font-mono text-caption text-kin-secondary">{cwd}</span>
          <Button variant="quiet" onClick={(event) => { event.stopPropagation(); void copy(); }} className="flex-none px-1.5 py-0.5 text-caption font-medium text-kin-blue-ink!">
            {tr("cwd.copy")}
          </Button>
        </span>,
        document.body,
      )}
    </span>
  );
}

function FolderIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" className="flex-none opacity-70" aria-hidden>
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
    </svg>
  );
}
