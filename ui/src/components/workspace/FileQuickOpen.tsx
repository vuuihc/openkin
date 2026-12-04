import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { searchTaskSourceFiles } from "../../api/client";
import { useT } from "../../i18n/react";
import { isImeKeyEvent } from "../../lib/ime";
import { trapTabFocus } from "../../lib/overlayOwnsKeyboard";
import { IconSearch, IconSpinner } from "../icons";
import Button from "../ui/Button";

export const QUICK_OPEN_DEBOUNCE_MS = 150;

const QUICK_OPEN_MAX_QUERY = 200;

const LIST_ID = "kin-file-quick-open-list";
const rowId = (index: number) => `${LIST_ID}-${index}`;

function focusedDialog(): Element | null {
  const active = document.activeElement;
  return active instanceof Element ? active.closest('[role="dialog"], [role="alertdialog"]') : null;
}

export function queryTooLong(query: string): boolean {
  return new TextEncoder().encode(query).length > QUICK_OPEN_MAX_QUERY;
}

type Props = {
  taskId: string;
  open: boolean;
  onClose: () => void;
  onOpenPath: (path: string) => void;
};

type Answer = { query: string; files: string[]; truncated: boolean };
type Failure = { query: string; message: string };

/** A repo-relative path split the way a finder row draws it. */
export function splitFilePath(path: string): { dir: string; name: string } {
  const cut = path.lastIndexOf("/");
  return cut < 0 ? { dir: "", name: path } : { dir: path.slice(0, cut), name: path.slice(cut + 1) };
}

/** The daemon's own complaint when it sent one, the surface's sentence otherwise. */
function searchErrorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

export default function FileQuickOpen({ taskId, open, onClose, onOpenPath }: Props) {
  const tr = useT();
  const [query, setQuery] = useState("");
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [active, setActive] = useState(0);
  const [retry, setRetry] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const seqRef = useRef(0);

  useEffect(() => {
    seqRef.current += 1;
    setQuery("");
    setAnswer(null);
    setFailure(null);
    setActive(0);
    setRetry(0);
    if (!open) return;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const timer = window.setTimeout(() => inputRef.current?.focus(), 30);
    return () => {
      window.clearTimeout(timer);
      previous?.focus?.();
    };
  }, [open, taskId]);

  const trimmed = query.trim();
  const tooLong = queryTooLong(trimmed);

  useEffect(() => {
    if (!open) return;
    const seq = ++seqRef.current;
    if (!trimmed || tooLong) {
      setAnswer(null);
      setFailure(null);
      return;
    }
    // A shorter query's rows are not selectable under a longer one.
    setAnswer(null);
    setFailure(null);
    const timer = window.setTimeout(() => {
      void searchTaskSourceFiles(taskId, trimmed)
        .then((res) => {
          if (seq !== seqRef.current) return;
          setAnswer({
            query: trimmed,
            files: Array.isArray(res.files) ? res.files : [],
            truncated: res.truncated === true,
          });
          setActive(0);
        })
        .catch((err) => {
          if (seq !== seqRef.current) return;
          setFailure({
            query: trimmed,
            message: searchErrorMessage(err, tr("workspace.find.failed")),
          });
          setActive(0);
        });
    }, QUICK_OPEN_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [open, taskId, trimmed, tooLong, retry, tr]);

  const current = answer && answer.query === trimmed ? answer : null;
  const currentFailure = failure && failure.query === trimmed ? failure : null;
  const files = current?.files ?? [];
  const loading = trimmed !== "" && !tooLong && !current && !currentFailure;

  useEffect(() => {
    if (!open) return;
    const row = listRef.current?.querySelector<HTMLElement>(`[data-row-index="${active}"]`);
    row?.scrollIntoView?.({ block: "nearest" });
  }, [active, open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (isImeKeyEvent(event) || event.defaultPrevented) return;
      if (event.key !== "Escape" && event.key !== "Tab") return;
      const root = rootRef.current;
      if (!root) return;
      const layer = focusedDialog();
      if (layer && layer !== root && !root.contains(layer)) return;
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
        return;
      }
      trapTabFocus(root, event, { focusOutsideToFirst: true });
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onClose]);

  const rows = files.map((path) => ({ path, ...splitFilePath(path) }));

  if (!open) return null;

  function choose(path: string) {
    onClose();
    onOpenPath(path);
  }

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    // Escape during IME composition cancels the composition, not the dialog.
    if (isImeKeyEvent(event.nativeEvent)) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (rows.length > 0) setActive((i) => Math.min(rows.length - 1, i + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (rows.length > 0) setActive((i) => Math.max(0, i - 1));
    } else if (event.key === "Enter") {
      if (rows.length === 0) return;
      event.preventDefault();
      const row = rows[Math.min(active, rows.length - 1)];
      if (row) choose(row.path);
    }
  }

  return (
    <div
      ref={rootRef}
      className="fixed inset-0 z-[90] flex items-start justify-center pt-[10vh] px-4 bg-black/55 backdrop-blur-[2px]"
      // eslint-disable-next-line kin/no-raw-overlay-role -- quick-open owns its focus trap, Escape and stacking
      role="dialog"
      aria-modal="true"
      aria-label={tr("workspace.find.title")}
      // Where focus lands when the dialog has nothing focusable to hold it.
      tabIndex={-1}
      data-file-quick-open=""
      onKeyDown={onKeyDown}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-palette rounded-2xl overflow-hidden bg-kin-panel/90 backdrop-blur-[50px] shadow-e3">
        <div className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--kin-hairline)]">
          <IconSearch size={18} className="text-kin-muted flex-none" />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={tr("workspace.find.placeholder")}
            aria-label={tr("workspace.find.placeholder")}
            role="combobox"
            aria-expanded={rows.length > 0}
            aria-controls={rows.length > 0 ? LIST_ID : undefined}
            aria-activedescendant={rows.length > 0 ? rowId(active) : undefined}
            aria-autocomplete="list"
            maxLength={QUICK_OPEN_MAX_QUERY}
            autoComplete="off"
            spellCheck={false}
            className="flex-1 min-w-0 bg-transparent text-title text-kin-text outline-none placeholder:text-kin-muted"
          />
          {loading && <IconSpinner size={14} className="text-kin-muted flex-none" />}
          <kbd className="text-caption text-kin-muted border border-[var(--kin-hairline-strong)] rounded px-1.5 py-0.5">
            esc
          </kbd>
        </div>

        <div ref={listRef} className="max-h-[min(420px,55vh)] overflow-y-auto kin-scroll p-2">
          {(() => {
            const stateMessage = tooLong
              ? tr("workspace.find.tooLong")
              : currentFailure
                ? currentFailure.message
                : trimmed === ""
                  ? tr("workspace.find.hint")
                  : rows.length === 0
                    ? loading
                      ? tr("workspace.find.searching")
                      : tr("workspace.find.noMatches")
                    : null;
            const statusText = tooLong
              ? tr("workspace.find.tooLong")
              : loading
                ? tr("workspace.find.searching")
                : currentFailure
                  ? currentFailure.message
                  : current
                    ? tr("workspace.find.resultCount", { count: rows.length })
                    : "";
            return (
              <>
                {/* The list is not announced row by row — fifty paths read aloud is
                    noise. This says how many matched, which is the one thing a reader
                    needs before deciding to arrow into the list. */}
                <p className="sr-only" role="status">
                  {statusText}
                </p>
                {stateMessage ? (
                  <div className="px-3 py-8 text-center">
                    <p className="text-strong leading-5 text-kin-muted">{stateMessage}</p>
                    {currentFailure && (
                      <Button
                        variant="secondary"
                        onClick={() => setRetry((n) => n + 1)}
                        className="mt-3 px-2.5 py-1 text-caption"
                      >
                        {tr("workspace.find.retry")}
                      </Button>
                    )}
                  </div>
                ) : (
                  // eslint-disable-next-line kin/no-raw-overlay-role -- the results list owns its option navigation and active-descendant wiring
                  <div role="listbox" id={LIST_ID} aria-label={tr("workspace.find.title")}>
                    {rows.map((row, index) => (
                      <div
                        key={row.path}
                        role="option"
                        id={rowId(index)}
                        aria-selected={index === active}
                        data-row-index={index}
                        onMouseEnter={() => setActive(index)}
                        // Keep the caret in the input: the row is a target, not a stop.
                        onMouseDown={(event) => event.preventDefault()}
                        onClick={() => choose(row.path)}
                        className={[
                          "w-full flex items-baseline gap-2 px-2.5 py-1.5 max-md:py-3 rounded-lg text-left text-strong cursor-pointer",
                          index === active
                            ? "bg-kin-blue text-kin-on-brand"
                            : "text-kin-text hover:bg-[var(--kin-fill)]",
                        ].join(" ")}
                      >
                        <span className="min-w-0 truncate">{row.name}</span>
                        {row.dir && (
                          <span
                            className={[
                              "min-w-0 truncate text-caption",
                              index === active ? "text-kin-on-brand opacity-70" : "text-kin-muted",
                            ].join(" ")}
                          >
                            {row.dir}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </>
            );
          })()}

          {current?.truncated && (
            <p className="px-3 pt-1 pb-2 text-caption text-kin-muted">
              {tr("workspace.find.truncated")}
            </p>
          )}
        </div>

        <div className="flex items-center gap-3 px-4 py-2 border-t border-[var(--kin-hairline)] text-caption text-kin-muted">
          <span className="inline-flex items-center gap-1">
            <kbd className="border border-[var(--kin-hairline-strong)] rounded px-1">↑</kbd>
            <kbd className="border border-[var(--kin-hairline-strong)] rounded px-1">↓</kbd>
            {tr("workspace.find.navigate")}
          </span>
          <span className="inline-flex items-center gap-1">
            <kbd className="border border-[var(--kin-hairline-strong)] rounded px-1">↵</kbd>
            {tr("workspace.find.open")}
          </span>
        </div>
      </div>
    </div>
  );
}
