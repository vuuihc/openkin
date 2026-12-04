import { useEffect, useRef } from "react";
import { useT } from "../../i18n/react";
import type { TabMark } from "../../lib/sessionSwitcher";
import { neighbourTab, tabStopId } from "../../lib/sessionTabs";
import { IconX } from "../icons";

export type SessionTab = {
  id: string;
  label: string;
  /** The state a dot carries, when there is one. The active tab has none. */
  mark?: TabMark | null;
};

/** The dot's colour and the words a screen reader hears, per state. */
const MARK_CLASS: Record<TabMark, string> = {
  waiting: "bg-kin-orange",
  failed: "bg-kin-red",
  unread: "bg-kin-green",
};
const MARK_KEY: Record<TabMark, string> = {
  waiting: "switcher.waiting",
  failed: "switcher.failed",
  unread: "switcher.unread",
};

type Props = {
  tabs: SessionTab[];
  activeId: string | null;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  onMove: (id: string, delta: number) => void;
};

export default function SessionTabs({ tabs, activeId, onSelect, onClose, onMove }: Props) {
  const tr = useT();
  const tabRefs = useRef(new Map<string, HTMLButtonElement>());
  const activeRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    activeRef.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [activeId, tabs.length]);

  // Only rendered with at least one tab, so there is always something to focus.
  if (tabs.length === 0) return null;

  const order = tabs.map((t) => t.id);
  const stopId = tabStopId(order, activeId);

  const handleKeyDown = (e: React.KeyboardEvent, tabId: string) => {
    const index = tabs.findIndex((t) => t.id === tabId);
    if (index === -1) return;
    const step = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
    if (step === 0) {
      if (e.key === "Delete" || e.key === "Backspace") {
        const heir = neighbourTab(order, tabId);
        onClose(tabId);
        if (heir) requestAnimationFrame(() => tabRefs.current.get(heir)?.focus());
        e.preventDefault();
      }
      return;
    }
    if (e.altKey) {
      onMove(tabId, step);
      requestAnimationFrame(() => tabRefs.current.get(tabId)?.focus());
    } else {
      const next = tabs[(index + step + tabs.length) % tabs.length];
      if (next) {
        onSelect(next.id);
        requestAnimationFrame(() => tabRefs.current.get(next.id)?.focus());
      }
    }
    e.preventDefault();
  };

  return (
    <div
      className="hidden md:flex flex-none items-stretch overflow-x-auto border-b border-[var(--kin-hairline)] bg-[var(--kin-page)] kin-scroll kin-zen-hide"
      role="tablist"
      aria-label={tr("tabs.label")}
    >
      {tabs.map((tab) => {
        const isActive = tab.id === activeId;
        return (
          <div
            key={tab.id}
            className={`relative flex max-w-[220px] items-center border-r border-[var(--kin-hairline)] ${
              isActive ? "bg-[var(--kin-fill)]" : "hover:bg-[var(--kin-fill)]"
            }`}
          >
            {isActive && (
              <span className="absolute inset-x-0 top-0 h-[2px] bg-kin-blue" aria-hidden />
            )}
            <button
              type="button"
              ref={(element) => {
                if (element) tabRefs.current.set(tab.id, element);
                else tabRefs.current.delete(tab.id);
                if (isActive) activeRef.current = element;
              }}
              className={`flex min-w-0 items-center px-3 py-1.5 text-left text-strong ${
                isActive ? "text-kin-text" : "text-kin-secondary"
              }`}
              // eslint-disable-next-line kin/no-raw-overlay-role -- the session tab strip owns its own roving focus and keyboard handling
              role="tab"
              aria-selected={isActive}
              aria-label={
                tab.mark
                  ? tr("tabs.withState", { name: tab.label, state: tr(MARK_KEY[tab.mark]) })
                  : undefined
              }
              tabIndex={tab.id === stopId ? 0 : -1}
              title={tr("tabs.reorderHint")}
              onKeyDown={(event) => handleKeyDown(event, tab.id)}
              onClick={() => onSelect(tab.id)}
            >
              {/*
                The dot is decoration; the state is in the tab's accessible name
                above. A screen reader that cannot see a 6px circle still has to
                learn that this session is the one waiting.
              */}
              {tab.mark && (
                <span
                  aria-hidden
                  className={`mr-1.5 h-1.5 w-1.5 flex-none rounded-full ${MARK_CLASS[tab.mark]}`}
                />
              )}
              <span className="truncate">{tab.label}</span>
            </button>
            <button
              type="button"
              className="mr-1 flex-shrink-0 rounded p-0.5 text-kin-muted transition-colors hover:bg-[var(--kin-fill-strong)] hover:text-kin-text"
              aria-label={tr("tabs.close", { name: tab.label })}
              onClick={(e) => {
                e.stopPropagation();
                onClose(tab.id);
              }}
            >
              <IconX size={12} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
