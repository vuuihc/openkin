import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { useLocation, useNavigate } from "react-router-dom";
import type { AgentSessionImportResult, Approval } from "../../api/client";
import { useTaskList, useTaskResource } from "../../api/useLiveResources";
import { isImeKeyEvent } from "../../lib/ime";
import { DRAFT_PATH, draftSurfaceActive, getDraftCwd, subscribeDraft } from "../../lib/draftChat";
import { useMinWidth } from "../../hooks/useMinWidth";
import { importToast } from "../../lib/agentSessionImport";
import { useAgentSessionImport } from "../../hooks/useAgentSessionImport";
import { useAgentCatalog } from "../../hooks/useAgentCatalog";
import { useT } from "../../i18n/react";
import { resolveArea } from "../../lib/areaNavigation";
import CommandPalette from "../CommandPalette";
import { useAppStore } from "../../store/appStore";
import Sidebar from "./Sidebar";
import AreaNav, { areaShortcutRoot, railCompact } from "./AreaNav";
import MobileHeader, { MobileHeaderButton } from "../mobile/MobileHeader";
import SessionsHeader from "../mobile/SessionsHeader";
import { IconBack, IconSearch, IconX } from "../icons";
import TerminalPanel from "../terminal/TerminalPanel";
import { isKinDesktop } from "../../lib/desktop";
import { overlayOwnsKeyboard } from "../../lib/overlayOwnsKeyboard";
import { writeStorage } from "../../lib/safeStorage";
import { focusInsideConversationPane, focusSessionSearch } from "../../lib/sessionSearch";
import { isTerminalToggle, localTerminalCwd } from "../../lib/terminal";
import {
  SHELL_VIEW,
  isPanelAvailable,
  panelForView,
  resolvePanel,
  type PanelContext,
  type PanelId,
} from "../../lib/panels";
import { useMachines } from "../../hooks/useMachines";
import { remoteMachine } from "../../lib/devices";
import { placeById } from "../../lib/places";
import { focusPlaceReturn, forgetDeviceNewReturn, takePlaceReturn } from "../../lib/placeReturn";
import { taskDisplayTitle } from "../../lib/taskTitle";
import { useLocalTaskTitles } from "../../lib/taskTitles";
import { floatingApprovals } from "../../lib/floatingApprovals";
import { useApprovalDecision } from "../../hooks/useApprovalDecision";
import { useEdgeSwipeBack } from "../../hooks/useEdgeSwipeBack";
import { runGuardedNavigation } from "../../lib/leaveGuard";
import { goBackToList } from "../../lib/phoneBack";
import {
  notePhoneLocation,
  PHONE_TAB_IDS,
  draftEntryState,
  draftReturnUrl,
  phonePush,
  returnListUrl,
  routerHasParent,
} from "../../lib/phoneNavigation";
import FloatingApproval from "../cards/FloatingApproval";
import PhoneFooter from "./PhoneFooter";
import ErrorBoundary from "../ErrorBoundary";

type Props = {
  children: ReactNode;
  /** The waiting approvals themselves, so one can be answered from any screen. */
  pendingApprovals: Approval[];
  routineUnreadCount?: number;
};

function publishAgentSessionSync(result: AgentSessionImportResult): void {
  const detail = {
    ...result,
    synced_at: Date.now(),
  } satisfies AgentSessionImportResult & { synced_at: number };
  writeStorage("local", "kin_agent_sessions_last_sync", JSON.stringify(detail));
  window.dispatchEvent(new CustomEvent("kin:agent-sessions-sync", { detail }));
}

const SHELL_TITLE_TASKS = { limit: 200 } as const;

export const LIST_COLUMN = 304;
export const PANEL_COLUMN = 380;
export const CONVERSATION_MIN = 420;

export function conversationWidth({
  window: windowWidth,
  rail,
  listShown,
  panel,
}: {
  window: number;
  rail: number;
  listShown: boolean;
  /** The panel's column width, or null while no panel is a column. */
  panel: number | null;
}): number {
  return windowWidth - rail - (listShown ? LIST_COLUMN : 0) - (panel ?? 0);
}

function taskIdFromPath(pathname: string): string | null {
  const m = pathname.match(/^\/tasks\/([^/]+)\/?$/);
  return m?.[1] ?? null;
}

const ROOT_TONE = {
  page: "bg-[var(--kin-page)]",
  bg: "bg-[var(--kin-bg)]",
  inspector: "bg-[var(--kin-inspector)]",
} as const;

type RootTone = keyof typeof ROOT_TONE;

export default function AppShell({ children, pendingApprovals, routineUnreadCount = 0 }: Props) {
  const location = useLocation();
  const navigate = useNavigate();
  const tr = useT();
  const selectedTaskId = taskIdFromPath(location.pathname);
  const wide = useMinWidth(768);
  const wide1280 = useMinWidth(1280);
  const draftActive = draftSurfaceActive(location.pathname, wide);
  const desktop = isKinDesktop();
  // On the phone there is no sidebar to say where you are, so the header has to.
  const pathname = location.pathname.replace(/\/+$/, "") || "/";
  const approvalDecision = useApprovalDecision();
  const floating = floatingApprovals(pendingApprovals, {
    visibleTaskId: selectedTaskId,
    onInbox: pathname === "/inbox",
  });
  const listTitle = desktop
    ? ""
    : tr(pathname === "/agents" ? "nav.agentOperations" : pathname === "/routines" ? "nav.routines" : "");
  const mobileTitle = draftActive
    ? tr("nav.newChat")
    : location.pathname.startsWith("/sessions")
      ? tr("nav.sessions")
      : location.pathname.startsWith("/settings")
        ? tr("nav.settings")
        : (pathname === "/agents" || pathname === "/routines" ? listTitle : "") || tr("app.name");
  const onSessionsTab = location.pathname === "/sessions";
  const onConversationsArea = resolveArea(location) === "conversations";
  const onPhoneTab = PHONE_TAB_IDS.some((id) => pathname === placeById(id).path);

  const barIsHeading = location.pathname.startsWith("/settings") || listTitle !== "";

  const detailRoute = selectedTaskId !== null || location.pathname.startsWith("/agent-sessions/");

  /** Detail routes whose page renders `MobileHeader` (and its own top inset). */
  const pageOwnsTopInset = selectedTaskId !== null;

  const measuredBottomBand = selectedTaskId !== null || draftActive;

  function closeDraft() {
    const target = draftReturnUrl(location.state);
    if (routerHasParent(location)) navigate(-1);
    else navigate(target, { replace: true });
  }

  const leaveScreen = () => {
    runGuardedNavigation(() => goBackToList(navigate));
  };
  const edgeBack = useEdgeSwipeBack(!wide && !onPhoneTab, () => {
    if (draftActive) closeDraft();
    else leaveScreen();
  });
  const { offset: edgeOffset, handlers: edgeHandlers } = edgeBack;

  const taskList = useTaskList(SHELL_TITLE_TASKS);
  const tasks = taskList.data;
  const [localTitles] = useLocalTaskTitles();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [zen, setZen] = useState(false);
  const { catalog: agentCatalog, refresh: refreshAgentCatalog } = useAgentCatalog();
  const [draftCwdLocal, setDraftCwdLocal] = useState<string>("");
  const pushToast = useAppStore((s) => s.pushToast);
  const wsStatus = useAppStore((s) => s.wsStatus);
  const { machines } = useMachines();
  const { importing: importingExternalSessions, importEveryMachine } = useAgentSessionImport();

  const importExternalSessions = useCallback(
    async (agents?: string[]) => {
      if (importingExternalSessions) return;
      try {
        const result = await importEveryMachine(agents);
        publishAgentSessionSync(result);
        await refreshAgentCatalog();
        const toast = importToast(result, tr);
        pushToast(toast.message, toast.kind);
      } catch (e) {
        pushToast(tr("settings.localAgents.importFailed"), "error");
      }
    },
    [importingExternalSessions, importEveryMachine, refreshAgentCatalog, pushToast, tr],
  );

  const openNewChat = useCallback(
    (approved = false) => {
      runGuardedNavigation(() => {
        const state = draftEntryState(returnListUrl(location));
        phonePush(navigate, location, DRAFT_PATH, { state });
      }, approved === true);
    },
    [location, navigate],
  );

  const returnedPlace = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (wide || pathname !== "/sessions") {
      returnedPlace.current = null;
      return;
    }
    if (returnedPlace.current) return;
    const id = takePlaceReturn();
    if (id) forgetDeviceNewReturn();
    if (id && focusPlaceReturn(id)) returnedPlace.current = id;
  }, [location, wide, pathname]);

  useEffect(() => {
    notePhoneLocation(location);
  }, [location, wide, pathname]);

  const shownPanel = useAppStore((s) => s.shownPanel);
  const togglePanel = useAppStore((s) => s.togglePanel);
  const shellCtx: PanelContext = useMemo(
    () => ({ taskId: null, remote: false, desktop }),
    [desktop],
  );
  const terminalAvailable = isPanelAvailable("terminal", shellCtx);
  const terminalPanel = resolvePanel(panelForView(shownPanel, SHELL_VIEW), shellCtx);
  const toggleShellPanel = useCallback(
    (id: PanelId) => {
      togglePanel(SHELL_VIEW, id);
    },
    [togglePanel],
  );
  const toggleTerminal = useCallback(() => {
    toggleShellPanel("terminal");
  }, [toggleShellPanel]);

  // Subscribe to draft cwd changes
  useEffect(() => {
    // Get initial cwd
    setDraftCwdLocal(getDraftCwd());
    // Subscribe to changes
    return subscribeDraft(() => {
      setDraftCwdLocal(getDraftCwd());
    });
  }, []);

  // ⌘N new chat · ⌘K command palette · Ctrl+Backquote toggle terminal · ⌘. zen
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.repeat) return;
      if (e.metaKey || e.ctrlKey) {
        const lower = e.key.toLowerCase();
        if (lower === "n") {
          e.preventDefault();
          openNewChat();
        } else if (lower === "k") {
          e.preventDefault();
          setPaletteOpen((v) => !v);
        } else if (e.key === "." && !paletteOpen) {
          e.preventDefault();
          setZen((v) => !v);
        }
      }
      if (terminalAvailable && isTerminalToggle(e)) {
        e.preventDefault();
        e.stopPropagation();
        toggleTerminal();
      }
      const root = areaShortcutRoot(e);
      if (
        root &&
        !paletteOpen &&
        !e.defaultPrevented &&
        !isImeKeyEvent(e) &&
        !overlayOwnsKeyboard()
      ) {
        e.preventDefault();
        runGuardedNavigation(() => navigate(root));
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [terminalAvailable, openNewChat, toggleTerminal, paletteOpen, navigate]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.repeat || isImeKeyEvent(e) || e.defaultPrevented) return;
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey) return;
      if (e.key.toLowerCase() !== "f") return;
      if (focusInsideConversationPane()) return;
      if (overlayOwnsKeyboard()) return;
      if (focusSessionSearch()) e.preventDefault();
    }
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const openTaskDetail = useTaskResource(selectedTaskId ?? "", Boolean(selectedTaskId));
  const openTask = selectedTaskId ? openTaskDetail.data.task : undefined;
  const remoteTask = remoteMachine(machines, openTask?.executing_device_id);
  const terminalCwd = localTerminalCwd(
    openTask,
    Boolean(remoteTask),
    draftActive ? draftCwdLocal : "",
  );
  const terminalNotice = remoteTask
    ? tr(remoteTask.known ? "terminal.runsOn" : "terminal.runsOnUnknown", {
        name: remoteTask.text,
      })
    : null;

  const openTaskPanel =
    selectedTaskId !== null
      ? resolvePanel(panelForView(shownPanel, selectedTaskId), {
          taskId: selectedTaskId,
          remote: remoteTask !== null,
          desktop,
        })
      : null;
  const panelOpen = terminalPanel !== null || openTaskPanel !== null;
  const rootTone: RootTone = panelOpen
    ? "inspector"
    : selectedTaskId !== null || draftActive
      ? "bg"
      : "page";
  const listYielded = openTaskPanel !== null;

  // Tray "New Chat" deep-link: /?new=1 or /new
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    if (params.get("new") === "1") {
      params.delete("new");
      const qs = params.toString();
      navigate({ pathname: DRAFT_PATH, search: qs ? `?${qs}` : "" }, { replace: true });
    }
  }, [location.pathname, location.search, navigate]);

  return (
    <div
      className={`touch-lg h-[100dvh] flex ${ROOT_TONE[rootTone]} text-kin-text overflow-hidden safe-pad md:pt-safe ${
        zen ? "kin-zen" : ""
      }`}
    >
      {wide && (
        <>
          <AreaNav
            compact={railCompact(panelOpen, wide1280)}
            pendingCount={pendingApprovals.length}
            routineUnreadCount={routineUnreadCount}
            onOpenPalette={() => setPaletteOpen(true)}
          />
          {onConversationsArea && !listYielded && (
            <Sidebar
              selectedTaskId={selectedTaskId}
              draftActive={draftActive}
              pendingCount={pendingApprovals.length}
              onNewChat={openNewChat}
              agentCatalog={agentCatalog}
              importingExternalSessions={importingExternalSessions}
              onImportExternalSessions={(agents) => void importExternalSessions(agents)}
            />
          )}
        </>
      )}

      {/*
        The phone's edge. It is a strip rather than a listener on the shell
        root because a horizontal drag needs `touch-action: pan-y` from the
        very first touch: touch-action is decided when the finger lands, so a
        root-level listener could not stop the browser from interpreting the
        pull as a pan. `pan-y` leaves vertical scrolling alone. It is absent on
        the list page, which is the root and has nowhere to go back to.
      */}
      {!wide && !onPhoneTab && (
        <div
          aria-hidden="true"
          data-kin-edge-back
          className="fixed inset-y-0 left-0 z-30 w-5 md:hidden"
          style={{ touchAction: "pan-y" }}
          {...edgeHandlers}
        />
      )}

      <div className="relative flex-1 flex flex-col min-w-0 min-h-0">
        {/*
          Height is a *minimum*, not a fixed `h-12`. With `h-12` the box is 48px
          tall including its padding, so on a notched iPhone — where the safe
          area alone is 59px — the content box collapsed to nothing and the
          title rendered half inside the sensor housing.
        */}
        {detailRoute && !pageOwnsTopInset ? (
          <div className="md:hidden flex-none pt-safe kin-zen-hide" />
        ) : detailRoute ? null : onSessionsTab ? (
          <SessionsHeader />
        ) : (
          <MobileHeader
            heading={barIsHeading}
            title={mobileTitle}
            leading={
              draftActive ? (
                <MobileHeaderButton label={tr("app.close")} onClick={closeDraft}>
                  <IconX size={20} strokeWidth={2.1} />
                </MobileHeaderButton>
              ) : !onPhoneTab ? (
                <MobileHeaderButton label={tr("app.back")} onClick={leaveScreen}>
                  <IconBack size={20} />
                </MobileHeaderButton>
              ) : null
            }
            trailing={
              <MobileHeaderButton
                label={tr("app.commandPalette")}
                onClick={() => setPaletteOpen(true)}
                tone="muted"
              >
                <IconSearch size={18} />
              </MobileHeaderButton>
            }
          />
        )}

        {/*
          Below the bar, not above it. As the topmost element this pushed the
          one bar that owns `pt-safe` down the screen, so the inset was spent on
          a gap under the banner instead of on the notch, and the bar itself
          still rendered under the sensor housing.
        */}
        {wsStatus === "disconnected" && (
          <div
            className={[
              "flex-none bg-kin-orange/10 border-b border-kin-orange/25 text-kin-orange-ink text-body text-center px-3 pb-1.5",
              pageOwnsTopInset ? "max-md:pt-safe" : "pt-1.5",
            ].join(" ")}
            role="status"
          >
            {tr("app.reconnecting")}
          </div>
        )}

        <main
          className="kin-main flex-1 min-h-0 overflow-hidden flex flex-col"
          data-phone-tab={onPhoneTab ? pathname : undefined}
          style={
            {
              ...(!wide && onPhoneTab ? { touchAction: "pan-y pinch-zoom" } : null),
              ...(edgeOffset > 0 ? { "--page-swipe-x": `${edgeOffset}px` } : null),
            } as CSSProperties
          }
          data-kin-swiping={edgeOffset > 0 ? "true" : undefined}
        >
          {children}
        </main>

        {!wide && onPhoneTab && <PhoneFooter />}

        {/* An approval blocks the agent that asked for it wherever the reader
            happens to be. On the list page the footer and its new-chat button
            decide the offset; a pushed conversation measures its composer
            instead. See `FloatingApproval` for which one it shows.

            Inside a boundary of its own: the card renders an agent-supplied
            payload, and a throw in it must cost one card rather than the
            shell around every screen. */}
        <ErrorBoundary fallback={null} resetKey={floating.map((approval) => approval.id).join(",")}>
          <FloatingApproval
            approvals={floating}
            titleFor={(taskId) =>
              taskDisplayTitle(
                tasks.find((task) => task.id === taskId),
                localTitles,
              )
            }
            busy={approvalDecision.busy}
            onDecide={(id, decision) => void approvalDecision.decide(id, decision)}
            onOpenTask={(taskId) =>
              runGuardedNavigation(() =>
                phonePush(navigate, location, `/tasks/${encodeURIComponent(taskId)}`),
              )
            }
            raised={!wide && onPhoneTab}
            screenKey={pathname}
            expectsBottomChrome={measuredBottomBand}
          />
        </ErrorBoundary>

        {/* Terminal panel — the shell's own panel, desktop only */}
        {terminalAvailable && (
          <TerminalPanel
            open={terminalPanel === "terminal"}
            cwd={terminalCwd}
            notice={terminalNotice}
            onClose={() => togglePanel(SHELL_VIEW, "terminal")}
          />
        )}
      </div>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        onNewChat={openNewChat}
        onTogglePanel={toggleShellPanel}
        panelCtx={shellCtx}
      />
    </div>
  );
}
