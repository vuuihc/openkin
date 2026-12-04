import { useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useSearchParams } from "react-router-dom";
import { useT } from "../../i18n/react";
import { isImeKeyEvent } from "../../lib/ime";
import { IconSearch, IconX } from "../icons";
import Button from "../ui/Button";

export default function SessionsSearch({
  className = "",
  id,
  autoFocus = false,
  onDismiss,
}: {
  className?: string;
  /** The element an opener's `aria-controls` names. */
  id?: string;
  autoFocus?: boolean;
  /** Escape with an empty field: the surface that disclosed it may close it. */
  onDismiss?: () => void;
}) {
  const tr = useT();
  const [params, setParams] = useSearchParams();
  const inputRef = useRef<HTMLInputElement>(null);
  const query = params.get("search") ?? "";

  useEffect(() => {
    if (autoFocus) inputRef.current?.focus();
  }, [autoFocus]);

  function setQuery(next: string) {
    const following = new URLSearchParams(params);
    if (next) following.set("search", next);
    else following.delete("search");
    setParams(following, { replace: true });
  }

  function clear() {
    setQuery("");
    inputRef.current?.focus();
  }

  function onKeyDown(event: ReactKeyboardEvent<HTMLInputElement>) {
    if (event.key !== "Escape" || isImeKeyEvent(event.nativeEvent)) return;
    if (query) {
      event.preventDefault();
      setQuery("");
      return;
    }
    if (!onDismiss) return;
    event.preventDefault();
    onDismiss();
  }

  return (
    <div
      id={id}
      className={[
        "flex min-h-9 items-center gap-1.5 rounded-full bg-[var(--kin-fill)] pl-2.5 pr-1 text-left focus-within:ring-2 focus-within:ring-kin-focus-ring",
        className,
      ].join(" ")}
    >
      <IconSearch size={14} className="flex-none text-kin-muted" />
      <input
        ref={inputRef}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={onKeyDown}
        placeholder={tr("sessions.searchPlaceholder")}
        aria-label={tr("sessions.searchPlaceholder")}
        type="search"
        enterKeyHint="search"
        className="min-h-9 min-w-0 flex-1 appearance-none bg-transparent text-body text-kin-text outline-none placeholder:text-kin-muted [&::-webkit-search-cancel-button]:hidden"
      />
      {query ? (
        <Button
          variant="quiet"
          onClick={clear}
          aria-label={tr("common.clear")}
          title={tr("common.clear")}
          className="-my-1 -mr-1 h-11 w-11 flex-none items-center justify-center rounded-full p-0 text-kin-muted! md:my-0 md:mr-0 md:h-7 md:w-7"
        >
          <IconX size={13} />
        </Button>
      ) : null}
    </div>
  );
}
