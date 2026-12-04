import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { usePendingResources, useTaskList, useTaskResource } from "../api/useLiveResources";
import { useAgentRoles } from "../hooks/useAgentRoles";
import { useMachines } from "../hooks/useMachines";
import { useT } from "../i18n/react";
import type { Machine } from "../lib/devices";
import { rememberLastConversation } from "../lib/lastConversation";
import { THIS_MACHINE } from "../lib/routineDevice";
import { dropSessionCache, taskIdFromPathname, touchSessionCache } from "../lib/sessionCache";
import { getViewedSessionIds, subscribeSessionViewed } from "../lib/sessionViewed";
import { peekPendingSend } from "../lib/pendingSend";
import { tabMark, waitingTaskIds } from "../lib/sessionSwitcher";
import {
  closeSessionTab,
  moveSessionTab,
  neighbourTab,
  openSessionTab,
  readSessionTabs,
  writeSessionTabs,
} from "../lib/sessionTabs";
import { taskDisplayTitle } from "../lib/taskTitle";
import { useLocalTaskTitles } from "../lib/taskTitles";
import { subscribeWS } from "../store/appStore";
import ErrorBoundary from "../components/ErrorBoundary";
import SessionTabs, { type SessionTab } from "../components/layout/SessionTabs";
import TaskDetailPage from "./TaskDetailPage";
import { RemoteTaskRunView } from "./MachineTaskPage";

function remoteDeviceId(machines: Machine[], raw: string | undefined): string {
  const id = (raw ?? "").trim();
  if (!id || id === THIS_MACHINE) return "";
  return machines.some((machine) => machine.isSelf && machine.id === id) ? "" : id;
}

export default function TaskSessionHost() {
  const tr = useT();
  const agentRoles = useAgentRoles();
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const activeId = taskIdFromPathname(pathname);
  const { machines } = useMachines();
  const queryDevice = useMemo(
    () => (new URLSearchParams(search.split("#", 1)[0]).get("device") ?? "").trim(),
    [search],
  );
  const [mountedIds, setMountedIds] = useState<string[]>([]);
  const [tabOrder, setTabOrder] = useState<string[]>(() => readSessionTabs());
  const taskList = useTaskList({ limit: 100 });
  const tasksById = useMemo(
    () => new Map(taskList.data.map((task) => [task.id, task])),
    [taskList.data],
  );
  const [localTitles] = useLocalTaskTitles();

  const pending = usePendingResources();
  const pendingIds = useMemo(
    () => waitingTaskIds(pending.data.approvals, pending.data.questions),
    [pending.data],
  );
  const viewedKey = useSyncExternalStore(
    subscribeSessionViewed,
    () => getViewedSessionIds().slice().sort().join(","),
    () => "",
  );
  const viewedIds = useMemo(() => new Set(viewedKey ? viewedKey.split(",") : []), [viewedKey]);

  const [shownId, setShownId] = useState<string | null>(null);
  const activeRow = activeId ? tasksById.get(activeId) : undefined;
  const remoteDevice = remoteDeviceId(machines, queryDevice || activeRow?.executing_device_id);
  const remoteRun = Boolean(activeId && remoteDevice);
  useEffect(() => {
    if (activeId && !remoteRun) rememberLastConversation(activeId);
  }, [activeId, remoteRun]);
  const activeDetail = useTaskResource(activeId ?? "", Boolean(activeId) && !remoteRun);
  const activeHandoff = activeId ? peekPendingSend(activeId) : null;
  const activeReady =
    Boolean(activeId) &&
    !remoteRun &&
    (activeDetail.loaded || Boolean(activeRow) || Boolean(activeHandoff));
  useEffect(() => {
    if (!activeId) {
      setShownId(null);
      return;
    }
    if (activeReady) setShownId(activeId);
  }, [activeId, activeReady]);
  const ids =
    remoteRun || !activeId || mountedIds.includes(activeId)
      ? mountedIds
      : touchSessionCache(mountedIds, activeId);
  const switching =
    !remoteRun && Boolean(activeId) && !activeReady && Boolean(shownId) && shownId !== activeId;
  const shownMounted = shownId !== null && ids.includes(shownId);
  const visibleId = switching && shownMounted ? shownId : activeId;

  const updateTabOrder = useCallback((transform: (prev: string[]) => string[]) => {
    setTabOrder((prev) => {
      const next = transform(prev);
      if (next !== prev) writeSessionTabs(next);
      return next;
    });
  }, []);

  useEffect(() => {
    if (!activeId || remoteRun) return;
    setMountedIds((prev) => touchSessionCache(prev, activeId));
    updateTabOrder((prev) => openSessionTab(prev, activeId));
  }, [activeId, remoteRun, updateTabOrder]);

  useEffect(() => {
    return subscribeWS((msg) => {
      if (msg.kind !== "task_deleted") return;
      setMountedIds((prev) => dropSessionCache(prev, msg.data.id));
      updateTabOrder((prev) => closeSessionTab(prev, msg.data.id));
    });
  }, [updateTabOrder]);

  const selectTab = useCallback(
    (id: string) => {
      if (id !== activeId) navigate(`/tasks/${encodeURIComponent(id)}`);
    },
    [activeId, navigate],
  );

  const closeTab = useCallback(
    (id: string) => {
      const next = neighbourTab(tabOrder, id);
      setMountedIds((prev) => dropSessionCache(prev, id));
      updateTabOrder((prev) => closeSessionTab(prev, id));
      if (id === activeId) navigate(next ? `/tasks/${encodeURIComponent(next)}` : "/sessions");
    },
    [activeId, navigate, tabOrder, updateTabOrder],
  );

  const moveTab = useCallback(
    (id: string, delta: number) => updateTabOrder((prev) => moveSessionTab(prev, id, delta)),
    [updateTabOrder],
  );

  const tabs: SessionTab[] = tabOrder.map((id) => ({
    id,
    label: taskDisplayTitle(tasksById.get(id), localTitles) || tr("tabs.untitled"),
    mark:
      id === activeId ? null : tabMark(tasksById.get(id), viewedIds.has(id), pendingIds.has(id)),
  }));

  const show = Boolean(activeId);

  return (
    <div
      className={
        show
          ? "relative flex flex-1 min-h-0 min-w-0 flex-col"
          : tabs.length
            ? "flex-none"
            : "hidden"
      }
    >
      {/* Session tabs are shell chrome, not reading chrome. Below 1600 the
          strip sat inside the transcript's measured top offset and the reading
          surface paid for it on every screen; the list column is visible at
          820/1100 (and the header keeps its show-list control), so switching
          stays one action away. The strip returns with the side rail. */}
      <div className="hidden min-[1600px]:block">
        <SessionTabs
          tabs={tabs}
          activeId={activeId}
          onSelect={selectTab}
          onClose={closeTab}
          onMove={moveTab}
        />
      </div>
      <div
        className={show ? "relative flex flex-1 min-h-0 min-w-0 flex-col" : "hidden"}
        aria-hidden={!show}
      >
        {switching ? (
          <div
            role="progressbar"
            aria-label={tr("common.loading")}
            className="pointer-events-none absolute inset-x-0 top-0 z-10 h-0.5 overflow-hidden bg-kin-blue/15"
          >
            <div className="h-full w-1/3 animate-pulse bg-kin-blue" />
          </div>
        ) : null}
        {/* The run on another machine is the same task detail: it keeps its own
            loading line (TASTE 15), so it is not wrapped in the switch bar. The
            key is the visit: a previous run's late answer must not paint here. */}
        {remoteRun && activeId ? (
          <RemoteTaskRunView
            key={`${remoteDevice}\u0000${activeId}`}
            device={remoteDevice}
            id={activeId}
          />
        ) : null}
        {/* Local panes stay mounted while a remote run is open — switching back
            keeps their scroll and expansion — but they are not drawn and not
            reachable by the keyboard. */}
        <div className={remoteRun ? "hidden" : "contents"} aria-hidden={remoteRun || undefined}>
          {ids.map((taskId) => {
            const visible = taskId === visibleId;
            return (
              <div
                key={taskId}
                className={visible ? "flex flex-1 min-h-0 min-w-0 flex-col" : "hidden"}
                aria-hidden={!visible}
              >
                <ErrorBoundary>
                  <TaskDetailPage
                    taskId={taskId}
                    active={visible && show}
                    fallbackTask={tasksById.get(taskId)}
                    agentRoles={agentRoles}
                  />
                </ErrorBoundary>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
