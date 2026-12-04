
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  createFocusClaims,
  leadWith,
  revealFor,
} from "../thread/focusCard";
import { sharedQueueMemory, type QueueMemory } from "../thread/queueMemory";
import {
  sharedReadingMemory,
  type ReadingMemory,
} from "../thread/readingMemory";
import type { StreamSource } from "../thread/stream";
import {
  createThread,
  type SendOutcome,
  type Thread,
  type ThreadState,
} from "../thread/threadModel";
import ConversationView from "./ConversationView";

async function readStoredSession(
  backendImpl: () => Promise<SecureBackend>,
  fresh = false,
): Promise<Session | null> {
  return readSession(await backendImpl(), { fresh });
}

export const SESSION_READ_TIMEOUT_MS = 8_000;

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
  focus?: string;
  onFocusConsumed?: () => void;
  /** Tests inject the screen-reader move; production uses `focusNode`. */
  focusNodeImpl?: typeof focusNode;
  onPendingSettled?: () => void;
  onRunChanged?: () => void;
  /** Tests inject the Keychain read; production reads the paired session. */
  readSessionImpl?: () => Promise<Session | null>;
  secureBackendImpl?: () => Promise<SecureBackend>;
  /** Tests inject a recording fetch. */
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
  const [approvals, setApprovals] = useState<{
    taskId: string;
    state: ApprovalsState;
  } | null>(null);
  const [providers, setProviders] = useState<ProvidersView | null>(null);
  const threadRef = useRef<Thread | null>(null);
  const unsubscribeRef = useRef<(() => void) | null>(null);
  const approvalsRef = useRef<ApprovalsModel | null>(null);
  const approvalsUnsubscribeRef = useRef<(() => void) | null>(null);
  const providersRef = useRef<ProvidersModel | null>(null);
  const publishProvidersRef = useRef<
    ((next: ProvidersView) => void) | null
  >(null);

  const [revealed, setRevealed] = useState<{
    taskId: string;
    focus: string;
    key: string;
  } | null>(null);
  const revealRef = useRef<ViewInstance | null>(null);
  const claims = useMemo(() => createFocusClaims(), []);
  const moveReader = focusNodeImpl ?? focusNode;
  const announced = useRef<string | null>(null);
  const onRunChangedRef = useRef(onRunChanged);
  useEffect(() => {
    onRunChangedRef.current = onRunChanged;
  }, [onRunChanged]);

  useEffect(() => {
    let live = true;
    let settled = false;
    let timedOut = false;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let appStateSubscription: { remove(): void } | null = null;
    setApprovals(null);
    setProviders(null);
    deadline = setTimeout(() => {
      if (!live || settled) return;
      timedOut = true;
      setReadTimedOut(true);
      setState(readTimeoutState(taskId));
    }, SESSION_READ_TIMEOUT_MS);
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
        let toldRunning: boolean | null = null;
        unsubscribeRef.current = thread.subscribe((next) => {
          if (!live) return;
          setState(next);
          if (next.status !== "loading") {
            if (toldRunning === null) toldRunning = next.running;
            else if (toldRunning !== next.running) {
              toldRunning = next.running;
              onRunChangedRef.current?.();
            }
          }
          approvalsRef.current?.setOnline(
            next.banner !== "offline" && next.banner !== "unreachable",
          );
        });
        setState(thread.getState());
        const appStatePort: AppStateLike = appState ?? {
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
              void approvalsRef.current?.load();
            }
            previousAppState = next;
          },
        );
        void thread.start();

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

        const providersModel = createProvidersModel({
          origin: session.origin,
          session,
          fetchImpl,
        });
        providersRef.current = providersModel;
        publishProvidersRef.current = (next) => {
          if (live) setProviders(next);
        };
        setProviders(providersModel.getState());
      })
      .catch(() => {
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

  useEffect(() => {
    if (focus === undefined || focus === "") return;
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

  useEffect(() => {
    if (focus === undefined || focus === "") return;
    setRevealed((current) =>
      current !== null && current.taskId === taskId && current.focus === focus
        ? current
        : null,
    );
  }, [focus, taskId]);

  useEffect(() => {
    if (revealed === null || state === null) return;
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
      void thread.start();
      return;
    }
    setReadTimedOut(false);
    setState(null);
    setReadAttempt((attempt) => attempt + 1);
  }, []);
  const reconnect = useCallback(() => {
    void threadRef.current?.resume();
  }, []);

  const refresh = useCallback(() => {
    void approvalsRef.current?.load();
  }, []);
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

  const send = useCallback((text: string): Promise<SendOutcome> => {
    const thread = threadRef.current;
    if (thread === null) return Promise.resolve({ ok: false, reason: "stale" });
    return thread.send(text);
  }, []);
  const stop = useCallback(() => {
    void threadRef.current?.stop();
  }, []);
  const withdraw = useCallback((id: string) => {
    threadRef.current?.cancelQueued(id);
  }, []);

  const readUsage = useCallback(() => {
    const model = providersRef.current;
    if (!model) return;
    const publish = publishProvidersRef.current;
    const read = model.load();
    setProviders(model.getState());
    void read.then((next) => publish?.(next));
  }, []);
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
      onRetry={
        threadRef.current === null && !readTimedOut ? undefined : retry
      }
      onReconnect={threadRef.current === null ? undefined : reconnect}
      onSend={threadRef.current === null ? undefined : send}
      onStop={threadRef.current === null ? undefined : stop}
      onWithdraw={threadRef.current === null ? undefined : withdraw}
      readingMemory={readingMemory}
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
