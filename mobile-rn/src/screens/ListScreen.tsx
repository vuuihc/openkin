
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import type { Machine } from "../../../ui/src/lib/devices";
import { readSession, secureStoreBackend, type Session } from "../auth/tokenStore";
import { t } from "../i18n";
import {
  createResumeController,
  type AppStateLike,
  type ResumeController,
  type ResumeStatus,
} from "../lifecycle/resume";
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
import {
  buildStartDevices,
  rememberStartHandoff,
} from "../start/startModel";
import ConversationList from "./ConversationList";

export const SEARCH_DEBOUNCE_MS = 200;

function withKeptMatches(
  view: ListSearchView,
  kept: readonly DeviceGroup[],
): ListSearchView {
  if (view.status === "ready" || view.status === "idle") return view;
  if (view.groups.length > 0 || kept.length === 0) return view;
  return { ...view, groups: [...kept] };
}

/** Read the paired node from the platform Keychain. */
async function readStoredSession(): Promise<Session | null> {
  return readSession(await secureStoreBackend());
}

export type ListScreenProps = {
  onOpen: (taskId: string) => void;
  /** Open the new-conversation draft; a device id preselects it. */
  onStart?: (deviceId?: string) => void;
  onNeedsPairing: () => void;
  /** Tests inject the Keychain read; production reads the paired session. */
  readSessionImpl?: () => Promise<Session | null>;
  /** Tests inject a recording fetch. */
  fetchImpl?: typeof fetch;
  selfDeviceId?: string;
  /** The device list, when the caller has one; headings fall back to the id. */
  machines?: readonly Machine[];
  /** The shared relative-time formatter, injected like the web list's. */
  formatTime?: (at: number) => string;
  /** The fold store; production keeps the reader's folds in memory for now. */
  store?: FoldStore;
  memory?: ListMemory;
  /** The AppState emitter; production uses react-native's. Tests inject one. */
  appState?: AppStateLike;
  /** Test seam; production uses the platform clock. */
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
  // The machines the draft hands to its route, kept beside the controller.
  const machinesRef = useRef<readonly Machine[]>(machines ?? []);

  const publish = useCallback((next: ListViewState) => {
    const origin = sessionRef.current?.origin;
    const page = next.status === "ready" || next.status === "empty";
    if (
      page &&
      origin !== undefined &&
      next.loadingOlder !== true &&
      memoryRef.current.isCurrent(claimRef.current)
    ) {
      memoryRef.current.writeSnapshot(origin, next);
    }
    setState(next);
    rememberStartHandoff(
      buildStartDevices(next.groups, next.tasks ?? [], machinesRef.current),
      next.status, refreshRef.current,
    );
  }, []);

  const stopSearchTimer = useCallback(() => {
    if (searchTimer.current === null) return;
    clearTimeout(searchTimer.current);
    searchTimer.current = null;
  }, []);

  const paintSearch = useCallback(
    (controller: ListController, view: ListSearchView) => {
      if (controllerRef.current !== controller) return;
      if (queryRef.current.trim() === "") {
        lastSearchGroups.current = [];
        searchRef.current = null;
        setSearch(null);
        return;
      }
      if (queryRef.current.trim() !== view.query) return;
      if (view.status === "ready" || view.status === "idle") {
        lastSearchGroups.current = view.groups;
      }
      const painted = withKeptMatches(view, lastSearchGroups.current);
      searchRef.current = painted;
      setSearch(painted);
    },
    [],
  );

  const askSearch = useCallback(
    (term: string) => {
      const controller = controllerRef.current;
      if (!controller) return;
      const trimmed = term.trim();
      if (trimmed === "") return;
      void controller
        .search(trimmed)
        .then((view) => paintSearch(controller, view));
      if (queryRef.current.trim() !== trimmed) return;
      const moment = withKeptMatches(
        controller.searchState(),
        lastSearchGroups.current,
      );
      searchRef.current = moment;
      setSearch(moment);
    },
    [paintSearch],
  );

  /** Clearing is not a search: no request, the page's rows and footer return. */
  const clearSearch = useCallback(() => {
    stopSearchTimer();
    lastSearchGroups.current = [];
    searchRef.current = null;
    setSearch(null);
    // The model drops any answer still on its way; nothing is sent for "".
    void controllerRef.current?.search("");
  }, [stopSearchTimer]);

  useEffect(() => {
    let live = true;
    let list: ListController | null = null;
    let resume: ResumeController | null = null;
    setBand(null);
    setSearch(null);
    searchRef.current = null;
    lastSearchGroups.current = [];
    stopSearchTimer();
    const mine = memory.claim();
    claimRef.current = mine;
    const read = readSessionImpl ?? readStoredSession;
    void read()
      .then(async (session) => {
        if (!live) return;
        if (session === null) {
          callbacks.current.onNeedsPairing();
          return;
        }
        sessionRef.current = session;
        setInsecure(session.kind === "hub" && session.insecure === true);
        const {
          selfDeviceId: declaredSelf,
          machines: injectedMachines,
          formatTime: clock,
          store: folds,
        } = options.current;
        const machinesAnswer =
          injectedMachines === undefined
            ? await readMachines(session.origin, {
                session,
                fetchImpl,
                timeoutMs: LIST_TIMEOUT_MS,
              })
            : null;
        const devices = injectedMachines ?? machinesAnswer?.machines ?? [];
        // The daemon names itself in /api/version; without it, the declared id.
        const self =
          declaredSelf !== "" ? declaredSelf : (machinesAnswer?.selfId ?? "");
        machinesRef.current = devices;
        const cached = memory.readSnapshot(session.origin);
        const restored =
          cached !== null &&
          (cached.status === "ready" || cached.status === "empty");
        list = createListController({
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
          const provisional: ListSearchView = {
            query: remembered,
            status: "idle",
            groups: filterGroups(
              restored && cached !== null ? cached.groups : [],
              remembered,
            ),
            error: null,
          };
          searchRef.current = provisional;
          setSearch(provisional);
          searchTimer.current = setTimeout(() => {
            searchTimer.current = null;
            askSearch(remembered);
          }, SEARCH_DEBOUNCE_MS);
        }

        const mounted = list;
        resume = createResumeController({
          appState,
          refreshList: async () => {
            const next = await mounted.load();
            if (live && controllerRef.current === mounted) publish(next);
            return {
              ok: next.status !== "offline" && next.status !== "failed",
              reason: next.error ?? undefined,
            };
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
        return mounted.load().then((next) => {
          if (!live || !memory.isCurrent(mine)) return;
          publish(next);
        });
      })
      .catch(() => {
        if (live) callbacks.current.onNeedsPairing();
      });
    return () => {
      live = false;
      controllerRef.current = null;
      resumeRef.current = null;
      // A term scheduled by this mount must not reach a later one.
      stopSearchTimer();
      resume?.dispose();
      list = null;
    };
  }, [
    readSessionImpl,
    fetchImpl,
    appState,
    now,
    memory,
    publish,
    askSearch,
    stopSearchTimer,
  ]);

  const refresh = useCallback(() => {
    const controller = controllerRef.current;
    if (!controller) return;
    void controller.load().then((next) => {
      if (controllerRef.current !== controller) return;
      publish(next);
      if (next.status === "offline" || next.status === "failed") return;
      resumeRef.current?.invalidate();
    });
  }, [publish]);

  const loadOlder = useCallback(() => {
    const controller = controllerRef.current;
    if (!controller) return;
    const before = controller.state();
    const pending = controller.loadOlder(query);
    const started = controller.state();
    if (started !== before) publish(started);
    void pending.then((next) => {
      if (controllerRef.current !== controller) return;
      publish(next);
    });
  }, [publish, query]);

  const toggleProject = useCallback(
    (deviceId: string, projectKey: string) => {
      const controller = controllerRef.current;
      if (!controller) return;
      publish(controller.toggleProject(deviceId, projectKey));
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
      const current = searchRef.current;
      const groups =
        current !== null && current.groups.length > 0
          ? current.groups
          : filterGroups(stateRef.current?.groups ?? [], term);
      const provisional: ListSearchView = {
        query: term,
        status: "idle",
        groups,
        error: null,
      };
      searchRef.current = provisional;
      setSearch(provisional);
      searchTimer.current = setTimeout(() => {
        searchTimer.current = null;
        askSearch(term);
      }, SEARCH_DEBOUNCE_MS);
    },
    [askSearch, clearSearch, stopSearchTimer],
  );

  /** The failed search's one control: ask the same term again, now. */
  const retrySearch = useCallback(() => {
    const term = queryRef.current.trim();
    if (term === "") return;
    askSearch(term);
  }, [askSearch]);

  /** Every ring move updates the row Back will put the reader on. */
  const rememberFocus = useCallback((rowId: string) => {
    memoryRef.current.write({ focusedRowId: rowId });
  }, []);

  /** Every scroll updates the place Back will restore. */
  const rememberOffset = useCallback((offset: number) => {
    if (offset < 0) return;
    memoryRef.current.write({ offset });
  }, []);

  const open = useCallback((taskId: string) => {
    callbacks.current.onOpen(taskId);
  }, []);

  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;

  const start = useCallback((deviceId?: string) => {
    const current = stateRef.current;
    rememberStartHandoff(
      buildStartDevices(
        current?.groups ?? [],
        current?.tasks ?? [],
        machinesRef.current,
      ),
      current?.status ?? "loading",
      refreshRef.current,
    );
    callbacks.current.onStart?.(deviceId);
  }, []);

  const retryResume = useCallback(() => {
    resumeRef.current?.retry();
  }, []);

  const seenFocus = useRef(focusEpoch);
  useEffect(() => {
    if (seenFocus.current === focusEpoch) return;
    seenFocus.current = focusEpoch;
    refresh();
  }, [focusEpoch, refresh]);

  const term = query.trim();
  const searchView: ListSearchView | undefined =
    term === ""
      ? undefined
      : (search ?? { query: term, status: "idle", groups: [], error: null });

  if (state === null) {
    return (
      <ConversationList
        initialFocusId={initialFocusId}
        insecure={insecure}
        returnFocusEpoch={returnFocusEpoch}
        onFocusChange={rememberFocus}
        onOpen={open}
        onQueryChange={changeQuery}
        onStart={start}
        onRefresh={refresh}
        onScrollOffset={rememberOffset}
        onSearchRetry={retrySearch}
        onToggleProject={toggleProject}
        query={query}
        resume={band ? { status: band, onRetry: retryResume } : undefined}
        search={searchView}
        state={{ status: "loading", groups: [], error: null }}
        t={t}
      />
    );
  }

  return (
    <ConversationList
      initialFocusId={initialFocusId}
      initialOffset={initialOffset}
      insecure={insecure}
      returnFocusEpoch={returnFocusEpoch}
      onFocusChange={rememberFocus}
      onLoadOlder={loadOlder}
      onOpen={open}
      onQueryChange={changeQuery}
      onStart={start}
      onRefresh={refresh}
      onScrollOffset={rememberOffset}
      onSearchRetry={retrySearch}
      onToggleProject={toggleProject}
      query={query}
      resume={band ? { status: band, onRetry: retryResume } : undefined}
      search={searchView}
      state={state}
      t={t}
    />
  );
}
