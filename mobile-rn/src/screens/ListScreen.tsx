import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import type { Machine } from "../../../ui/src/lib/devices";
import { readStoredSession, type Session } from "../auth/tokenStore";
import { t } from "../i18n";
import { createResumeController, type AppStateLike, type ResumeController, type ResumeStatus } from "../lifecycle/resume";
import {
  createListController,
  filterGroups,
  LIST_TIMEOUT_MS,
  sharedListMemory,
  type DeviceGroup,
  type FoldStore,
  type ListController,
  type ListMemory,
  type ListSearchView,
  type ListViewState,
} from "../list/listModel";
import { readMachines } from "../start/machines";
import { buildStartDevices, rememberStartHandoff } from "../start/startModel";
import ConversationList from "./ConversationList";

export const SEARCH_DEBOUNCE_MS = 200;

function withKeptMatches(view: ListSearchView, kept: readonly DeviceGroup[]): ListSearchView {
  if (view.status === "ready" || view.status === "idle" || view.groups.length > 0 || kept.length === 0) return view;
  return { ...view, groups: [...kept] };
}

export type ListScreenProps = {
  onOpen: (taskId: string) => void;
  onStart?: (deviceId?: string) => void;
  onNeedsPairing: () => void;
  readSessionImpl?: () => Promise<Session | null>;
  fetchImpl?: typeof fetch;
  selfDeviceId?: string;
  machines?: readonly Machine[];
  formatTime?: (at: number) => string;
  store?: FoldStore;
  memory?: ListMemory;
  appState?: AppStateLike;
  now?: () => number;
  focusEpoch?: number;
  returnFocusEpoch?: number;
};

export default function ListScreen({
  onOpen,
  onStart,
  onNeedsPairing,
  readSessionImpl,
  fetchImpl,
  selfDeviceId = "",
  machines,
  formatTime,
  store,
  memory = sharedListMemory,
  appState = AppState,
  now,
  focusEpoch = 0,
  returnFocusEpoch = 0,
}: ListScreenProps) {
  const [state, setState] = useState<ListViewState | null>(null);
  const [query, setQuery] = useState(() => memory.read().query);
  const [search, setSearch] = useState<ListSearchView | null>(null);
  const searchRef = useRef<ListSearchView | null>(null);
  const lastSearchGroups = useRef<DeviceGroup[]>([]);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const queryRef = useRef(query);
  queryRef.current = query;
  const stateRef = useRef(state);
  stateRef.current = state;
  const [initialOffset, setInitialOffset] = useState(0);
  const [initialFocusId] = useState(() => memory.read().focusedRowId);
  const [band, setBand] = useState<"resuming" | "offline" | null>(null);
  const [insecure, setInsecure] = useState(false);
  const controllerRef = useRef<ListController | null>(null);
  const resumeRef = useRef<ResumeController | null>(null);
  const sessionRef = useRef<Session | null>(null);
  const claimRef = useRef(0);
  const memoryRef = useRef(memory);
  memoryRef.current = memory;
  const callbacks = useRef({ onOpen, onStart, onNeedsPairing });
  callbacks.current = { onOpen, onStart, onNeedsPairing };
  const options = useRef({ selfDeviceId, machines, formatTime, store });
  options.current = { selfDeviceId, machines, formatTime, store };
  const machinesRef = useRef<readonly Machine[]>(machines ?? []);
  const refreshRef = useRef<() => void>(() => {});

  const syncHandoff = useCallback((view: ListViewState | null) => {
    rememberStartHandoff(
      buildStartDevices(view?.groups ?? [], view?.tasks ?? [], machinesRef.current),
      view?.status ?? "loading",
      refreshRef.current,
    );
  }, []);

  const publish = useCallback(
    (next: ListViewState) => {
      const origin = sessionRef.current?.origin;
      if (
        (next.status === "ready" || next.status === "empty") &&
        origin !== undefined &&
        next.loadingOlder !== true &&
        memoryRef.current.isCurrent(claimRef.current)
      ) {
        memoryRef.current.writeSnapshot(origin, next);
      }
      setState(next);
      syncHandoff(next);
    },
    [syncHandoff],
  );

  const stopSearchTimer = useCallback(() => {
    if (searchTimer.current !== null) {
      clearTimeout(searchTimer.current);
      searchTimer.current = null;
    }
  }, []);

  const setSearchView = (view: ListSearchView | null) => {
    searchRef.current = view;
    setSearch(view);
  };

  const paintSearch = useCallback((controller: ListController, view: ListSearchView) => {
    if (controllerRef.current !== controller) return;
    if (queryRef.current.trim() === "") {
      lastSearchGroups.current = [];
      setSearchView(null);
      return;
    }
    if (queryRef.current.trim() !== view.query) return;
    if (view.status === "ready" || view.status === "idle") lastSearchGroups.current = view.groups;
    setSearchView(withKeptMatches(view, lastSearchGroups.current));
  }, []);

  const askSearch = useCallback(
    (term: string) => {
      const controller = controllerRef.current;
      const trimmed = term.trim();
      if (!controller || trimmed === "") return;
      void controller.search(trimmed).then((view) => paintSearch(controller, view));
      if (queryRef.current.trim() === trimmed) {
        setSearchView(withKeptMatches(controller.searchState(), lastSearchGroups.current));
      }
    },
    [paintSearch],
  );

  const scheduleProvisionalSearch = useCallback(
    (term: string, groups: DeviceGroup[]) => {
      setSearchView({ query: term, status: "idle", groups, error: null });
      searchTimer.current = setTimeout(() => {
        searchTimer.current = null;
        askSearch(term);
      }, SEARCH_DEBOUNCE_MS);
    },
    [askSearch],
  );

  const clearSearch = useCallback(() => {
    stopSearchTimer();
    lastSearchGroups.current = [];
    setSearchView(null);
    void controllerRef.current?.search("");
  }, [stopSearchTimer]);

  useEffect(() => {
    let live = true;
    let resume: ResumeController | null = null;
    setBand(null);
    setSearchView(null);
    lastSearchGroups.current = [];
    stopSearchTimer();
    const mine = memory.claim();
    claimRef.current = mine;

    void (readSessionImpl ?? readStoredSession)()
      .then(async (session) => {
        if (!live) return;
        if (session === null) {
          callbacks.current.onNeedsPairing();
          return;
        }
        sessionRef.current = session;
        setInsecure(session.kind === "hub" && session.insecure === true);
        const { selfDeviceId: declaredSelf, machines: injectedMachines, formatTime: clock, store: folds } = options.current;
        const machinesAnswer =
          injectedMachines === undefined
            ? await readMachines(session.origin, { session, fetchImpl, timeoutMs: LIST_TIMEOUT_MS })
            : null;
        const devices = injectedMachines ?? machinesAnswer?.machines ?? [];
        const self = declaredSelf !== "" ? declaredSelf : (machinesAnswer?.selfId ?? "");
        machinesRef.current = devices;
        const cached = memory.readSnapshot(session.origin);
        const restored = cached !== null && (cached.status === "ready" || cached.status === "empty");
        const list = createListController({
          origin: session.origin,
          session,
          selfDeviceId: self,
          machines: devices,
          t,
          formatTime: clock,
          store: folds,
          fetchImpl,
          initialState: restored ? cached : undefined,
        });
        controllerRef.current = list;
        if (restored) {
          setState(cached);
          setInitialOffset(memory.read().offset);
        } else {
          setState(list.state());
        }

        const remembered = queryRef.current.trim();
        if (remembered !== "") {
          scheduleProvisionalSearch(remembered, filterGroups(restored && cached !== null ? cached.groups : [], remembered));
        }

        resume = createResumeController({
          appState,
          refreshList: async () => {
            const next = await list.load();
            if (live && controllerRef.current === list) publish(next);
            return { ok: next.status !== "offline" && next.status !== "failed", reason: next.error ?? undefined };
          },
          getLastSeq: () => 0,
          onStatus: (status: ResumeStatus) => {
            if (!live) return;
            if (status === "expired") {
              setBand(null);
              callbacks.current.onNeedsPairing();
              return;
            }
            setBand(status === "resuming" || status === "offline" ? status : null);
          },
          now,
        });
        resumeRef.current = resume;
        if (restored) return;
        return list.load().then((next) => {
          if (live && memory.isCurrent(mine)) publish(next);
        });
      })
      .catch(() => {
        if (live) callbacks.current.onNeedsPairing();
      });

    return () => {
      live = false;
      controllerRef.current = null;
      resumeRef.current = null;
      stopSearchTimer();
      resume?.dispose();
    };
  }, [readSessionImpl, fetchImpl, appState, now, memory, publish, scheduleProvisionalSearch, stopSearchTimer]);

  const refresh = useCallback(() => {
    const controller = controllerRef.current;
    if (!controller) return;
    void controller.load().then((next) => {
      if (controllerRef.current !== controller) return;
      publish(next);
      if (next.status !== "offline" && next.status !== "failed") resumeRef.current?.invalidate();
    });
  }, [publish]);
  refreshRef.current = refresh;

  const loadOlder = useCallback(() => {
    const controller = controllerRef.current;
    if (!controller) return;
    const before = controller.state();
    const pending = controller.loadOlder(query);
    const started = controller.state();
    if (started !== before) publish(started);
    void pending.then((next) => {
      if (controllerRef.current === controller) publish(next);
    });
  }, [publish, query]);

  const toggleProject = useCallback(
    (deviceId: string, projectKey: string) => {
      const controller = controllerRef.current;
      if (controller) publish(controller.toggleProject(deviceId, projectKey));
    },
    [publish],
  );

  const changeQuery = useCallback(
    (next: string) => {
      queryRef.current = next;
      setQuery(next);
      memoryRef.current.write({ query: next });
      stopSearchTimer();
      const term = next.trim();
      if (term === "") {
        clearSearch();
        return;
      }
      const cur = searchRef.current;
      scheduleProvisionalSearch(
        term,
        cur !== null && cur.groups.length > 0 ? cur.groups : filterGroups(stateRef.current?.groups ?? [], term),
      );
    },
    [clearSearch, scheduleProvisionalSearch, stopSearchTimer],
  );

  const retrySearch = useCallback(() => {
    const term = queryRef.current.trim();
    if (term !== "") askSearch(term);
  }, [askSearch]);
  const rememberFocus = useCallback((rowId: string) => memoryRef.current.write({ focusedRowId: rowId }), []);
  const rememberOffset = useCallback((offset: number) => {
    if (offset >= 0) memoryRef.current.write({ offset });
  }, []);
  const open = useCallback((taskId: string) => callbacks.current.onOpen(taskId), []);
  const start = useCallback(
    (deviceId?: string) => {
      syncHandoff(stateRef.current);
      callbacks.current.onStart?.(deviceId);
    },
    [syncHandoff],
  );
  const retryResume = useCallback(() => resumeRef.current?.retry(), []);

  const seenFocus = useRef(focusEpoch);
  useEffect(() => {
    if (seenFocus.current === focusEpoch) return;
    seenFocus.current = focusEpoch;
    refresh();
  }, [focusEpoch, refresh]);

  const term = query.trim();
  const searchView: ListSearchView | undefined =
    term === "" ? undefined : (search ?? { query: term, status: "idle", groups: [], error: null });

  return (
    <ConversationList
      initialFocusId={initialFocusId}
      initialOffset={state === null ? 0 : initialOffset}
      insecure={insecure}
      onFocusChange={rememberFocus}
      onLoadOlder={state === null ? undefined : loadOlder}
      onOpen={open}
      onQueryChange={changeQuery}
      onRefresh={refresh}
      onScrollOffset={rememberOffset}
      onSearchRetry={retrySearch}
      onStart={start}
      onToggleProject={toggleProject}
      query={query}
      resume={band ? { status: band, onRetry: retryResume } : undefined}
      returnFocusEpoch={returnFocusEpoch}
      search={searchView}
      state={state ?? { status: "loading", groups: [], error: null }}
      t={t}
    />
  );
}
