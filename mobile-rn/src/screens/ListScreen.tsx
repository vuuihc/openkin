/**
 * KIN-MOBILE-001 R3 — the conversation list, wired to the phone's session.
 *
 * The pure screen (`ConversationList`) owns presentation and the headless model
 * (`listModel`) owns grouping, folds, the request state and its generation
 * rule. This container is the only place that reads the stored session, builds
 * the controller, and mirrors the model's state into React. Every callback
 * leaves the model as the one writer: a refresh asks the controller, a fold is
 * the controller's own toggle, and neither derives list state here.
 *
 * KIN-MOBILE-001 R7 adds one more async owner: the resume controller
 * (`lifecycle/resume`) re-reads the list after a real absence and reports the
 * reconnect band's state. It is created with the list controller and disposed
 * with it, so no answer outlives the screen.
 */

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

/**
 * How long after the last keystroke the term is sent to the node
 * (KIN-MOBILE-001 §2 搜索). The web sibling's `SEARCH_DEBOUNCE_MS` is the same
 * 200 ms: three keystrokes inside the window are one read.
 */
export const SEARCH_DEBOUNCE_MS = 200;

/**
 * A loading, failed or offline view keeps the matches already painted, so a
 * retry or a newer term never blanks a screen the reader was reading
 * (TASTE 15). A `ready` answer is the node's whole answer, including "none".
 */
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
  /**
   * The device this phone is. Nothing in this slice confirms it (the session
   * holds only origin and token), so production leaves it empty and every task
   * keeps the device id it names.
   */
  selfDeviceId?: string;
  /** The device list, when the caller has one; headings fall back to the id. */
  machines?: readonly Machine[];
  /** The shared relative-time formatter, injected like the web list's. */
  formatTime?: (at: number) => string;
  /** The fold store; production keeps the reader's folds in memory for now. */
  store?: FoldStore;
  /**
   * What the route must not forget when it unmounts: the query, the scroll
   * offset and the last page. Production uses the app's one shared memory;
   * tests inject a fresh one per case.
   */
  memory?: ListMemory;
  /** The AppState emitter; production uses react-native's. Tests inject one. */
  appState?: AppStateLike;
  /** Test seam; production uses the platform clock. */
  now?: () => number;
  /**
   * Bumped by the route when the list is focused again (Back from a pushed
   * conversation). The screen owns no navigation knowledge: it only re-reads
   * when this value changes after the one it mounted with.
   */
  focusEpoch?: number;
  /**
   * Bumped by the route only on that same return, never on a split
   * open/switch/close (which bumps `focusEpoch` alone). The list moves reader
   * focus on this change; the data epoch must not move it.
   */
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
  // What the reader was looking for, and where they were. Both outlive the
  // list route because they live in `memory`, not in this component.
  const [query, setQuery] = useState(() => memory.read().query);
  // The node's search for the active term; null while no term is active. Kept
  // beside `state`, never inside it: the page and the search are two flows,
  // and a search never reaches the route's memory.
  const [search, setSearch] = useState<ListSearchView | null>(null);
  const searchRef = useRef<ListSearchView | null>(null);
  // The matches the last node answer painted, so a newer term's loading or a
  // failure reports beside them instead of blanking the screen (TASTE 15).
  const lastSearchGroups = useRef<DeviceGroup[]>([]);
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Synchronous mirrors: a debounce or a node answer can land between two
  // renders, and each must read the field and the page as they are now.
  const queryRef = useRef(query);
  queryRef.current = query;
  const stateRef = useRef(state);
  stateRef.current = state;
  const [initialOffset, setInitialOffset] = useState(0);
  // The row the keyboard ring was on when the route unmounted (KIN-MOBILE-001
  // §2 离开再回来). Read once with the query; every move writes it back.
  const [initialFocusId] = useState(() => memory.read().focusedRowId);
  // The reconnect band is a network state, not a steady one: null whenever the
  // list is current.
  const [band, setBand] = useState<"resuming" | "offline" | null>(null);
  // A confirmed plaintext Hub session keeps its 不安全 line in the list header
  // (ADR 0037 §4). It is read from the stored record, so it survives a launch
  // and disappears with sign-out; the first frame before the read has no line.
  const [insecure, setInsecure] = useState(false);
  const controllerRef = useRef<ListController | null>(null);
  const resumeRef = useRef<ResumeController | null>(null);
  // The mount that owns the memory right now, and the session its answers
  // belong to. A load from a replaced mount must not write either.
  const sessionRef = useRef<Session | null>(null);
  const claimRef = useRef(0);
  const memoryRef = useRef(memory);
  memoryRef.current = memory;
  // The route callbacks are fresh closures on most renders; a ref keeps the
  // mount effect from tearing the controller down just because the parent
  // repainted.
  const callbacks = useRef({ onOpen, onStart, onNeedsPairing });
  callbacks.current = { onOpen, onStart, onNeedsPairing };
  // Creation options are read once per mounted controller. A fold store is the
  // identity of the reader's folds, and swapping it mid-life would resurrect
  // folds the reader has already changed.
  const options = useRef({ selfDeviceId, machines, formatTime, store });
  options.current = { selfDeviceId, machines, formatTime, store };
  // The machines the draft hands to its route, kept beside the controller.
  const machinesRef = useRef<readonly Machine[]>(machines ?? []);

  /**
   * The one place a model state reaches React, the route's memory and the
   * draft's handoff. Only a page is worth remembering: a failure or an
   * offline state is a network fact about the moment, not rows. The page is
   * written only while this mount still owns the memory, so a late answer
   * from an older generation cannot become the page a later remount restores
   * (AGENTS.md rule 11). The handoff is written on every read, so a sheet
   * open over the list follows a retry instead of the state it mounted with.
   */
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
      next.status,
      refreshRef.current,
    );
  }, []);

  const stopSearchTimer = useCallback(() => {
    if (searchTimer.current === null) return;
    clearTimeout(searchTimer.current);
    searchTimer.current = null;
  }, []);

  /**
   * The one place a search answer reaches React (KIN-MOBILE-001 §2 搜索).
   *
   * An answer for a term the field no longer holds is dropped, and so is one
   * that lands after this screen's controller was replaced (AGENTS.md rule
   * 11). Only a `ready` answer replaces the kept matches; a loading, failed or
   * offline moment paints beside them.
   */
  const paintSearch = useCallback(
    (controller: ListController, view: ListSearchView) => {
      if (controllerRef.current !== controller) return;
      if (queryRef.current.trim() === "") {
        // The reader cleared the term while this answer was out: the field,
        // not the model, is the authority on what is being asked now.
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

  /**
   * Ask the node for one settled term. The row area moves to the one status
   * of this moment now (loading, or loading beside kept matches), so the
   * screen never shows the page filter as the answer.
   */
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
    // A rebuilt controller starts with no band and no search: the previous
    // one answered questions this effect is about to replace.
    setBand(null);
    setSearch(null);
    searchRef.current = null;
    lastSearchGroups.current = [];
    stopSearchTimer();
    // This mount owns the route's memory from here on. A load that lands for
    // an earlier mount may not write its page over this one (rule 11).
    const mine = memory.claim();
    claimRef.current = mine;
    const read = readSessionImpl ?? readStoredSession;
    void read()
      .then(async (session) => {
        // A screen that unmounted while the Keychain answered owns no
        // controller and must not navigate (AGENTS.md §11).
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
        // Production has no machine list yet: read the node's own answer so
        // the headings and the draft can name online state and agents. A
        // failed read is not a failed list (rule 13).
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
        // Back on a route that unmounted: the stored page answers the first
        // frame and the stored offset puts the reader back, so neither the
        // list nor the reader pays for the same read again. A stored failure
        // is not a page — restoring it would trap every remount on an error it
        // never retries.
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

        // A remembered term is asked once the controller exists
        // (KIN-MOBILE-001 §2 离开再回来): the field already holds it, and the
        // answer must come from the node — the restored page's own filter
        // reads a match outside that page as "nothing". The same 200 ms
        // window a typed term gets keeps the first frame from being replaced
        // mid-paint; the provisional rows are the restored page's matches,
        // and a page with none reads as loading, never as "no match".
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

        // One resume controller for the mounted screen. Its refresh is the
        // list's own load, so the rows the reader already has are never
        // cleared; the answer is mirrored only while this controller is the
        // one the screen shows.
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
          // The list route has no open conversation, so `resumeStream` stays
          // absent and a good refresh settles `online` on its own.
          getLastSeq: () => 0,
          onStatus: (status: ResumeStatus) => {
            if (!live) return;
            if (status === "expired") {
              // A dead token is a pairing trip, not a network blip: no band,
              // and no retry behind the reader's back.
              setBand(null);
              callbacks.current.onNeedsPairing();
              return;
            }
            setBand(status === "resuming" || status === "offline" ? status : null);
          },
          now,
        });
        resumeRef.current = resume;

        // A restored page is the read for this mount; anything else starts
        // with one.
        if (restored) return;
        return mounted.load().then((next) => {
          // The controller drops an answer from an older generation; this guard
          // drops the one that lands after the screen is gone, and the memory
          // claim drops the one that belongs to a replaced mount.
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
      // Final: removes the AppState listener, clears a pending retry, and
      // drops every answer that lands after the screen is gone.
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
      // A manual read that worked makes the band's claim false; drop the
      // series that produced it so its retry cannot start a stale one.
      resumeRef.current?.invalidate();
    });
  }, [publish]);

  /**
   * The footer's one action: ask the controller for the page before the
   * oldest loaded row. The query rides along because a narrowing search must
   * not page (server-side search is its own story). The answer is mirrored
   * only while this controller is the one the screen shows, exactly as a
   * refresh is (rule 11).
   */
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

  /**
   * The query is route state, not component state: it must outlive unmount.
   *
   * A term is sent to the node 200 ms after the reader stops typing
   * (KIN-MOBILE-001 §2 搜索): every keystroke restarts the window, so three
   * characters inside it are one read. Until the answer lands the row area
   * shows the page's own matches when it has them — the reader's instant
   * narrowing — and the loading shape when it does not, never a "no match"
   * the node has not answered yet.
   */
  const changeQuery = useCallback(
    (next: string) => {
      // Set before the state update renders: an answer or the debounce can
      // read the field in between.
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
    // A negative offset is never a resting place: iOS's refresh control
    // reports one at mount (`RCTPullToRefreshViewComponentView`), and a
    // rubber-band bounce reports the same. The pre-session frame mounts a
    // refreshing list, so writing it here would erase the offset a remount
    // was about to restore (KIN-MOBILE-001 §2 离开再回来).
    if (offset < 0) return;
    memoryRef.current.write({ offset });
  }, []);

  const open = useCallback((taskId: string) => {
    callbacks.current.onOpen(taskId);
  }, []);

  /**
   * The draft's 重试 controls call the list's own reload. `start` keeps empty
   * deps and reads refs, so the latest refresh rides in a ref too.
   */
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;

  /**
   * Open the draft with the devices the list already knows, so the two
   * surfaces cannot disagree and the read is not repeated.
   */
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

  // The band's one control. The controller ignores a retry it cannot honour,
  // so the screen does not have to second-guess the status.
  const retryResume = useCallback(() => {
    resumeRef.current?.retry();
  }, []);

  // A changed `focusEpoch` means the route is on screen again after a pushed
  // conversation, so the server may have moved on (an approval decided inside
  // that conversation). The value observed at mount is the baseline: the
  // initial load already covers it, and only a later change re-reads.
  const seenFocus = useRef(focusEpoch);
  useEffect(() => {
    if (seenFocus.current === focusEpoch) return;
    seenFocus.current = focusEpoch;
    refresh();
  }, [focusEpoch, refresh]);

  // An active term is the search's own flow: the node answers it, and the
  // page filter is never painted as its answer (KIN-MOBILE-001 §2 搜索). The
  // synthetic idle view covers the frames before this screen has a controller
  // or a first answer: the row area reads as loading, not as "no match".
  const term = query.trim();
  const searchView: ListSearchView | undefined =
    term === ""
      ? undefined
      : (search ?? { query: term, status: "idle", groups: [], error: null });

  if (state === null) {
    // Before the session read answers there is no page and no controller, but
    // the screen already knows the list's shape: the real frame holds the
    // first paint (KIN-MOBILE-001 §2「慢：先出设备标题骨架」).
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
