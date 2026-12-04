/**
 * KIN-MOBILE-001 R4b/R5c — the conversation route, wired to the phone's session.
 *
 * The pure view owns every word and the back control; the headless models own
 * the transcript and the node's pending approvals (`threadModel`,
 * `approvalsModel`), including their generation rules. This container is the
 * only place that reads the stored session, builds both models, and closes them
 * on unmount so a late answer cannot repaint a screen that is gone
 * (AGENTS.md §11). The pending lists are node-wide; `entriesForTask` scopes
 * them to this conversation at render time.
 */

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  ActivityIndicator,
  AppState,
  StyleSheet,
  View,
  type ViewInstance,
} from "react-native";
import { focusNode } from "../a11y/focus";
import type { NetworkProbe } from "../api/transport";
import {
  createApprovals,
  entriesForTask,
  type ApprovalsModel,
  type ApprovalsState,
  type SubmitResult,
} from "../approvals/approvalsModel";
import {
  readSession,
  secureStoreBackend,
  type SecureBackend,
  type Session,
} from "../auth/tokenStore";
import { t } from "../i18n";
import {
  asAppStateStatus,
  shouldResume,
  type AppStateLike,
  type AppStateStatus,
} from "../native/reconnect";
import {
  createProvidersModel,
  type ProvidersModel,
  type ProvidersView,
  type UsageWindowDays,
} from "../providers/providersModel";
import { sharedDraftMemory, type DraftMemory } from "../thread/draftMemory";
import {
  effectiveTaskRunSettings,
  runSettingsOf,
  sameRunSettings,
  sharedRunSettingsMemory,
  type RunSettingsMemory,
} from "../thread/runSettings";
import {
  createFocusClaims,
  leadWith,
  revealFor,
} from "../thread/focusCard";
import { sharedQueueMemory, type QueueMemory } from "../thread/queueMemory";
import {
  sharedReadingMemory,
  type ReadingMemory,
} from "../thread/readingMemory";
import {
  readStartHandoffState,
  subscribeStartHandoff,
  type RunSettings,
  type StartDevice,
} from "../start/startModel";
import type { StreamSource } from "../thread/stream";
import {
  createThread,
  type SendOutcome,
  type Thread,
  type ThreadState,
} from "../thread/threadModel";
import ConversationView from "./ConversationView";

/**
 * Read the paired node from the platform Keychain. `fresh` asks again even
 * when an earlier read is still in flight: the screen's retry must not join
 * the read that already timed out (R-rn-session-read-stall).
 */
async function readStoredSession(
  backendImpl: () => Promise<SecureBackend>,
  fresh = false,
): Promise<Session | null> {
  return readSession(await backendImpl(), { fresh });
}

/**
 * How long the reading surface waits for the Keychain before it stops
 * claiming to be loading. The read is not cancelled — a late answer still
 * opens the conversation — but at the bound the screen names the failure and
 * offers one retry, so a native call that never settles cannot leave a
 * freshly paired phone on the skeleton forever (AGENTS.md §13,
 * R-rn-session-read-stall).
 */
export const SESSION_READ_TIMEOUT_MS = 8_000;

/**
 * A conversation opened with no stored session has nothing to read: the honest
 * state is the pairing sentence, and there is no read to retry.
 */
function expiredState(taskId: string): ThreadState {
  return {
    taskId,
    title: "",
    status: "error",
    turns: [],
    running: false,
    sendQueue: [],
    banner: null,
    reason: "expired",
  };
}

/**
 * A session read that never answered. There is no transport answer to name,
 * so `reason` stays null and the view speaks the same read hint a failed list
 * read uses; `expired` would claim the stored session was refused, which is
 * the one thing this failure does not know. The retry is real: it asks the
 * Keychain again with a fresh read, not the shared read that never answered.
 */
function readTimeoutState(taskId: string): ThreadState {
  return {
    taskId,
    title: "",
    status: "error",
    turns: [],
    running: false,
    sendQueue: [],
    banner: null,
    reason: null,
  };
}

export type ConversationScreenProps = {
  taskId: string;
  onBack: () => void;
  /**
   * The card a push or deep link named (`/thread/<id>?focus=<record-id>`,
   * KIN-MOBILE-001 §6 离开再回来 / §8). The reveal waits for the first settled
   * pending read, leads the dock with that card and moves the reader to it
   * once; an id nothing is waiting on reveals nothing. Absent on a plain open.
   */
  focus?: string;
  /**
   * The focus id is spent — revealed, or found to name nothing waiting. The
   * route drops the query parameter so Back and re-entry cannot jump again.
   */
  onFocusConsumed?: () => void;
  /** Tests inject the screen-reader move; production uses `focusNode`. */
  focusNodeImpl?: typeof focusNode;
  /**
   * A pending decision settled on the server: the sibling list's badges may be
   * stale. The split route raises its focus epoch from here; a phone route
   * passes nothing because there is no mounted list to re-read.
   */
  onPendingSettled?: () => void;
  /**
   * The conversation's running fact changed (a send opened a round, the round
   * ended, a stop landed): the sibling list's row for this task may still say
   * 已完成 while this pane says 运行中. The split route raises the same focus
   * epoch it raises for a settled decision, so the list re-reads the server's
   * status (story §2; TASTE 15 — one signal on a real transition, never a
   * poll or a repaint per streamed token). A phone route passes nothing
   * because there is no mounted list to re-read.
   */
  onRunChanged?: () => void;
  /** Tests inject the Keychain read; production reads the paired session. */
  readSessionImpl?: () => Promise<Session | null>;
  /**
   * Tests inject the platform Keychain module. Production loads it lazily
   * through `secureStoreBackend`; Jest cannot execute that dynamic import, so
   * a case that drives the real tokenStore supplies its in-memory backend.
   */
  secureBackendImpl?: () => Promise<SecureBackend>;
  /** Tests inject a recording fetch. */
  fetchImpl?: typeof fetch;
  /**
   * What the route must not forget when it unmounts: the words left in this
   * conversation's composer (KIN-MOBILE-001 §5 离开再回来). Production uses the
   * app's one shared memory, so Back and a re-open land on the same words;
   * tests inject a fresh one per case.
   */
  draftMemory?: DraftMemory;
  /**
   * What the route must not forget when it unmounts: the sends this
   * conversation still owes (KIN-MOBILE-001 §5 离开再回来). Production uses the
   * app's one shared memory, so Back and a re-open land on the same queue;
   * tests inject a fresh one per case.
   */
  queueMemory?: QueueMemory;
  /**
   * What the route must not forget when it unmounts: where this conversation
   * was being read (KIN-MOBILE-001 §3/§4 离开再回来). Production uses the app's
   * one shared memory, so Back and a re-open land on the same place; tests
   * inject a fresh one per case.
   */
  readingMemory?: ReadingMemory;
  /**
   * Tests inject the event source. Production lets the thread build the
   * fetch reader, exactly as the web console's EventSource would.
   */
  source?: StreamSource;
  /**
   * Tests inject the phone's connectivity. Production threads the same seam
   * through `createThread` to the transport's `expo-network` probe, which is
   * what tells 设备离线 from 网络不可达 (R-rn-offline-cause).
   */
  networkProbe?: NetworkProbe;
  /**
   * Tests inject the platform app-state emitter. Production uses React
   * Native's `AppState`; a foreground return reopens a dead stream
   * (KIN-MOBILE-001 R7).
   */
  appState?: AppStateLike;
  /**
   * The machines and agents the run sheet offers (KIN-CONTINUE-001 §5).
   * Production reads the same live handoff the new-chat surface uses — the
   * list writes it on every read — so the conversation never invents a
   * catalogue; tests inject a fixture.
   */
  devices?: readonly StartDevice[];
  /**
   * What the route must not forget when it unmounts: the agent / model /
   * permission picked for the next prompt (KIN-CONTINUE-001 §5 离开再回来).
   * Production uses the app's one shared memory, so Back and a re-open land
   * on the same pick; tests inject a fresh one per case.
   */
  runSettingsMemory?: RunSettingsMemory;
};

export default function ConversationScreen({
  taskId,
  onBack,
  onPendingSettled,
  onRunChanged,
  focus,
  onFocusConsumed,
  focusNodeImpl,
  readSessionImpl,
  secureBackendImpl,
  fetchImpl,
  draftMemory = sharedDraftMemory,
  queueMemory = sharedQueueMemory,
  readingMemory = sharedReadingMemory,
  source,
  networkProbe,
  appState,
  devices: injectedDevices,
  runSettingsMemory = sharedRunSettingsMemory,
}: ConversationScreenProps) {
  const [state, setState] = useState<ThreadState | null>(null);
  // The machines and agents the run sheet offers: the list's live handoff,
  // the same source the new-chat sheet reads, so the conversation never
  // invents a catalogue.
  const handoff = useSyncExternalStore(
    subscribeStartHandoff,
    readStartHandoffState,
    readStartHandoffState,
  );
  const devices = injectedDevices ?? handoff.devices;
  // KIN-CONTINUE-001 §5 — the agent / model / permission picked for the next
  // prompt, tagged with its conversation so a split-route swap never shows
  // another conversation's pick. The memory is the copy the next mount reads.
  const [picked, setPicked] = useState<{
    taskId: string;
    settings: RunSettings;
  } | null>(() => {
    const settings = runSettingsMemory.read(taskId);
    return settings === null ? null : { taskId, settings };
  });
  useEffect(() => {
    const settings = runSettingsMemory.read(taskId);
    setPicked(settings === null ? null : { taskId, settings });
  }, [taskId, runSettingsMemory]);
  // The session read's attempt. A retry after a timed-out Keychain call
  // re-runs the effect; nothing else about the screen is a read to retry
  // while no thread exists.
  const [readAttempt, setReadAttempt] = useState(0);
  // The failure on screen is a read that never answered (not a missing
  // session), so the retry control stays wired even though there is no
  // thread to restart.
  const [readTimedOut, setReadTimedOut] = useState(false);
  // The node-wide pending lists, scoped to this conversation at render time
  // by `entriesForTask`: the model keeps the whole list because decisions
  // address cards by id. The task the snapshot was read for is kept beside
  // it: a split route swaps `taskId` in place, and for the commit that swap
  // renders, the previous task's ready list is still the state — it must not
  // stand in for the new task's own pending read (AGENTS.md §11).
  const [approvals, setApprovals] = useState<{
    taskId: string;
    state: ApprovalsState;
  } | null>(null);
  // This conversation's provider/usage view. The model keeps the chosen window
  // for the whole screen, so it survives the sheet closing and reopening; the
  // sheet itself owns no data (AGENTS.md §11).
  const [providers, setProviders] = useState<ProvidersView | null>(null);
  const threadRef = useRef<Thread | null>(null);
  const unsubscribeRef = useRef<(() => void) | null>(null);
  const approvalsRef = useRef<ApprovalsModel | null>(null);
  const approvalsUnsubscribeRef = useRef<(() => void) | null>(null);
  const providersRef = useRef<ProvidersModel | null>(null);
  // The model publishes by promise, not by subscription, so the effect hands
  // its still-live publish here and clears it on the way out.
  const publishProvidersRef = useRef<
    ((next: ProvidersView) => void) | null
  >(null);

  // The card a `?focus=` id named, once the first settled pending read showed
  // it. Only the entry key is kept: the dock re-derives its order from the
  // current list, so a card that arrives later still draws (after the named
  // one) instead of being frozen out by a snapshot.
  const [revealed, setRevealed] = useState<{
    taskId: string;
    focus: string;
    key: string;
  } | null>(null);
  const revealRef = useRef<ViewInstance | null>(null);
  // The claim is per visit, not per app run: the route drops the parameter as
  // soon as it is spent, so a later visit with the same id is a new open.
  const claims = useMemo(() => createFocusClaims(), []);
  const moveReader = focusNodeImpl ?? focusNode;
  // The pair whose reader move already happened: an effect re-run caused by a
  // repaint, a streamed event or a re-read must not move the reader again
  // (AGENTS.md §11).
  const announced = useRef<string | null>(null);
  // The outward run signal's current handler, kept in a ref so a route that
  // re-renders with a fresh closure never tears down and rebuilds the thread
  // just to hand over a callback.
  const onRunChangedRef = useRef(onRunChanged);
  useEffect(() => {
    onRunChangedRef.current = onRunChanged;
  }, [onRunChanged]);

  useEffect(() => {
    let live = true;
    // The read settled (answered, failed, or was replaced by a retry): a
    // deadline that fires after that must not paint over the answer.
    let settled = false;
    let timedOut = false;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    // The platform's app-state emitter, or the test's. The subscription is
    // created below, after the session answers, and removed by this run's
    // cleanup (a return after the screen is gone must resume nothing).
    let appStateSubscription: { remove(): void } | null = null;
    // Whatever this run reads, no card from the previous run may paint in the
    // meantime — and an expired session shows no old approval at all.
    setApprovals(null);
    setProviders(null);
    // Bound the native read. A Keychain call that never answers used to leave
    // the skeleton up with no error and no way back; a late answer is still
    // adopted below (AGENTS.md §11/§13).
    deadline = setTimeout(() => {
      if (!live || settled) return;
      timedOut = true;
      setReadTimedOut(true);
      setState(readTimeoutState(taskId));
    }, SESSION_READ_TIMEOUT_MS);
    // A retry after the bound asks the Keychain afresh: the read that timed
    // out is still in flight, so joining it would never start a second native
    // call (R-rn-session-read-stall).
    const read =
      readSessionImpl ??
      (() =>
        readStoredSession(
          secureBackendImpl ?? secureStoreBackend,
          readAttempt > 0,
        ));
    void read()
      .then((session) => {
        settled = true;
        clearTimeout(deadline);
        // The screen unmounted while the Keychain answered: build no thread.
        if (!live) return;
        // A late answer replaces the failure the deadline painted; the
        // screen is still the one that asked (AGENTS.md §11).
        setReadTimedOut(false);
        if (session === null) {
          setState(expiredState(taskId));
          return;
        }
        const thread = createThread({
          origin: session.origin,
          session,
          taskId,
          fetchImpl,
          source,
          networkProbe,
          queueMemory,
        });
        threadRef.current = thread;
        // The running fact this visit's list was last told about. `null`
        // until the first settled state: that state is the baseline the
        // list's own initial load already covers, so opening an
        // already-running conversation is not news. Each later false→true /
        // true→false transition is exactly one outward signal; streamed
        // items, text growth, queue and banner changes leave `running` alone
        // and tell the list nothing (TASTE 15).
        let toldRunning: boolean | null = null;
        unsubscribeRef.current = thread.subscribe((next) => {
          if (!live) return;
          setState(next);
          // KIN-MOBILE-001 §2 — the detail pane's 运行中 and the sibling row's
          // status are the same server fact; the row re-reads when this
          // conversation starts or ends a run, never on a token.
          if (next.status !== "loading") {
            if (toldRunning === null) toldRunning = next.running;
            else if (toldRunning !== next.running) {
              toldRunning = next.running;
              onRunChangedRef.current?.();
            }
          }
          // KIN-MOBILE-001 §6 断线: the card that blocks the next turn reads
          // the same network fact the conversation's banner draws. Either
          // network cause disables — a resume already in flight may yet
          // answer, and a decision that still fails takes the card's own
          // failure path (R-rn-offline-cause).
          approvalsRef.current?.setOnline(
            next.banner !== "offline" && next.banner !== "unreachable",
          );
        });
        setState(thread.getState());
        // R7: a return from the background reopens a stream that gave up,
        // silently and from the last applied seq. The listener is in place
        // before `start()` so no transition can be missed while the first
        // read is in flight; `resume()` itself no-ops until the thread is
        // ready and while the stream is healthy.
        const appStatePort: AppStateLike = appState ?? {
          // RN's generated type is `string | null` until the platform sets it;
          // anything outside the status union reads as `unknown`.
          get currentState() {
            return asAppStateStatus(AppState.currentState);
          },
          addEventListener(_type, listener) {
            const subscription = AppState.addEventListener("change", listener);
            return { remove: () => subscription.remove() };
          },
        };
        let previousAppState: AppStateStatus = appStatePort.currentState;
        appStateSubscription = appStatePort.addEventListener(
          "change",
          (next) => {
            if (shouldResume(previousAppState, next)) {
              void thread.resume();
              // R8: a decision settled on another device is gone from the
              // node's pending lists, so the return re-reads them beside the
              // stream — one read per edge, no poll. The model drops a late
              // answer from a list this screen no longer owns (AGENTS.md §11),
              // and a failed read keeps the cards already drawn.
              void approvalsRef.current?.load();
            }
            previousAppState = next;
          },
        );
        // `start()` is the read *and* the subscription: `load()` alone leaves
        // the screen with a snapshot that never learns a sent message, its
        // reply, or the round's end (2026-11-25, the simulator walk).
        void thread.start();

        // One approvals model beside the thread, from the same session: the
        // conversation shows the card its next turn is blocked on.
        const approvalsModel = createApprovals({
          origin: session.origin,
          session,
          fetchImpl,
        });
        approvalsRef.current = approvalsModel;
        approvalsUnsubscribeRef.current = approvalsModel.subscribe((next) => {
          if (live) setApprovals({ taskId, state: next });
        });
        setApprovals({ taskId, state: approvalsModel.getState() });
        void approvalsModel.load();

        // One providers model beside the thread, from the same session. It is
        // built here but never read here: the sheet's open handler is the one
        // trigger, so a conversation opened for reading calls no usage
        // endpoint (external-integration UX gate).
        const providersModel = createProvidersModel({
          origin: session.origin,
          session,
          fetchImpl,
        });
        providersRef.current = providersModel;
        publishProvidersRef.current = (next) => {
          if (live) setProviders(next);
        };
        // The model's opening view (loading, no rows), never a read: this is
        // what makes the header entry exist before the sheet is first opened.
        setProviders(providersModel.getState());
      })
      .catch(() => {
        // A rejection after the deadline adds nothing: the screen already
        // named the read failure, and `expired` would now claim the session
        // was refused.
        if (!live || timedOut) return;
        settled = true;
        clearTimeout(deadline);
        setState(expiredState(taskId));
      });
    return () => {
      live = false;
      clearTimeout(deadline);
      appStateSubscription?.remove();
      appStateSubscription = null;
      // Drop the listeners first, then dispose/close: each model bumps its own
      // generation, so a read still in flight cannot publish to anyone
      // (AGENTS.md §11). The approvals read is abandoned with the screen.
      publishProvidersRef.current = null;
      providersRef.current?.cancel();
      providersRef.current = null;
      approvalsUnsubscribeRef.current?.();
      approvalsUnsubscribeRef.current = null;
      approvalsRef.current?.dispose();
      approvalsRef.current = null;
      unsubscribeRef.current?.();
      unsubscribeRef.current = null;
      threadRef.current?.close();
      threadRef.current = null;
    };
  }, [
    taskId,
    readAttempt,
    readSessionImpl,
    secureBackendImpl,
    fetchImpl,
    source,
    networkProbe,
    appState,
    queueMemory,
  ]);

  // KIN-MOBILE-001 §6 离开再回来 / §8 — a push or deep link named the card it
  // is about. The reveal waits for the first settled pending read (a cold
  // start has no list before it), then applies once per (task, id). A read in
  // which one of the two lists failed cannot say the id names nothing, so the
  // parameter waits for a successful one; an id nothing is waiting on is spent
  // silently, exactly like one that revealed. A repaint, a streamed event or a
  // later pending read asks again with the same pair and gets nothing
  // (AGENTS.md §11/§14).
  useEffect(() => {
    if (focus === undefined || focus === "") return;
    // A split-route swap renders one commit with the previous task's list
    // still in state: it cannot say whether this task's id is waiting.
    if (approvals === null || approvals.taskId !== taskId) return;
    const scoped = entriesForTask(approvals.state, taskId);
    if (scoped.status !== "ready") return;
    const found = revealFor(scoped.items, focus);
    if (found === null && approvals.state.error !== undefined) return;
    if (!claims.claim(taskId, focus)) return;
    if (found === null) {
      onFocusConsumed?.();
      return;
    }
    setRevealed({ taskId, focus, key: found.key });
  }, [approvals, claims, focus, onFocusConsumed, taskId]);

  // A different focus id in the same mount (the split route rewrites the URL)
  // is a new reveal, so the old card stops leading. Dropping the parameter at
  // the end of a visit leaves the reveal where it is: the card the person was
  // sent to must not move out from under them when the query string goes.
  useEffect(() => {
    if (focus === undefined || focus === "") return;
    setRevealed((current) =>
      current !== null && current.taskId === taskId && current.focus === focus
        ? current
        : null,
    );
  }, [focus, taskId]);

  // One reader move, once the named card is in the tree: the ref is attached
  // in the same commit that drew the dock. The thread's own entry move (its
  // title) runs first; this is the move the notification promised, and a
  // repaint or a later list must not repeat it (AGENTS.md §11). The claim is
  // spent only when the move succeeded: a node that was not there yet leaves
  // the parameter in place for the next paint.
  useEffect(() => {
    if (revealed === null || state === null) return;
    // The view mounts before the read names the conversation and moves the
    // reader to that title (`ConversationView.tsx:992`). A pending read that
    // lands first must not move the reader before that move: the title would
    // steal it back when the thread answers. Wait for a title or a settled
    // read, so the view's own move runs first and this one second.
    const threadSettled = state.status === "ready" || state.status === "error";
    if (state.title.trim() === "" && !threadSettled) return;
    const pair = `${revealed.taskId}\u0000${revealed.focus}\u0000${revealed.key}`;
    if (announced.current === pair) return;
    if (!moveReader(revealRef)) return;
    announced.current = pair;
    onFocusConsumed?.();
  }, [revealed, state, moveReader, onFocusConsumed]);

  const retry = useCallback(() => {
    const thread = threadRef.current;
    if (thread !== null) {
      // A retry after a failed read must also (re)open the subscription: a
      // load-only retry would leave the recovered screen unable to update.
      void thread.start();
      return;
    }
    // No thread means the session read is what failed. A fresh attempt is a
    // fresh read, and the skeleton returns while it runs.
    setReadTimedOut(false);
    setState(null);
    setReadAttempt((attempt) => attempt + 1);
  }, []);
  // The offline banner's one manual retry: reopen the stream without the
  // visible re-read `start()` does, keeping the transcript and the draft.
  const reconnect = useCallback(() => {
    void threadRef.current?.resume();
  }, []);

  // One read path for the list and for a failed card's retry: re-reading the
  // pending lists is the only way either recovers, and a second path could
  // disagree with the first about what is pending.
  const refresh = useCallback(() => {
    void approvalsRef.current?.load();
  }, []);
  // The one outward signal a settled decision sends: the list beside this
  // conversation is showing a count the server just changed. Only an `ok`
  // answer moved anything — a failure restored the card, and a `stale` answer
  // belongs to a list this screen no longer owns (AGENTS.md §11).
  const settled = useCallback(
    (result: SubmitResult) => {
      if (result.ok) onPendingSettled?.();
    },
    [onPendingSettled],
  );
  const approve = useCallback(
    (id: string) => {
      void approvalsRef.current?.approve(id).then(settled);
    },
    [settled],
  );
  const deny = useCallback(
    (id: string) => {
      void approvalsRef.current?.deny(id).then(settled);
    },
    [settled],
  );
  const answer = useCallback(
    (id: string, text: string) => {
      void approvalsRef.current?.answer(id, text).then(settled);
    },
    [settled],
  );

  // KIN-CONTINUE-001 §5 — the machine is the task's own (`executing_device_id`);
  // a stale handoff falls back to the device offering its agent, then to the
  // first catalogue. The sheet and the entry draw the pick, else the task row.
  const runDevice = useMemo(() => {
    const wanted = state?.runSettings;
    if (wanted !== null && wanted !== undefined) {
      if (wanted.deviceId !== "") {
        const byId = devices.find((item) => item.id === wanted.deviceId);
        if (byId !== undefined) return byId;
      }
      const byAgent = devices.find((item) =>
        item.agents.some((agent) => agent.id === wanted.agent),
      );
      if (byAgent !== undefined) return byAgent;
    }
    return devices.find((item) => item.agents.length > 0) ?? devices[0];
  }, [devices, state?.runSettings]);
  // A row written before `model` was recorded runs the agent's default; the
  // sheet shows it, so the diff baseline must mean the same thing.
  const baselineRunSettings = effectiveTaskRunSettings(
    state?.runSettings ?? null,
    runDevice,
  );
  const baseRunSettings = runSettingsOf(baselineRunSettings);
  const pickedForTask =
    picked !== null && picked.taskId === taskId ? picked.settings : null;
  const displayedRunSettings = pickedForTask ?? baseRunSettings;
  // The send reads these at tap: a repaint between the pick and the press must
  // not hand the model an older value.
  const displayedRef = useRef<RunSettings | null>(null);
  displayedRef.current = displayedRunSettings;
  const baselineRef = useRef<typeof baselineRunSettings>(null);
  baselineRef.current = baselineRunSettings;
  const pickedRef = useRef<RunSettings | null>(null);
  pickedRef.current = pickedForTask;

  const changeRunSettings = useCallback(
    (next: RunSettings) => {
      runSettingsMemory.write(taskId, next);
      setPicked({ taskId, settings: next });
    },
    [runSettingsMemory, taskId],
  );

  /**
   * A refused prompt's pick was not applied: the sheet goes back to the
   * task's values (KIN-CONTINUE-001 §5 慢/失败 「保存失败时恢复旧值」). Only the
   * exact draft that was sent is consumed — a late answer from a previous
   * visit must not clear a newer pick (AGENTS.md §11).
   */
  const clearRunDraft = useCallback(
    (sent: RunSettings | null) => {
      if (sent === null) return;
      if (!sameRunSettings(runSettingsMemory.read(taskId), sent)) return;
      runSettingsMemory.clear(taskId);
      setPicked((current) =>
        current !== null &&
        current.taskId === taskId &&
        sameRunSettings(current.settings, sent)
          ? null
          : current,
      );
    },
    [runSettingsMemory, taskId],
  );

  // The composer's three writes go to the thread model, which owns the queue,
  // the stop and the offline refusal; this container only forwards. `send`
  // carries the model's answer back, because a refused send is the composer's
  // business: it is the only place that can put the words back and say why
  // (KIN-MOBILE-001 §5 失败). A press after unmount reaches a null ref and
  // posts nothing — and reports a refusal, so the words are not silently lost.
  const send = useCallback(
    (text: string): Promise<SendOutcome> => {
      const thread = threadRef.current;
      if (thread === null) {
        return Promise.resolve({ ok: false, reason: "stale", status: null });
      }
      const sentPick = pickedRef.current;
      return thread
        .send(text, displayedRef.current, baselineRef.current)
        .then((outcome) => {
        // A stale answer belongs to a flow this screen no longer owns: the
        // prompt was never posted, so its pick still describes the next one.
        // An offline or unreachable send never reached the node either: only
        // the node's own refusal (a body-bearing answer) rejects the pick.
        const stale = !outcome.ok && outcome.reason === "stale";
        if (!stale && !outcome.ok && outcome.message !== undefined) {
          clearRunDraft(sentPick);
        }
        return outcome;
      });
    },
    [clearRunDraft],
  );
  const stop = useCallback(() => {
    void threadRef.current?.stop();
  }, []);
  const withdraw = useCallback((id: string) => {
    threadRef.current?.cancelQueued(id);
  }, []);

  // Both the sheet's first read and its retry are the same read. The model
  // sets its "loading" state synchronously, so the sheet never opens on the
  // previous answer pretending to be this one; a late answer is dropped by the
  // model's own generation rule before it reaches `setProviders`, and the
  // publisher is the one this run installed — a read that outlives its effect
  // run lands on a dead `live` and paints nothing (AGENTS.md §11).
  const readUsage = useCallback(() => {
    const model = providersRef.current;
    if (!model) return;
    const publish = publishProvidersRef.current;
    const read = model.load();
    setProviders(model.getState());
    void read.then((next) => publish?.(next));
  }, []);
  // Cancel is the container telling the model the sheet is gone: it bumps the
  // generation and aborts the request, so a held answer paints nothing.
  const closeUsage = useCallback(() => {
    providersRef.current?.cancel();
  }, []);
  const selectUsageWindow = useCallback((days: UsageWindowDays) => {
    const model = providersRef.current;
    if (!model) return;
    const publish = publishProvidersRef.current;
    const read = model.setWindow(days);
    setProviders(model.getState());
    void read.then((next) => publish?.(next));
  }, []);

  if (state === null) {
    return (
      <View style={styles.container}>
        <ActivityIndicator accessibilityLabel={t("common.loading")} />
      </View>
    );
  }

  const scoped =
    approvals === null ? null : entriesForTask(approvals.state, taskId);
  const revealedKey =
    revealed !== null && revealed.taskId === taskId ? revealed.key : null;
  // The named card leads the dock. The order is re-derived from the current
  // list on every paint, so a card that arrives after the reveal still draws
  // (behind the named one) instead of being frozen out by a snapshot.
  const dockState =
    scoped === null || revealedKey === null
      ? scoped
      : { ...scoped, items: leadWith(scoped.items, revealedKey) };

  const approvalsProps =
    dockState === null
      ? undefined
      : {
          state: dockState,
          t,
          onApprove: approve,
          onDeny: deny,
          onAnswer: answer,
          onRetry: refresh,
          onRefresh: refresh,
          reveal:
            revealedKey === null
              ? undefined
              : { key: revealedKey, ref: revealRef },
        };

  // With no model there is no session to read providers with, and the header
  // draws no entry: the same rule that removes the composer removes this.
  const usageProps =
    providers === null
      ? undefined
      : {
          state: providers,
          onSelectWindow: selectUsageWindow,
          onRefresh: readUsage,
          onOpen: readUsage,
          onClose: closeUsage,
        };

  return (
    <ConversationView
      approvals={approvalsProps}
      draftMemory={draftMemory}
      onBack={onBack}
      // With no thread there is no conversation read to retry — unless the
      // session read itself timed out, which is exactly a read to ask again.
      // The same rule draws no composer: a box that cannot post is not a
      // composer.
      onRetry={
        threadRef.current === null && !readTimedOut ? undefined : retry
      }
      onReconnect={threadRef.current === null ? undefined : reconnect}
      onSend={threadRef.current === null ? undefined : send}
      onStop={threadRef.current === null ? undefined : stop}
      onWithdraw={threadRef.current === null ? undefined : withdraw}
      readingMemory={readingMemory}
      // With no thread there is no composer and no next prompt to configure,
      // so the run-settings entry is absent with it.
      runSettings={
        threadRef.current === null
          ? undefined
          : {
              settings: displayedRunSettings,
              device: runDevice,
              onChange: changeRunSettings,
            }
      }
      state={state}
      t={t}
      usage={usageProps}
    />
  );
}

const styles = StyleSheet.create({
  container: {
    alignItems: "center",
    flex: 1,
    justifyContent: "center",
  },
});
