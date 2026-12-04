import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, waitFor, within } from "@testing-library/react-native";
import { FlatList, StyleSheet } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import type { Task, TaskEvent } from "../../../ui/src/api/contract";
import type { Session } from "../auth/tokenStore";
import { t } from "../i18n";
import { headerTotalHeight } from "../native/insets";
import type { AppStateLike, AppStateStatus } from "../native/reconnect";
import type { StreamConnection, StreamRequest, StreamSource } from "../thread/stream";
import { createThread, projectThread, type ThreadBanner, type ThreadState } from "../thread/threadModel";
import ConversationScreen from "./ConversationScreen";
import ConversationView from "./ConversationView";

const TASK_ID = "task-1";
const ORIGIN = "https://kin.example.com";
const TOKEN = "fixture-token-not-real";

const task = (overrides: Partial<Task> = {}): Task => ({
  id: TASK_ID,
  title: "A conversation",
  agent: "kin",
  cwd: "/work",
  prompt: "hello",
  model: "model-x",
  status: "succeeded",
  tokens_in: 0,
  tokens_out: 0,
  created_at: 1,
  event_epoch: 0,
  ...overrides,
});

const event = (seq: number, type = "message", payload: TaskEvent["payload"] = {}): TaskEvent => ({
  task_id: TASK_ID,
  event_epoch: 0,
  seq,
  ts: 1_000 + seq,
  type,
  payload,
});

const HISTORY: TaskEvent[] = [
  event(1, "message", { speaker: "user", role: "user", content: "run the tests", visibility: { user: true, task: true } }),
  event(2, "message", { speaker: "kin", content: "all green", visibility: { user: true, task: true } }),
  event(3, "result", { is_error: false }),
];

const ok = (body: unknown, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body }) as unknown as Response;
type Reply = { status?: number; body: unknown };
const routedFetch = (route: (url: string) => Reply | Promise<Reply>): typeof fetch =>
  jest.fn(async (input: string) => {
    const reply = await route(input);
    return ok(reply.body, reply.status ?? 200);
  }) as unknown as typeof fetch;

function deferredReply() {
  let resolve!: (r: Reply) => void;
  const promise = new Promise<Reply>((r) => { resolve = r; });
  return { promise, resolve };
}

function heldStream() {
  let held = false;
  const source: StreamSource = {
    async open(_req: StreamRequest): Promise<StreamConnection> {
      if (held) return new Promise<StreamConnection>(() => undefined);
      return { status: 200, chunks: (async function* () { await new Promise<void>(() => undefined); })() };
    },
  };
  return { source, holdOpen: () => { held = true; } };
}

function fakeAppState(initial: AppStateStatus): { port: AppStateLike; emit: (s: AppStateStatus) => void } {
  let current = initial;
  const listeners = new Set<(s: AppStateStatus) => void>();
  return {
    port: {
      get currentState() { return current; },
      addEventListener: (_t, l) => (listeners.add(l), { remove: () => { listeners.delete(l); } }),
    },
    emit: (s) => { current = s; for (const l of [...listeners]) l(s); },
  };
}

const storedSession = (): Promise<Session | null> => Promise.resolve({ kind: "node", origin: ORIGIN, token: TOKEN });

const viewState = (banner: ThreadBanner): ThreadState => ({
  taskId: TASK_ID,
  title: "A conversation",
  status: "ready",
  turns: projectThread(HISTORY, task()),
  running: false,
  sendQueue: [],
  banner,
  reason: banner === "offline" || banner === "unreachable" ? banner : null,
});

function routeWithCatchUp(catchUp: Promise<Reply>) {
  return routedFetch((url) => {
    if (url.endsWith("/api/approvals?status=pending") || url.endsWith("/api/user-questions?status=pending")) return { body: [] };
    if (url.endsWith(`/api/tasks/${TASK_ID}/prompt`)) return { status: 500, body: {} };
    if (url.includes("since_seq=")) return catchUp;
    return url.includes("/events") ? { body: HISTORY } : { body: task() };
  });
}

async function openAndGoOffline(catchUp: Promise<Reply>, appState?: AppStateLike) {
  const stream = heldStream();
  const screen = await render(
    <ConversationScreen appState={appState} fetchImpl={routeWithCatchUp(catchUp)} onBack={jest.fn()} readSessionImpl={storedSession} source={stream.source} taskId={TASK_ID} />,
  );
  await waitFor(() => expect(screen.getByText("all green")).toBeTruthy());
  await fireEvent.changeText(screen.getByTestId("conversation:composer"), "keep this draft");
  await fireEvent.press(screen.getByTestId("conversation:send"));
  await waitFor(() => expect(screen.getByTestId("conversation:reconnect")).toBeTruthy());
  await waitFor(() => expect(screen.getByTestId("conversation:composer").props.value).toBe("keep this draft"));
  return { screen, stream };
}

describe("R-rn-offline-cause banners & thread model cause", () => {
  it("R-rn-offline-cause: banner distinguishes offline vs unreachable vs resuming and offers one reconnect", async () => {
    const offline = await render(<ConversationView onBack={() => undefined} onReconnect={jest.fn()} state={viewState("offline")} t={t} />);
    expect(offline.getByText(t("pairing.deviceOffline"))).toBeTruthy();
    expect(offline.queryByText(t("pairing.nodeUnreachable"))).toBeNull();

    const onReconnect = jest.fn();
    const unreach = await render(<ConversationView onBack={() => undefined} onReconnect={onReconnect} state={viewState("unreachable")} t={t} />);
    expect(unreach.getByText(t("pairing.nodeUnreachable"))).toBeTruthy();
    expect(unreach.queryByText(t("pairing.deviceOffline"))).toBeNull();
    expect(unreach.getAllByTestId("conversation:reconnect")).toHaveLength(1);
    expect(unreach.queryByTestId("conversation:retry")).toBeNull();
    await fireEvent.press(unreach.getByTestId("conversation:reconnect"));
    expect(onReconnect).toHaveBeenCalledTimes(1);

    const resuming = await render(<ConversationView onBack={() => undefined} state={viewState("resuming")} t={t} />);
    expect(resuming.getByTestId("conversation:reconnect-band")).toBeTruthy();
    expect(resuming.getByText(t("app.reconnecting"))).toBeTruthy();
    expect(resuming.queryByTestId("conversation:reconnect")).toBeNull();
  });

  it("R-rn-offline-cause: thread model reports offline on dead phone and ignores stale probes or older visits", async () => {
    const loadFail = createThread({
      origin: ORIGIN,
      token: TOKEN,
      taskId: TASK_ID,
      fetchImpl: (async () => { throw new TypeError("Network request failed"); }) as unknown as typeof fetch,
      networkProbe: async () => ({ isConnected: false }),
    });
    expect(await loadFail.load()).toMatchObject({ reason: "offline", banner: "offline" });
    loadFail.close();

    const okFetch = (async (u: string) => ok(u.includes("/events") ? [] : task())) as unknown as typeof fetch;
    const deadStream = createThread({
      origin: ORIGIN,
      token: TOKEN,
      taskId: TASK_ID,
      fetchImpl: okFetch,
      source: { async open() { throw new TypeError("Network request failed"); } },
      networkProbe: async () => ({ isConnected: false }),
      backoff: { maxAttempts: 0 },
    });
    await deadStream.start();
    await waitFor(() => expect(deadStream.getState().banner).toBe("offline"));
    deadStream.close();

    let opens = 0;
    const chunks = (async function* () { await new Promise<never>(() => {}); })();
    let resolveProbe!: (n: { isConnected: boolean }) => void;
    const probe = jest.fn(() => new Promise<{ isConnected: boolean }>((r) => { resolveProbe = r; }));
    const race = createThread({
      origin: ORIGIN,
      token: TOKEN,
      taskId: TASK_ID,
      fetchImpl: okFetch,
      source: { async open() { if (++opens === 1) throw new TypeError("Network request failed"); return { status: 200, chunks }; } },
      networkProbe: probe,
      backoff: { maxAttempts: 0 },
    });
    await race.start();
    await waitFor(() => expect(probe).toHaveBeenCalledTimes(1));
    await race.start();
    await waitFor(() => expect(opens).toBe(2));
    resolveProbe({ isConnected: false });
    await new Promise<void>((r) => setTimeout(r, 0));
    expect(race.getState().banner).toBeNull();
    race.close();

    const pending: Array<{ reject: (e: unknown) => void }> = [];
    let calls = 0;
    const visit = createThread({
      origin: ORIGIN,
      token: TOKEN,
      taskId: TASK_ID,
      fetchImpl: jest.fn(() => (++calls <= 2 ? new Promise<Response>((_res, rej) => { pending.push({ reject: rej }); }) : Promise.resolve(ok({}, 500)))) as unknown as typeof fetch,
      networkProbe: async () => ({ isConnected: false }),
    });
    const older = visit.load();
    await visit.load();
    expect(visit.getState().banner).toBe("unreachable");
    pending.forEach((p) => p.reject(new TypeError("Network request failed")));
    await older;
    await waitFor(() => expect(visit.getState().banner).toBe("unreachable"));
    visit.close();
  });
});

describe("KIN-MOBILE-001 §8/R4 reconnect band", () => {
  it("KIN-MOBILE-001 §8: reconnect retry and foreground return show band, keep draft/turns, and settle on 404/empty", async () => {
    const failedCatchUp = deferredReply();
    const { screen, stream } = await openAndGoOffline(failedCatchUp.promise);
    stream.holdOpen();
    await fireEvent.press(screen.getByTestId("conversation:reconnect"));
    await waitFor(() => expect(screen.getByTestId("conversation:reconnect-band")).toBeTruthy());
    expect(screen.getAllByText(t("app.reconnecting"))).toHaveLength(1);
    expect(screen.queryByTestId("conversation:reconnect")).toBeNull();
    expect(screen.getByText("all green")).toBeTruthy();
    expect(screen.getByTestId("conversation:composer").props.value).toBe("keep this draft");

    await act(async () => { failedCatchUp.resolve({ status: 500, body: {} }); });
    await waitFor(() => expect(screen.getByTestId("conversation:reconnect-band")).toBeTruthy());
    expect(screen.queryByTestId("conversation:reconnect")).toBeNull();
    await screen.unmount();

    for (const settled of [{ status: 404, body: {} }, { body: [] }] as const) {
      const catchUp = deferredReply();
      const s = await openAndGoOffline(catchUp.promise);
      s.stream.holdOpen();
      await fireEvent.press(s.screen.getByTestId("conversation:reconnect"));
      await waitFor(() => expect(s.screen.getByTestId("conversation:reconnect-band")).toBeTruthy());
      await act(async () => { catchUp.resolve(settled); });
      await waitFor(() => expect(s.screen.queryByTestId("conversation:reconnect-band")).toBeNull());
      expect(s.screen.queryByTestId("conversation:reconnect")).toBeNull();
      await s.screen.unmount();
    }

    const app = fakeAppState("active");
    const fgCatchUp = deferredReply();
    const fg = await openAndGoOffline(fgCatchUp.promise, app.port);
    fg.stream.holdOpen();
    await act(async () => { app.emit("background"); app.emit("active"); });
    await waitFor(() => expect(fg.screen.getByTestId("conversation:reconnect-band")).toBeTruthy());
    expect(fg.screen.queryByTestId("conversation-skeleton")).toBeNull();
    expect(fg.screen.getByTestId("conversation:composer").props.value).toBe("keep this draft");
  });

  it("KIN-MOBILE-001 §8/R4: band disables send, sits out of flow below header, does not scroll list, and yields to drag", async () => {
    const onSend = jest.fn();
    const resuming = await render(<ConversationView onBack={jest.fn()} onSend={onSend} state={viewState("resuming")} t={t} />);
    expect(resuming.getByTestId("conversation:send").props.accessibilityState?.disabled).toBe(true);
    await fireEvent.changeText(resuming.getByTestId("conversation:composer"), "still mine");
    expect(resuming.getByTestId("conversation:composer").props.value).toBe("still mine");
    await fireEvent.press(resuming.getByTestId("conversation:send"));
    expect(onSend).not.toHaveBeenCalled();

    const frame = { x: 0, y: 0, width: 390, height: 844 };
    const insets = { top: 59, left: 0, right: 0, bottom: 34 };
    const baseState = viewState(null);
    const screen = await render(
      <SafeAreaProvider initialMetrics={{ frame, insets }}>
        <ConversationView onBack={jest.fn()} state={baseState} t={t} />
      </SafeAreaProvider>,
    );
    const list = screen.getByTestId("conversation:turns");
    await fireEvent(list, "contentSizeChange", 390, 2400);
    await fireEvent.scroll(list, { nativeEvent: { contentOffset: { x: 0, y: 1600 }, contentSize: { width: 390, height: 2400 }, layoutMeasurement: { width: 390, height: 800 } } });

    const scrollToEnd = jest.spyOn(FlatList.prototype, "scrollToEnd");
    try {
      await act(async () => {
        screen.rerender(
          <SafeAreaProvider initialMetrics={{ frame, insets }}>
            <ConversationView onBack={jest.fn()} state={{ ...baseState, banner: "resuming" }} t={t} />
          </SafeAreaProvider>,
        );
      });
      await waitFor(() => expect(screen.getAllByText(t("app.reconnecting"))).toHaveLength(1));
      expect(within(screen.getByTestId("conversation:turns")).queryByTestId("conversation:reconnect-band")).toBeNull();
      expect(scrollToEnd).not.toHaveBeenCalled();

      const band = screen.getByTestId("conversation:reconnect-band");
      expect(StyleSheet.flatten(band.props.style)).toMatchObject({ position: "absolute", top: headerTotalHeight(59) });
      expect(StyleSheet.flatten(band.props.style).marginTop ?? 0).toBe(0);
      expect(band.props.pointerEvents).toBe("none");

      const dragged = await render(<ConversationView onBack={jest.fn()} state={baseState} t={t} />);
      const dList = dragged.getByTestId("conversation:turns");
      await fireEvent(dList, "contentSizeChange", 390, 300);
      expect(scrollToEnd).toHaveBeenCalledTimes(1);
      await fireEvent(dList, "scrollBeginDrag");
      scrollToEnd.mockClear();
      await fireEvent(dList, "contentSizeChange", 390, 2400);
      expect(scrollToEnd).not.toHaveBeenCalled();
    } finally {
      scrollToEnd.mockRestore();
    }
  });
});
