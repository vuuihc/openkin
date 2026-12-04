import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, AppState, StyleSheet, View, type ViewInstance } from "react-native";
import { focusNode } from "../a11y/focus";
import type { NetworkProbe } from "../api/transport";
import { createApprovals, entriesForTask, type ApprovalsModel, type ApprovalsState, type SubmitResult } from "../approvals/approvalsModel";
import { readSession, secureStoreBackend, type SecureBackend, type Session } from "../auth/tokenStore";
import { t } from "../i18n";
import { asAppStateStatus, shouldResume, type AppStateLike, type AppStateStatus } from "../native/reconnect";
import { createProvidersModel, type ProvidersModel, type ProvidersView, type UsageWindowDays } from "../providers/providersModel";
import { sharedDraftMemory, type DraftMemory } from "../thread/draftMemory";
import { createFocusClaims, leadWith, revealFor } from "../thread/focusCard";
import { sharedQueueMemory, type QueueMemory } from "../thread/queueMemory";
import { sharedReadingMemory, type ReadingMemory } from "../thread/readingMemory";
import type { StreamSource } from "../thread/stream";
import { createThread, type SendOutcome, type Thread, type ThreadState } from "../thread/threadModel";
import ConversationView from "./ConversationView";

export const SESSION_READ_TIMEOUT_MS = 8_000;

const errorState = (taskId: string, reason: ThreadState["reason"]): ThreadState => ({
  taskId,
  title: "",
  status: "error",
  turns: [],
  running: false,
  sendQueue: [],
  banner: null,
  reason,
});

export type ConversationScreenProps = {
  taskId: string;
  onBack: () => void;
  focus?: string;
  onFocusConsumed?: () => void;
  focusNodeImpl?: typeof focusNode;
  onPendingSettled?: () => void;
  onRunChanged?: () => void;
  readSessionImpl?: () => Promise<Session | null>;
  secureBackendImpl?: () => Promise<SecureBackend>;
  fetchImpl?: typeof fetch;
  draftMemory?: DraftMemory;
  queueMemory?: QueueMemory;
  readingMemory?: ReadingMemory;
  source?: StreamSource;
  networkProbe?: NetworkProbe;
  appState?: AppStateLike;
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
}: ConversationScreenProps) {
  const [state, setState] = useState<ThreadState | null>(null);
  const [readAttempt, setReadAttempt] = useState(0);
  const [readTimedOut, setReadTimedOut] = useState(false);
  const [approvals, setApprovals] = useState<{ taskId: string; state: ApprovalsState } | null>(null);
  const [providers, setProviders] = useState<ProvidersView | null>(null);
  const threadRef = useRef<Thread | null>(null);
  const approvalsRef = useRef<ApprovalsModel | null>(null);
  const providersRef = useRef<ProvidersModel | null>(null);
  const publishProvidersRef = useRef<((next: ProvidersView) => void) | null>(null);

  const [revealed, setRevealed] = useState<{ taskId: string; focus: string; key: string } | null>(null);
  const revealRef = useRef<ViewInstance | null>(null);
  const claims = useMemo(() => createFocusClaims(), []);
  const moveReader = focusNodeImpl ?? focusNode;
  const announced = useRef<string | null>(null);
  const onRunChangedRef = useRef(onRunChanged);
  onRunChangedRef.current = onRunChanged;

  useEffect(() => {
    let live = true;
    let settled = false;
    let timedOut = false;
    const cleanups: Array<() => void> = [];
    setApprovals(null);
    setProviders(null);

    const deadline = setTimeout(() => {
      if (!live || settled) return;
      timedOut = true;
      setReadTimedOut(true);
      setState(errorState(taskId, null));
    }, SESSION_READ_TIMEOUT_MS);

    const read =
      readSessionImpl ??
      (async () => readSession(await (secureBackendImpl ?? secureStoreBackend)(), { fresh: readAttempt > 0 }));

    void read()
      .then((session) => {
        settled = true;
        clearTimeout(deadline);
        if (!live) return;
        setReadTimedOut(false);
        if (session === null) {
          setState(errorState(taskId, "expired"));
          return;
        }

        const thread = createThread({ origin: session.origin, session, taskId, fetchImpl, source, networkProbe, queueMemory });
        threadRef.current = thread;
        let toldRunning: boolean | null = null;
        const unsubThread = thread.subscribe((next) => {
          if (!live) return;
          setState(next);
          if (next.status !== "loading") {
            if (toldRunning === null) toldRunning = next.running;
            else if (toldRunning !== next.running) {
              toldRunning = next.running;
              onRunChangedRef.current?.();
            }
          }
          approvalsRef.current?.setOnline(next.banner !== "offline" && next.banner !== "unreachable");
        });
        setState(thread.getState());
        cleanups.push(unsubThread, () => thread.close(), () => { threadRef.current = null; });

        const appStatePort: AppStateLike = appState ?? {
          get currentState() {
            return asAppStateStatus(AppState.currentState);
          },
          addEventListener(_type, listener) {
            const sub = AppState.addEventListener("change", listener);
            return { remove: () => sub.remove() };
          },
        };
        let previousAppState: AppStateStatus = appStatePort.currentState;
        const sub = appStatePort.addEventListener("change", (next) => {
          if (shouldResume(previousAppState, next)) {
            void thread.resume();
            void approvalsRef.current?.load();
          }
          previousAppState = next;
        });
        cleanups.push(() => sub.remove());
        void thread.start();

        const approvalsModel = createApprovals({ origin: session.origin, session, fetchImpl });
        approvalsRef.current = approvalsModel;
        const unsubApprovals = approvalsModel.subscribe((next) => {
          if (live) setApprovals({ taskId, state: next });
        });
        setApprovals({ taskId, state: approvalsModel.getState() });
        void approvalsModel.load();
        cleanups.push(unsubApprovals, () => approvalsModel.dispose(), () => { approvalsRef.current = null; });

        const providersModel = createProvidersModel({ origin: session.origin, session, fetchImpl });
        providersRef.current = providersModel;
        publishProvidersRef.current = (next) => {
          if (live) setProviders(next);
        };
        setProviders(providersModel.getState());
        cleanups.push(
          () => { publishProvidersRef.current = null; },
          () => providersModel.cancel(),
          () => { providersRef.current = null; },
        );
      })
      .catch(() => {
        if (!live || timedOut) return;
        settled = true;
        clearTimeout(deadline);
        setState(errorState(taskId, "expired"));
      });

    return () => {
      live = false;
      clearTimeout(deadline);
      for (const fn of cleanups) fn();
    };
  }, [taskId, readAttempt, readSessionImpl, secureBackendImpl, fetchImpl, source, networkProbe, appState, queueMemory]);

  useEffect(() => {
    if (!focus || !approvals || approvals.taskId !== taskId) return;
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

  useEffect(() => {
    if (!focus) return;
    setRevealed((cur) => (cur !== null && cur.taskId === taskId && cur.focus === focus ? cur : null));
  }, [focus, taskId]);

  useEffect(() => {
    if (revealed === null || state === null) return;
    if (state.title.trim() === "" && state.status !== "ready" && state.status !== "error") return;
    const pair = `${revealed.taskId}\u0000${revealed.focus}\u0000${revealed.key}`;
    if (announced.current === pair || !moveReader(revealRef)) return;
    announced.current = pair;
    onFocusConsumed?.();
  }, [revealed, state, moveReader, onFocusConsumed]);

  const retry = useCallback(() => {
    if (threadRef.current !== null) {
      void threadRef.current.start();
      return;
    }
    setReadTimedOut(false);
    setState(null);
    setReadAttempt((n) => n + 1);
  }, []);
  const reconnect = useCallback(() => void threadRef.current?.resume(), []);
  const refresh = useCallback(() => void approvalsRef.current?.load(), []);
  const settleAction = useCallback(
    (call: (model: ApprovalsModel) => Promise<SubmitResult>) => {
      const model = approvalsRef.current;
      if (model) void call(model).then((r) => { if (r.ok) onPendingSettled?.(); });
    },
    [onPendingSettled],
  );
  const approve = useCallback((id: string) => settleAction((m) => m.approve(id)), [settleAction]);
  const deny = useCallback((id: string) => settleAction((m) => m.deny(id)), [settleAction]);
  const answer = useCallback((id: string, text: string) => settleAction((m) => m.answer(id, text)), [settleAction]);
  const send = useCallback(
    (text: string): Promise<SendOutcome> => threadRef.current?.send(text) ?? Promise.resolve({ ok: false, reason: "stale" }),
    [],
  );
  const stop = useCallback(() => void threadRef.current?.stop(), []);
  const withdraw = useCallback((id: string) => threadRef.current?.cancelQueued(id), []);
  const runUsage = useCallback((op: (model: ProvidersModel) => Promise<ProvidersView>) => {
    const model = providersRef.current;
    if (!model) return;
    const publish = publishProvidersRef.current;
    const req = op(model);
    setProviders(model.getState());
    void req.then((next) => publish?.(next));
  }, []);
  const readUsage = useCallback(() => runUsage((m) => m.load()), [runUsage]);
  const closeUsage = useCallback(() => providersRef.current?.cancel(), []);
  const selectUsageWindow = useCallback((days: UsageWindowDays) => runUsage((m) => m.setWindow(days)), [runUsage]);

  if (state === null) {
    return (
      <View style={styles.container}>
        <ActivityIndicator accessibilityLabel={t("common.loading")} />
      </View>
    );
  }

  const scoped = approvals === null ? null : entriesForTask(approvals.state, taskId);
  const revealedKey = revealed !== null && revealed.taskId === taskId ? revealed.key : null;
  const dockState = scoped === null || revealedKey === null ? scoped : { ...scoped, items: leadWith(scoped.items, revealedKey) };
  const hasThread = threadRef.current !== null;

  return (
    <ConversationView
      approvals={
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
              reveal: revealedKey === null ? undefined : { key: revealedKey, ref: revealRef },
            }
      }
      draftMemory={draftMemory}
      onBack={onBack}
      onReconnect={hasThread ? reconnect : undefined}
      onRetry={!hasThread && !readTimedOut ? undefined : retry}
      onSend={hasThread ? send : undefined}
      onStop={hasThread ? stop : undefined}
      onWithdraw={hasThread ? withdraw : undefined}
      readingMemory={readingMemory}
      state={state}
      t={t}
      usage={
        providers === null
          ? undefined
          : { state: providers, onSelectWindow: selectUsageWindow, onRefresh: readUsage, onOpen: readUsage, onClose: closeUsage }
      }
    />
  );
}

const styles = StyleSheet.create({ container: { alignItems: "center", flex: 1, justifyContent: "center" } });
