import { describe, expect, it, jest } from "@jest/globals";
import {
  act,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react-native";
import { FlatList, StyleSheet } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import type { Task, TaskEvent } from "../../../ui/src/api/contract";
import type { Session } from "../auth/tokenStore";
import { t } from "../i18n";
import { headerTotalHeight } from "../native/insets";
import type { AppStateLike, AppStateStatus } from "../native/reconnect";
import {
  projectThread,
  type ThreadState,
} from "../thread/threadModel";
import type {
  StreamConnection,
  StreamRequest,
  StreamSource,
} from "../thread/stream";
import ConversationScreen from "./ConversationScreen";
import ConversationView from "./ConversationView";

/**
 * KIN-MOBILE-001 §8 慢 — the conversation page's reconnect has a waiting state.
 *
 * The signed cell says 「慢：重连期间顶部一条『正在重新连接』，不清空页面」
 * (docs/product/stories/KIN-MOBILE-001.md:134). The list already draws that
 * band (`ConversationList.tsx` `ResumeBand`); the conversation page only had
 * the offline sentence and its retry, so a press changed nothing on screen
 * while a slow catch-up ran. These cases drive the real thread model through
 * the screen: the stream and the REST catch-up are the same seams the R4/R7
 * suites use, and the catch-up is held on a promise the case releases.
 */

const TASK_ID = "task-1";
const ORIGIN = "https://kin.example.com";
const TOKEN = "fixture-token-not-real";

function task(overrides: Partial<Task> = {}): Task {
  return {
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
  };
}

function event(
  seq: number,
  type = "message",
  payload: TaskEvent["payload"] = {},
): TaskEvent {
  return {
    task_id: TASK_ID,
    event_epoch: 0,
    seq,
    ts: 1_000 + seq,
    type,
    payload,
  };
}

const HISTORY: TaskEvent[] = [
  event(1, "message", {
    speaker: "user",
    role: "user",
    content: "run the tests",
    visibility: { user: true, task: true },
  }),
  event(2, "message", {
    speaker: "kin",
    content: "all green",
    visibility: { user: true, task: true },
  }),
  event(3, "result", { is_error: false }),
];

function ok(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

type Reply = { status?: number; body: unknown };
type Router = (url: string) => Reply | Promise<Reply>;

function routedFetch(route: Router): typeof fetch {
  return jest.fn(async (input: string) => {
    const reply = await route(input);
    return ok(reply.body, reply.status ?? 200);
  }) as unknown as typeof fetch;
}

function deferredReply(): {
  promise: Promise<Reply>;
  resolve(reply: Reply): void;
} {
  let resolve!: (reply: Reply) => void;
  const promise = new Promise<Reply>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/**
 * The live stream seam. The first connection opens and stays silent — these
 * cases reach the offline banner through a refused prompt, so the stream must
 * not be the thing that fails. `holdOpen` makes every later open hang, which
 * is the slow reconnect: the catch-up below is then the only answer that can
 * settle the pending line, exactly the state the band is about.
 */
type HeldStream = {
  source: StreamSource;
  opened: number[];
  holdOpen(): void;
};

function heldStream(): HeldStream {
  const opened: number[] = [];
  let held = false;
  return {
    opened,
    holdOpen() {
      held = true;
    },
    source: {
      async open(request: StreamRequest): Promise<StreamConnection> {
        opened.push(request.afterSeq);
        if (held) return new Promise<StreamConnection>(() => undefined);
        return {
          status: 200,
          chunks: (async function* silent(): AsyncGenerator<string> {
            await new Promise<void>(() => undefined);
          })(),
        };
      },
    },
  };
}

/** The platform app-state port the screen subscribes to, drivable by a test. */
function fakeAppState(initial: AppStateStatus): {
  port: AppStateLike;
  emit(status: AppStateStatus): void;
} {
  const listeners = new Set<(status: AppStateStatus) => void>();
  let current = initial;
  return {
    port: {
      get currentState() {
        return current;
      },
      addEventListener(_type, listener) {
        listeners.add(listener);
        return {
          remove() {
            listeners.delete(listener);
          },
        };
      },
    },
    emit(status) {
      current = status;
      for (const listener of [...listeners]) listener(status);
    },
  };
}

/** Every fixture answers the screen's side reads with an empty list. */
function route(url: string, catchUp: Promise<Reply>): Reply | Promise<Reply> {
  if (url.endsWith("/api/approvals?status=pending")) return { body: [] };
  if (url.endsWith("/api/user-questions?status=pending")) return { body: [] };
  // A refused prompt is the fastest way to the offline banner without waiting
  // out the stream's backoff; it is how the R7 suite reaches the same state.
  if (url.endsWith(`/api/tasks/${TASK_ID}/prompt`)) return { status: 500, body: {} };
  if (url.includes("since_seq=")) return catchUp;
  if (url.includes("/events")) return { body: HISTORY };
  return { body: task() };
}

function storedSession(): Promise<Session | null> {
  return Promise.resolve({ kind: "node", origin: ORIGIN, token: TOKEN });
}

type Screen = Awaited<ReturnType<typeof render>>;

async function renderScreen(
  fetchImpl: typeof fetch,
  stream: HeldStream,
  appState?: AppStateLike,
): Promise<Screen> {
  return render(
    <ConversationScreen
      appState={appState}
      fetchImpl={fetchImpl}
      onBack={jest.fn()}
      readSessionImpl={storedSession}
      source={stream.source}
      taskId={TASK_ID}
    />,
  );
}

/**
 * Reach the offline band the way a person does: a send the node cannot take.
 * The refused words come back into the composer, which is the draft the
 * reconnect must not lose.
 */
async function goOffline(screen: Screen): Promise<void> {
  await fireEvent.changeText(
    screen.getByTestId("conversation:composer"),
    "keep this draft",
  );
  await fireEvent.press(screen.getByTestId("conversation:send"));
  await waitFor(() =>
    expect(screen.getByTestId("conversation:reconnect")).toBeTruthy(),
  );
  await waitFor(() =>
    expect(screen.getByTestId("conversation:composer").props.value).toBe(
      "keep this draft",
    ),
  );
}

describe("KIN-MOBILE-001 §8 reconnect band", () => {
  it("KIN-MOBILE-001 §8: pressing retry turns the offline line into the reconnecting line and drops the retry", async () => {
    const catchUp = deferredReply();
    const stream = heldStream();
    const screen = await renderScreen(
      routedFetch((url) => route(url, catchUp.promise)),
      stream,
    );
    await waitFor(() => expect(screen.getByText("all green")).toBeTruthy());
    await goOffline(screen);

    // The state the reader is in: the offline sentence and its one retry.
    expect(screen.getByTestId("conversation:reconnect")).toBeTruthy();

    // The stream that is about to be opened hangs, so the catch-up is the one
    // answer that can settle the band; the press's repaint is observable.
    stream.holdOpen();
    await fireEvent.press(screen.getByTestId("conversation:reconnect"));

    // The offline line is replaced at once, and with it the only control the
    // band offered: there is nothing to press twice.
    await waitFor(() =>
      expect(screen.getByTestId("conversation:reconnect-band")).toBeTruthy(),
    );
    expect(screen.getAllByText(t("app.reconnecting"))).toHaveLength(1);
    expect(screen.queryByTestId("conversation:reconnect")).toBeNull();
    expect(screen.queryByText(t("pairing.retry"))).toBeNull();

    // The page is not cleared: the read turn and the restored draft stay put.
    expect(screen.getByText("all green")).toBeTruthy();
    expect(screen.getByTestId("conversation:composer").props.value).toBe(
      "keep this draft",
    );
  });

  it("KIN-MOBILE-001 §8 慢: a failed catch-up keeps the band while the stream still retries", async () => {
    const catchUp = deferredReply();
    const stream = heldStream();
    const screen = await renderScreen(
      routedFetch((url) => route(url, catchUp.promise)),
      stream,
    );
    await waitFor(() => expect(screen.getByText("all green")).toBeTruthy());
    await goOffline(screen);

    stream.holdOpen();
    await fireEvent.press(screen.getByTestId("conversation:reconnect"));
    await waitFor(() =>
      expect(screen.getByTestId("conversation:reconnect-band")).toBeTruthy(),
    );

    // The catch-up is unreachable, but the replacement stream is still
    // retrying: that failure is the same outage the band already names, not
    // a newer fact, so 「正在重连…」 stays and the retry does not come back
    // under a live retry series.
    await act(async () => {
      catchUp.resolve({ status: 500, body: {} });
    });
    await waitFor(() =>
      expect(screen.getByTestId("conversation:reconnect-band")).toBeTruthy(),
    );
    expect(screen.queryByTestId("conversation:reconnect")).toBeNull();
    expect(screen.queryByText(t("pairing.retry"))).toBeNull();
    expect(screen.getAllByText(t("app.reconnecting"))).toHaveLength(1);
    // What was read, and what was typed, survived both failures.
    expect(screen.getByText("all green")).toBeTruthy();
    expect(screen.getByTestId("conversation:composer").props.value).toBe(
      "keep this draft",
    );
  });

  it("KIN-MOBILE-001 §8: a resume ending in any other reason never leaves the pending line stuck", async () => {
    // A refusal that is not a lost network (404 -> rejected): the pending line
    // must go, but the offline sentence would be a lie.
    const rejected = deferredReply();
    const firstStream = heldStream();
    const first = await renderScreen(
      routedFetch((url) => route(url, rejected.promise)),
      firstStream,
    );
    await waitFor(() => expect(first.getByText("all green")).toBeTruthy());
    await goOffline(first);
    firstStream.holdOpen();
    await fireEvent.press(first.getByTestId("conversation:reconnect"));
    await waitFor(() =>
      expect(first.getByTestId("conversation:reconnect-band")).toBeTruthy(),
    );
    await act(async () => {
      rejected.resolve({ status: 404, body: {} });
    });
    await waitFor(() =>
      expect(first.queryByTestId("conversation:reconnect-band")).toBeNull(),
    );
    expect(first.queryByTestId("conversation:reconnect")).toBeNull();
    expect(first.getByText("all green")).toBeTruthy();
    await first.unmount();

    // A catch-up that answers successfully with nothing missed is the other
    // exit that publishes nothing of its own; the band still must not stick.
    const empty = deferredReply();
    const secondStream = heldStream();
    const second = await renderScreen(
      routedFetch((url) => route(url, empty.promise)),
      secondStream,
    );
    await waitFor(() => expect(second.getByText("all green")).toBeTruthy());
    await goOffline(second);
    secondStream.holdOpen();
    await fireEvent.press(second.getByTestId("conversation:reconnect"));
    await waitFor(() =>
      expect(second.getByTestId("conversation:reconnect-band")).toBeTruthy(),
    );
    await act(async () => {
      empty.resolve({ body: [] });
    });
    await waitFor(() =>
      expect(second.queryByTestId("conversation:reconnect-band")).toBeNull(),
    );
    expect(second.queryByTestId("conversation:reconnect")).toBeNull();
    expect(second.getByText("all green")).toBeTruthy();
    await second.unmount();
  });

  it("KIN-MOBILE-001 §8: a foreground return while offline shows the same pending line without clearing turns", async () => {
    const catchUp = deferredReply();
    const stream = heldStream();
    const appState = fakeAppState("active");
    const screen = await renderScreen(
      routedFetch((url) => route(url, catchUp.promise)),
      stream,
      appState.port,
    );
    await waitFor(() => expect(screen.getByText("all green")).toBeTruthy());
    await goOffline(screen);
    expect(screen.getByTestId("conversation:reconnect")).toBeTruthy();

    stream.holdOpen();
    await act(async () => {
      appState.emit("background");
      appState.emit("active");
    });

    // The foreground return is the same resume the retry starts: the offline
    // line becomes the pending one, with no control and no full-screen cue.
    await waitFor(() =>
      expect(screen.getByTestId("conversation:reconnect-band")).toBeTruthy(),
    );
    expect(screen.queryByTestId("conversation:reconnect")).toBeNull();
    expect(screen.getByText("all green")).toBeTruthy();
    // TASTE 15: a silent refresh draws no skeleton over the turns already read.
    expect(screen.queryByTestId("conversation-skeleton")).toBeNull();
    expect(screen.getByTestId("conversation:composer").props.value).toBe(
      "keep this draft",
    );
  });

  it("KIN-MOBILE-001 §8: the composer stays closed while resuming and the draft survives", async () => {
    const onSend = jest.fn();
    const state: ThreadState = {
      taskId: TASK_ID,
      title: "A conversation",
      status: "ready",
      turns: projectThread(HISTORY, task()),
      running: false,
      sendQueue: [],
      banner: "resuming",
      reason: null,
    };

    const screen = await render(
      <ConversationView
        onBack={jest.fn()}
        onSend={onSend}
        state={state}
        t={t}
      />,
    );

    // The node has not come back yet, so Send is closed ...
    expect(
      screen.getByTestId("conversation:send").props.accessibilityState
        ?.disabled,
    ).toBe(true);
    // ... the band offers no second control ...
    expect(screen.queryByTestId("conversation:reconnect")).toBeNull();
    expect(screen.getAllByText(t("app.reconnecting"))).toHaveLength(1);

    // ... and the box still takes the person's next words without posting.
    await fireEvent.changeText(
      screen.getByTestId("conversation:composer"),
      "still mine",
    );
    expect(screen.getByTestId("conversation:composer").props.value).toBe(
      "still mine",
    );
    await fireEvent.press(screen.getByTestId("conversation:send"));
    expect(onSend).not.toHaveBeenCalled();
  });

  it("KIN-MOBILE-001 R4: the band lives outside the scrolling transcript and its appearance never scrolls the list", async () => {
    // A long answer with a markdown table: the reading state the band has to
    // stay visible over. Content height 2400 in an 800pt viewport leaves the
    // live edge at offset 1600.
    const longAnswer = [
      "## 结论",
      "",
      "| 检查 | 结果 |",
      "| --- | --- |",
      ...Array.from({ length: 40 }, (_, i) => `| 第 ${i + 1} 项 | 通过 |`),
    ].join("\n");
    const history: TaskEvent[] = [
      event(1, "message", {
        speaker: "user",
        role: "user",
        content: "跑一下检查",
        visibility: { user: true, task: true },
      }),
      event(2, "message", {
        speaker: "kin",
        content: longAnswer,
        visibility: { user: true, task: true },
      }),
      event(3, "result", { is_error: false }),
    ];
    const state: ThreadState = {
      taskId: TASK_ID,
      title: "A conversation",
      status: "ready",
      turns: projectThread(history, task()),
      running: false,
      sendQueue: [],
      banner: null,
      reason: null,
    };
    const onBack = jest.fn();
    const screen = await render(
      <ConversationView onBack={onBack} state={state} t={t} />,
    );
    const list = screen.getByTestId("conversation:turns");

    // The opening layout lands, then the reader settles at the live edge:
    // distance 0, pinned, the opening move settled.
    await fireEvent(list, "contentSizeChange", 390, 2400);
    await fireEvent.scroll(list, {
      nativeEvent: {
        contentOffset: { x: 0, y: 1600 },
        contentSize: { width: 390, height: 2400 },
        layoutMeasurement: { width: 390, height: 800 },
      },
    });

    const scrollToEnd = jest.spyOn(FlatList.prototype, "scrollToEnd");
    try {
      await act(async () => {
        screen.rerender(
          <ConversationView
            onBack={onBack}
            state={{ ...state, banner: "resuming" }}
            t={t}
          />,
        );
      });

      // One polite line, still exactly one.
      await waitFor(() =>
        expect(screen.getAllByText(t("app.reconnecting"))).toHaveLength(1),
      );
      // The band is outside the list's own content, so no scroll position —
      // and no transcript growth — can carry it out of the viewport.
      expect(
        within(screen.getByTestId("conversation:turns")).queryByTestId(
          "conversation:reconnect-band",
        ),
      ).toBeNull();
      // Its appearance moves nothing: the reader keeps the place they read.
      expect(scrollToEnd).not.toHaveBeenCalled();
    } finally {
      scrollToEnd.mockRestore();
    }
  });

  it("KIN-MOBILE-001 R4: the band is out of flow, so the scroller keeps its full viewport", async () => {
    const state: ThreadState = {
      taskId: TASK_ID,
      title: "A conversation",
      status: "ready",
      turns: projectThread(HISTORY, task()),
      running: false,
      sendQueue: [],
      banner: null,
      reason: null,
    };
    const frame = { x: 0, y: 0, width: 390, height: 844 };
    const insets = { top: 59, left: 0, right: 0, bottom: 34 };
    const screen = await render(
      <SafeAreaProvider initialMetrics={{ frame, insets }}>
        <ConversationView onBack={jest.fn()} state={state} t={t} />
      </SafeAreaProvider>,
    );

    await act(async () => {
      screen.rerender(
        <SafeAreaProvider initialMetrics={{ frame, insets }}>
          <ConversationView
            onBack={jest.fn()}
            state={{ ...state, banner: "resuming" }}
            t={t}
          />
        </SafeAreaProvider>,
      );
    });

    const band = screen.getByTestId("conversation:reconnect-band");
    const style = StyleSheet.flatten(band.props.style);
    // Absolutely positioned under the glass header: it takes no flow space,
    // so the scroller's viewport is the same height with the band up or not,
    // and a reader at the live edge stays inside the 48pt band without moving.
    expect(style.position).toBe("absolute");
    expect(style.top).toBe(headerTotalHeight(59));
    expect(style.marginTop ?? 0).toBe(0);
    // A scroll gesture that starts on the band reaches the transcript.
    expect(band.props.pointerEvents).toBe("none");
  });

  it("KIN-MOBILE-001 R4: a drag ends the opening re-issue before the late height lands", async () => {
    const state: ThreadState = {
      taskId: TASK_ID,
      title: "A conversation",
      status: "ready",
      turns: projectThread(HISTORY, task()),
      running: false,
      sendQueue: [],
      banner: null,
      reason: null,
    };
    const screen = await render(
      <ConversationView onBack={jest.fn()} state={state} t={t} />,
    );
    const list = screen.getByTestId("conversation:turns");
    const scrollToEnd = jest.spyOn(FlatList.prototype, "scrollToEnd");
    try {
      // The first layout is short: the opening move has nowhere to go, so the
      // policy is still waiting to see the end.
      await fireEvent(list, "contentSizeChange", 390, 300);
      expect(scrollToEnd).toHaveBeenCalledTimes(1);

      // The reader takes the page before the long answer's height lands.
      await fireEvent(list, "scrollBeginDrag");
      scrollToEnd.mockClear();

      // The late height must not drag them to the end behind their back.
      await fireEvent(list, "contentSizeChange", 390, 2400);
      expect(scrollToEnd).not.toHaveBeenCalled();
    } finally {
      scrollToEnd.mockRestore();
    }
  });
});
