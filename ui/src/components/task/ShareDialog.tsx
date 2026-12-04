import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  createSessionShare,
  getSessionShare,
  revokeSessionShare,
  ApiError,
  type SessionShareState,
} from "../../api/client";
import { useT } from "../../i18n/react";
import { trapTabFocus } from "../../lib/overlayOwnsKeyboard";
import Button from "../ui/Button";
import TextInput from "../ui/TextInput";

export default function ShareDialog({
  open,
  onClose,
  taskId,
}: {
  open: boolean;
  onClose: () => void;
  taskId: string;
}) {
  const tr = useT();
  const [state, setState] = useState<SessionShareState | null>(null);
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const restoreRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  const loadSeq = useRef(0);

  const errorText = (err: unknown) => (err instanceof ApiError ? err.message : String(err));

  const load = useCallback(async () => {
    const seq = ++loadSeq.current;
    try {
      const next = await getSessionShare(taskId);
      if (seq !== loadSeq.current) return;
      setState(next);
      if (!next.active) setUrl("");
    } catch (err) {
      if (seq !== loadSeq.current) return;
      setState(null);
      setError(errorText(err));
    }
  }, [taskId]);

  useEffect(() => {
    setUrl("");
  }, [taskId]);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setCopied(false);
    setState(null);
    void load();
  }, [open, load]);

  useEffect(() => {
    if (!open) return;
    restoreRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusTimer = window.setTimeout(() => panelRef.current?.focus(), 0);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (panelRef.current) trapTabFocus(panelRef.current, event);
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener("keydown", onKeyDown, true);
      restoreRef.current?.focus?.({ preventScroll: true });
    };
  }, [open]);

  if (!open) return null;

  async function runAction(work: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  function create() {
    // Any read still in flight describes the world before this link existed.
    loadSeq.current++;
    return runAction(async () => {
      const created = await createSessionShare(taskId);
      setUrl(`${window.location.origin}/s/${created.token}`);
      setState({ active: true, created_at: created.created_at, expires_at: created.expires_at });
      window.setTimeout(() => {
        const el = inputRef.current;
        if (!el) return;
        el.focus();
        el.scrollLeft = 0;
      }, 0);
    });
  }

  function revoke() {
    return runAction(async () => {
      await revokeSessionShare(taskId);
      setState({ active: false });
      setUrl("");
    });
  }

  async function copy() {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(url);
      } else {
        throw new Error("clipboard unavailable");
      }
      setCopied(true);
    } catch {
      inputRef.current?.select();
      setCopied(false);
    }
  }

  const active = state?.active === true;
  const status =
    state !== null
      ? active
        ? tr("task.shareActive")
        : tr("task.shareInactive")
      : error
        ? null
        : tr("task.shareLoading");

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center md:items-center">
      <button
        type="button"
        tabIndex={-1}
        aria-hidden="true"
        onClick={onClose}
        className="kin-scrim-enter absolute inset-0 bg-black/55"
      />
      {/* `kin-sheet-surface` rather than a panel colour plus a hairline: the
          panel is a step above a full-screen scrim, so the drop separates it
          and a 1px edge would be the same box drawn twice. */}
      <div
        ref={panelRef}
        // eslint-disable-next-line kin/no-raw-overlay-role -- the share sheet owns its focus trap, Escape and scrim
        role="dialog"
        aria-modal="true"
        aria-label={tr("task.shareTitle")}
        tabIndex={-1}
        className="kin-sheet-surface kin-sheet-enter relative z-10 flex max-h-[85dvh] w-full flex-col overflow-y-auto rounded-t-2xl p-4 pb-[max(1rem,env(safe-area-inset-bottom))] outline-none md:max-w-md md:rounded-2xl md:pb-4 kin-scroll"
      >
        <h2 className="text-subtitle font-semibold text-kin-text">{tr("task.shareTitle")}</h2>
        <p className="mt-1 text-body text-kin-muted">{tr("task.shareDesc")}</p>

        {url ? (
          <div className="mt-3 space-y-2">
            <div className="space-y-1">
              <span className="text-caption font-medium uppercase tracking-label text-kin-muted">
                {tr("task.shareLinkLabel")}
              </span>
              <TextInput
                ref={inputRef}
                isLabelHidden
                label={tr("task.shareLinkLabel")}
                readOnly
                value={url}
                onFocus={(event) => event.target.select()}
                className="w-full font-mono text-body"
              />
            </div>
            <p className="text-caption text-kin-muted">{tr("task.shareOnlyOnce")}</p>
            <Button variant="secondary" onClick={() => void copy()} className="min-h-11 w-full">
              {copied ? tr("task.shareCopied") : tr("task.shareCopy")}
            </Button>
          </div>
        ) : (
          status && (
            <p className="mt-3 text-body text-kin-secondary" role="status">
              {status}
            </p>
          )
        )}

        {error && <p className="mt-2 text-body text-kin-red-ink">{error}</p>}

        <div className="mt-4 flex flex-wrap gap-2">
          {!active ? (
            <Button
              variant="default"
              onClick={() => void create()}
              disabled={busy}
              className="min-h-11 flex-1"
            >
              {busy ? tr("task.shareCreating") : tr("task.shareCreate")}
            </Button>
          ) : (
            <Button
              variant="secondary"
              onClick={() => void revoke()}
              disabled={busy}
              className="min-h-11 flex-1 rounded-xl border-kin-red/35 bg-transparent font-medium text-kin-red-ink hover:bg-kin-red/10"
            >
              {busy ? tr("task.shareRevoking") : tr("task.shareRevoke")}
            </Button>
          )}
          <Button variant="secondary" onClick={onClose} className="min-h-11">
            {tr("common.close")}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
