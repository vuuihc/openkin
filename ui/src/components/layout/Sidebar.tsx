import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { type AgentInfo } from "../../api/client";
import { useCoarsePointer } from "../../hooks/useMediaQuery";
import { useT } from "../../i18n/react";
import { onGuardedLinkClick } from "../../lib/phoneNavigation";
import { IconArchive, IconDownload, IconInbox, IconPlus } from "../icons";
import SessionList from "../sessions/SessionList";

type Props = {
  selectedTaskId?: string | null;
  /** Highlight the draft / New chat entry. */
  draftActive?: boolean;
  pendingCount?: number;
  onNewChat: () => void;
  agentCatalog?: AgentInfo[];
  importingExternalSessions?: boolean;
  onImportExternalSessions?: (agents?: string[]) => void;
};

export default function Sidebar({
  selectedTaskId,
  draftActive,
  pendingCount = 0,
  onNewChat,
  agentCatalog = [],
  importingExternalSessions = false,
  onImportExternalSessions,
}: Props) {
  const tr = useT();
  const location = useLocation();
  const coarse = useCoarsePointer();
  const [importMenuOpen, setImportMenuOpen] = useState(false);
  const importMenuRef = useRef<HTMLDivElement>(null);
  const sessionProviders = agentCatalog.filter((agent) =>
    agent.capabilities?.includes("session_list"),
  );
  const archivedScope =
    location.pathname === "/sessions" &&
    new URLSearchParams(location.search).get("scope") === "archived";

  useEffect(() => {
    if (!importMenuOpen) return;
    const onDoc = (event: MouseEvent) => {
      if (!importMenuRef.current?.contains(event.target as Node)) setImportMenuOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setImportMenuOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [importMenuOpen]);

  const onImportMenuKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape") return;
    event.stopPropagation();
    setImportMenuOpen(false);
    importMenuRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
  };

  const importMenuItems = (
    <>
      <button
        type="button"
        disabled={importingExternalSessions}
        onClick={() => {
          setImportMenuOpen(false);
          onImportExternalSessions?.();
        }}
        className="w-full text-left px-3 py-2 text-body text-kin-text hover:bg-[var(--kin-fill-strong)] disabled:opacity-50"
      >
        {tr("nav.importAllAgents")}
      </button>
      <div className="my-1 border-t border-kin-hairline" />
      {sessionProviders.length > 0 ? (
        sessionProviders.map((provider) => (
          <button
            key={provider.id}
            type="button"
            disabled={importingExternalSessions}
            onClick={() => {
              setImportMenuOpen(false);
              onImportExternalSessions?.([provider.id]);
            }}
            className="w-full flex items-center gap-2 px-3 py-2 text-body text-kin-secondary hover:bg-[var(--kin-fill-strong)] hover:text-kin-text disabled:opacity-50"
          >
            <span className="w-1.5 h-1.5 rounded-full bg-kin-blue" />
            <span className="truncate">{provider.name || provider.id}</span>
            <span className="ml-auto text-micro text-kin-muted">{provider.id}</span>
          </button>
        ))
      ) : (
        <div className="px-3 py-2 text-caption text-kin-muted">{tr("nav.noSessionProviders")}</div>
      )}
    </>
  );

  const importLabel = importingExternalSessions
    ? tr("nav.importingAgentSessions")
    : tr("nav.importAgentSessions");

  const importIcon = onImportExternalSessions ? (
    <div className="relative" ref={importMenuRef}>
      <button
        type="button"
        disabled={importingExternalSessions}
        aria-expanded={importMenuOpen}
        aria-label={importLabel}
        title={importLabel}
        onClick={() => setImportMenuOpen((open) => !open)}
        className={sidebarFooterPillClass(
          importMenuOpen,
          coarse,
          `w-full ${importingExternalSessions ? "opacity-50" : ""}`,
        )}
      >
        <IconDownload size={14} className="flex-none" />
        <span className="truncate">{importLabel}</span>
      </button>
      {importMenuOpen && (
        <div
          role="group"
          aria-label={tr("nav.importAgentSessions")}
          onKeyDown={onImportMenuKeyDown}
          className="absolute bottom-full left-0 z-50 mb-1 w-60 rounded-lg bg-kin-elevated shadow-e3 py-1"
        >
          {importMenuItems}
        </div>
      )}
    </div>
  ) : null;

  const newChatBlock = (
    <div className="flex items-center gap-2 px-3 pb-2 pt-3">
      <h2 className="min-w-0 flex-1 truncate text-subtitle font-semibold text-kin-text">
        {tr("nav.sessions")}
      </h2>
      <button
        type="button"
        onClick={() => onNewChat()}
        className={[
          "flex flex-none items-center gap-1.5 rounded-lg border px-2.5 text-caption font-medium transition-colors",
          coarse ? "h-11 min-h-11" : "h-8",
          draftActive
            ? "border-kin-blue/40 bg-kin-blue/15 text-kin-text"
            : "border-[var(--kin-hairline-strong)] bg-kin-fill text-kin-text hover:bg-[var(--kin-fill-strong)]",
        ].join(" ")}
      >
        <IconPlus size={14} strokeWidth={1.9} className="flex-none" />
        {tr("nav.newChat")}
        <span className="text-micro font-medium text-kin-muted">⌘N</span>
      </button>
    </div>
  );

  const listFooter = (
    <div data-sidebar-footer className="border-t border-kin-hairline px-2 py-2">
      <div className="grid grid-cols-2 gap-1">
        <FooterIcon
          to="/inbox"
          label={tr("nav.inbox")}
          icon={<IconInbox size={15} />}
          active={location.pathname === "/inbox"}
          coarse={coarse}
          badge={pendingCount > 0 ? (pendingCount > 99 ? "99+" : String(pendingCount)) : undefined}
        />
        <FooterIcon
          to="/sessions?scope=archived"
          label={tr("nav.archivedProjects")}
          icon={<IconArchive size={15} />}
          active={archivedScope}
          coarse={coarse}
        />
      </div>
      {importIcon ? <div className="mt-1">{importIcon}</div> : null}
    </div>
  );

  return (
    <div data-kin-list-column className="hidden md:flex h-full shrink-0 kin-zen-hide">
      <aside className="w-list h-full flex flex-col bg-kin-sidebar shrink-0">
        {newChatBlock}
        <SessionList shell="sidebar" activeTaskId={selectedTaskId ?? null} />
        {listFooter}
      </aside>
    </div>
  );
}

function sidebarFooterPillClass(active: boolean, coarse: boolean, extra = ""): string {
  return [
    "flex items-center justify-center gap-1.5 rounded-lg px-2 text-caption font-medium transition-colors",
    coarse ? "h-11 min-h-11" : "h-8",
    active
      ? "bg-[var(--kin-fill-strong)] text-kin-text"
      : "text-kin-muted hover:bg-[var(--kin-fill)] hover:text-kin-text",
    extra,
  ]
    .filter(Boolean)
    .join(" ");
}

function FooterIcon({
  to,
  label,
  icon,
  badge,
  active = false,
  coarse = false,
}: {
  to: string;
  label: string;
  icon: ReactNode;
  badge?: string;
  active?: boolean;
  /** The pointer, resolved once by the column: a finger gets 44px links. */
  coarse?: boolean;
}) {
  const tr = useT();
  const navigate = useNavigate();
  const location = useLocation();
  return (
    <Link
      to={to}
      onClick={(event) => onGuardedLinkClick(event, navigate, location, to)}
      aria-label={badge ? tr("nav.withCount", { label, count: badge }) : label}
      aria-current={active ? "page" : undefined}
      title={label}
      className={sidebarFooterPillClass(active, coarse, "min-w-0")}
    >
      <span className="flex-none">{icon}</span>
      <span className="truncate">{label}</span>
      {badge ? (
        <span className="inline-flex h-[17px] min-w-[17px] flex-none items-center justify-center rounded-full bg-kin-orange px-1 text-micro font-bold tabular-nums text-kin-on-status">
          {badge}
        </span>
      ) : null}
    </Link>
  );
}
