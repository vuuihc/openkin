import { describe, expect, it, jest } from "@jest/globals";
import {
  act,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react-native";
import type { Approval, Task, TaskEvent } from "../../../ui/src/api/contract";
import type { Session } from "../auth/tokenStore";
import { t } from "../i18n";
import type {
  StreamConnection,
  StreamRequest,
  StreamSource,
} from "../thread/stream";
import ConversationScreen from "./ConversationScreen";

/**
 * KIN-MOBILE-001 §6 慢 / 空 / 失败 / 断线 — the approvals card on a dead node.
 *
 * The signed cell is 「断线：禁用提交并说明，已读的审批不消失」
 * (docs/product/stories/KIN-MOBILE-001.md §6). The model and the card already
 * carry both halves — `ApprovalsState.online`, `entryActionable`, the dimmed
 * buttons and the `pairing.unreachable` banner — but nothing in production
 * ever told the approvals model the node was unreachable, so `online` stayed
 * `true` for the life of every conversation. These cases drive the real screen
 * through the same seams the R5/R7 suites use: the conversation's own offline
 * truth (`ThreadState.banner`) is the one fact the card must follow.
 *
 * The mapping the production wiring pins: only `"offline"` disables. A
 * `"resuming"` banner stays actionable, because the retry is already in flight
 * and the node may answer; a decision that still fails takes the card's own
 * failure path. `null` is online.
 */

const TASK_ID = "task-1";
const APPROVAL_ID = "a1";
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

/** The one pending permission the conversation is blocked on. */
function approval(decision: Approval["decision"] = "pending"): Approval {
  return {
    id: APPROVAL_ID,
    task_id: TASK_ID,
    kind: "tool_use",
    payload: { tool_name: "Bash", input: { command: "npm test --workspace api" } },
    decision,
    created_at: 2,
  };
}

const CARD = `card:approval:${APPROVAL_ID}`;
const APPROVE = `approve:${APPROVAL_ID}`;
const DENY = `deny:${APPROVAL_ID}`;
const DECISION_PATH = `/api/approvals/${APPROVAL_ID}/decision`;

function ok(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

type Reply = { status?: number; body: unknown };
type Call = { url: string; init: RequestInit };

/** Records every request and answers through the test's own router. */
function routedFetch(route: (url: string) => Reply | Promise<Reply>): {
  fetchImpl: typeof fetch;
  calls: Call[];
} {
  const calls: Call[] = [];
  const impl = jest.fn(async (input: string, init?: RequestInit) => {
    calls.push({ url: input, init: init ?? {} });
    const reply = await route(input);
    return ok(reply.body, reply.status ?? 200);
  });
  return { fetchImpl: impl as unknown as typeof fetch, calls };
}

/** The decision POSTs this run actually sent. */
function decisionPosts(calls: Call[]): Call[] {
  return calls.filter(
    (call) =>
      call.url.endsWith(DECISION_PATH) &&
      (call.init.method ?? "GET").toUpperCase() === "POST",
  );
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
 * is the reconnect the person starts with the band's one retry.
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

/** Every fixture answers the screen's reads; one approval is pending. */
function route(url: string, catchUp: Promise<Reply>): Reply | Promise<Reply> {
  if (url.endsWith("/api/approvals?status=pending")) return { body: [approval()] };
  if (url.endsWith(DECISION_PATH)) {
    return { body: approval("approved") };
  }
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
  networkProbe?: () => Promise<{ isConnected: boolean }>,
): Promise<Screen> {
  return render(
    <ConversationScreen
      fetchImpl={fetchImpl}
      networkProbe={networkProbe}
      onBack={jest.fn()}
      readSessionImpl={storedSession}
      source={stream.source}
      taskId={TASK_ID}
    />,
  );
}

/** Wait for the pending card to be drawn, then for its read to settle. */
async function waitForCard(screen: Screen): Promise<void> {
  await waitFor(() => expect(screen.getByTestId(CARD)).toBeTruthy());
}

/**
 * Reach the offline banner the way a person does: a send the node cannot take.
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

describe("KIN-MOBILE-001 R5 approvals offline", () => {
  it("KIN-MOBILE-001 R5: an offline stream disables the approval card and keeps its reason on screen", async () => {
    const catchUp = deferredReply();
    const stream = heldStream();
    const { fetchImpl } = routedFetch((url) => route(url, catchUp.promise));
    const screen = await renderScreen(fetchImpl, stream);
    await waitForCard(screen);

    // Before the node dies the card is live: the press is the person's.
    expect(
      screen.getByTestId(APPROVE).props.accessibilityState.disabled,
    ).toBe(false);

    await goOffline(screen);

    // Both decisions are closed at once ...
    const dock = screen.getByTestId("conversation:approvalDock");
    expect(
      within(dock).getByTestId(APPROVE).props.accessibilityState.disabled,
    ).toBe(true);
    expect(
      within(dock).getByTestId(DENY).props.accessibilityState.disabled,
    ).toBe(true);
    // ... and the card says why, in the catalogue's one sentence, as an alert.
    const reason = within(dock).getByText(t("pairing.unreachable"));
    expect(reason.props.accessibilityRole).toBe("alert");
  });

  it("R-rn-offline-cause: an unreachable banner also disables the approval card", async () => {
    const catchUp = deferredReply();
    const stream = heldStream();
    // The refused prompt is a 500: the node answered, so the transport keeps
    // 网络不可达 without asking the phone's probe.
    const { fetchImpl } = routedFetch((url) => route(url, catchUp.promise));
    const screen = await renderScreen(fetchImpl, stream);
    await waitForCard(screen);

    await goOffline(screen);

    // The conversation names the node — the banner and the failed send's line
    // both draw it — and the card that blocks the next turn is closed by the
    // same fact (KIN-MOBILE-001 §6 断线).
    expect(
      screen.getAllByText(t("pairing.nodeUnreachable")).length,
    ).toBeGreaterThan(0);
    const dock = screen.getByTestId("conversation:approvalDock");
    expect(
      within(dock).getByTestId(APPROVE).props.accessibilityState.disabled,
    ).toBe(true);
    expect(
      within(dock).getByTestId(DENY).props.accessibilityState.disabled,
    ).toBe(true);
  });

  it("KIN-MOBILE-001 R5: an offline press sends no decision and keeps the card pending", async () => {
    const catchUp = deferredReply();
    const stream = heldStream();
    const { fetchImpl, calls } = routedFetch((url) => route(url, catchUp.promise));
    const screen = await renderScreen(fetchImpl, stream);
    await waitForCard(screen);
    await goOffline(screen);

    const dock = screen.getByTestId("conversation:approvalDock");
    await fireEvent.press(within(dock).getByTestId(APPROVE));

    // A disabled control posts nothing: no decision reached the wire.
    expect(decisionPosts(calls)).toHaveLength(0);
    // And the card still asks; a press that did nothing must not look handled.
    expect(within(dock).getByText(t("approval.cardTitle"))).toBeTruthy();
    expect(within(dock).getByTestId(APPROVE).props.accessibilityState.disabled).toBe(
      true,
    );
  });

  it("KIN-MOBILE-001 R5: a recovered stream re-enables the same card without a reload", async () => {
    const catchUp = deferredReply();
    const stream = heldStream();
    const { fetchImpl, calls } = routedFetch((url) => route(url, catchUp.promise));
    const screen = await renderScreen(fetchImpl, stream);
    await waitForCard(screen);
    await goOffline(screen);

    // Dead first: the same card this case recovers is closed on the wire.
    expect(
      within(screen.getByTestId("conversation:approvalDock")).getByTestId(APPROVE)
        .props.accessibilityState.disabled,
    ).toBe(true);

    // The person takes the band's one retry; the stream open hangs and the
    // durable catch-up is the only answer that can settle the reconnect.
    stream.holdOpen();
    await fireEvent.press(screen.getByTestId("conversation:reconnect"));
    await waitFor(() =>
      expect(screen.getByTestId("conversation:reconnect-band")).toBeTruthy(),
    );
    await act(async () => {
      catchUp.resolve({ body: [] });
    });
    await waitFor(() =>
      expect(screen.queryByTestId("conversation:reconnect-band")).toBeNull(),
    );

    // The same card, with no reload, is the person's again — and one press is
    // exactly one decision on the wire.
    const dock = screen.getByTestId("conversation:approvalDock");
    const approve = within(dock).getByTestId(APPROVE);
    expect(approve.props.accessibilityState.disabled).toBe(false);
    await fireEvent.press(approve);
    await waitFor(() => expect(decisionPosts(calls)).toHaveLength(1));
  });

  it("KIN-MOBILE-001 R5: a resuming stream keeps the card actionable", async () => {
    const catchUp = deferredReply();
    const stream = heldStream();
    const { fetchImpl } = routedFetch((url) => route(url, catchUp.promise));
    const screen = await renderScreen(fetchImpl, stream);
    await waitForCard(screen);
    await goOffline(screen);

    // Dead first: the retry below is what turns this closed card back on.
    expect(
      within(screen.getByTestId("conversation:approvalDock")).getByTestId(APPROVE)
        .props.accessibilityState.disabled,
    ).toBe(true);

    stream.holdOpen();
    await fireEvent.press(screen.getByTestId("conversation:reconnect"));
    await waitFor(() =>
      expect(screen.getByTestId("conversation:reconnect-band")).toBeTruthy(),
    );

    // A resume in flight may yet answer: the retry is already the recovery, so
    // the card stays open and a decision that still fails takes its own path.
    const dock = screen.getByTestId("conversation:approvalDock");
    expect(
      within(dock).getByTestId(APPROVE).props.accessibilityState.disabled,
    ).toBe(false);
    expect(
      within(dock).getByTestId(DENY).props.accessibilityState.disabled,
    ).toBe(false);
    // The offline sentence is gone from the card; the conversation's pending
    // line owns the wait.
    expect(within(dock).queryByText(t("pairing.unreachable"))).toBeNull();
  });

  it("R-rn-offline-cause: an offline phone's dock names the device, not the node", async () => {
    const catchUp = deferredReply();
    const stream = heldStream();
    // A thrown fetch is a network-layer failure, so the phone's own probe is
    // what names the cause — and it says the radio is off.
    const { fetchImpl } = routedFetch((url) => {
      if (url.endsWith(`/api/tasks/${TASK_ID}/prompt`)) {
        throw new TypeError("Network request failed");
      }
      return route(url, catchUp.promise);
    });
    const screen = await renderScreen(fetchImpl, stream, async () => ({
      isConnected: false,
    }));
    await waitForCard(screen);

    await fireEvent.changeText(
      screen.getByTestId("conversation:composer"),
      "keep this draft",
    );
    await fireEvent.press(screen.getByTestId("conversation:send"));
    await waitFor(() =>
      expect(screen.getByTestId("conversation:reconnect")).toBeTruthy(),
    );

    // The card that blocks the next turn follows the thread's own cause: the
    // dock tells the reader to restore the network, not to wake the node.
    const dock = screen.getByTestId("conversation:approvalDock");
    expect(within(dock).getByText(t("pairing.deviceOffline"))).toBeTruthy();
    expect(within(dock).queryByText(t("pairing.unreachable"))).toBeNull();
  });

  it("KIN-MOBILE-001 R5: a card read before the stream died stays on screen while offline", async () => {
    const catchUp = deferredReply();
    const stream = heldStream();
    const { fetchImpl } = routedFetch((url) => route(url, catchUp.promise));
    const screen = await renderScreen(fetchImpl, stream);
    await waitForCard(screen);

    await goOffline(screen);

    // 已读的审批不消失: the disconnect disables the decision, it does not
    // erase the record the person has already seen.
    const dock = screen.getByTestId("conversation:approvalDock");
    expect(within(dock).getByTestId(CARD)).toBeTruthy();
    expect(within(dock).getByText("npm test --workspace api")).toBeTruthy();
  });
});
