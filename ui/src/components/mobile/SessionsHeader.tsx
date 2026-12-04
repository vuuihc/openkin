import { useEffect, useId, useRef, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useT } from "../../i18n/react";
import { DRAFT_PATH } from "../../lib/draftChat";
import { draftEntryState, listUrlFor, phonePush } from "../../lib/phoneNavigation";
import { rememberPlaceReturn } from "../../lib/placeReturn";
import { IconPlus, IconSearch } from "../icons";
import Button from "../ui/Button";
import SessionsSearch from "./SessionsSearch";

export default function SessionsHeader() {
  const tr = useT();
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const query = params.get("search") ?? "";
  const [open, setOpen] = useState(query !== "");
  const [focusOnOpen, setFocusOnOpen] = useState(false);
  const magnifier = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (query) setOpen(true);
  }, [query]);

  function dismissSearch() {
    setOpen(false);
    setFocusOnOpen(false);
    magnifier.current?.focus();
  }

  return (
    <header className="md:hidden flex-none kin-glass relative z-30 pt-safe kin-zen-hide border-b border-[var(--kin-hairline)]">
      <div className="flex items-center justify-between gap-3 px-4 pb-1 pt-3">
        <h1 className="min-w-0 truncate text-title font-semibold tracking-tight text-kin-text">
          {tr("nav.sessions")}
        </h1>
        <div className="flex flex-none items-center gap-1">
          <Button
            variant="secondary"
            data-phone-return="new"
            aria-label={tr("nav.newChat")}
            onClick={() => {
              rememberPlaceReturn("new");
              phonePush(navigate, location, DRAFT_PATH, {
                state: draftEntryState(listUrlFor(location.search)),
              });
            }}
            className="flex-none"
          >
            {/* One nowrap row: Astryx wraps several children inside its own flex
                container, which a narrow header would otherwise stack. */}
            <span className="inline-flex items-center gap-2 whitespace-nowrap">
              <IconPlus size={16} strokeWidth={2} />
              <span>{tr("nav.newChat")}</span>
            </span>
          </Button>
          <Button
            ref={magnifier}
            variant="quiet"
            aria-label={tr("sessions.searchPlaceholder")}
            aria-expanded={open}
            aria-controls={panelId}
            onClick={() => {
              if (!open) {
                setFocusOnOpen(true);
                setOpen(true);
                return;
              }
              if (!query) dismissSearch();
            }}
            className={[
              "h-11 w-11 flex-none items-center justify-center rounded-full p-0 text-kin-muted!",
              open ? "bg-[var(--kin-fill)]!" : "",
            ].join(" ")}
          >
            <IconSearch size={18} strokeWidth={2} />
          </Button>
        </div>
      </div>
      {open ? (
        <div id={panelId} className="px-4 pb-2">
          <SessionsSearch autoFocus={focusOnOpen} onDismiss={dismissSearch} />
        </div>
      ) : null}
    </header>
  );
}
