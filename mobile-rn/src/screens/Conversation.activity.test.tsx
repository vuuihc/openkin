import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import type { Task, TaskEvent } from "../../../ui/src/api/contract";
import type { Session } from "../auth/tokenStore";
import type { StreamSource } from "../thread/stream";
import ConversationScreen from "./ConversationScreen";

const TASK_ID = "task-1";
const ORIGIN = "https://kin.example.com";
const TOKEN = "test-token";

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
  event(2, "task_started"),
  event(3, "message", {
    speaker: "kin",
    content: "all green",
    visibility: { user: true, task: true },
  }),
  event(4, "result", { is_error: false }),
];

function ok(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

type Reply = { status?: number; body: unknown };
type Router = (url: string, init?: RequestInit) => Reply | Promise<Reply>;

function routedFetch(route: Router): typeof fetch {
  return jest.fn(async (input: string, init?: RequestInit) => {
    const reply = await route(input, init);
    return ok(reply.body, reply.status ?? 200);
  }) as unknown as typeof fetch;
}

/** The node-wide pending lists are empty in every case. */
function noPending(url: string): Reply | undefined {
  if (url.endsWith("/api/approvals?status=pending")) return { body: [] };
  if (url.endsWith("/api/user-questions?status=pending")) return { body: [] };
  return undefined;
}

function storedSession(): Promise<Session | null> {
  return Promise.resolve({ kind: "node", origin: ORIGIN, token: TOKEN });
}

function silentSource(): StreamSource {
  return {
    async open() {
      return {
        status: 200,
        chunks: (async function* never(): AsyncGenerator<string> {
          await new Promise<void>(() => undefined);
        })(),
      };
    },
  };
}

function controlledSource(): {
  source: StreamSource;
  opens: () => number;
  push: (chunk: string) => void;
} {
  const queue: string[] = [];
  let wake: (() => void) | null = null;
  let opens = 0;
  const chunks = (async function* feed(): AsyncGenerator<string> {
    for (;;) {
      if (queue.length === 0) {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
        continue;
      }
      const next = queue.shift();
      if (next !== undefined) yield next;
    }
  })();
  return {
    source: {
      async open() {
        opens += 1;
        return { status: 200, chunks };
      },
    },
    opens: () => opens,
    push(chunk) {
      queue.push(chunk);
      const resume = wake;
      wake = null;
      resume?.();
    },
  };
}

async function renderConversation(
  props: Partial<Parameters<typeof ConversationScreen>[0]> = {},
) {
  return render(
    <ConversationScreen
      onBack={jest.fn()}
      readSessionImpl={storedSession}
      source={silentSource()}
      taskId={TASK_ID}
      {...props}
    />,
  );
}

/** A terminal read; after `accepted`, the task row reports a running round. */
function liveFetch(accepted: () => boolean): typeof fetch {
  return routedFetch((url) => {
    const pending = noPending(url);
    if (pending) return pending;
    if (url.endsWith(`/api/tasks/${TASK_ID}/prompt`)) {
      return { body: task({ status: "running" }) };
    }
    if (url.endsWith("/events")) return { body: HISTORY };
    return { body: task({ status: accepted() ? "running" : "succeeded" }) };
  });
}

/** Send one prompt from the real composer and wait for the POST to land. */
async function send(
  screen: Awaited<ReturnType<typeof renderConversation>>,
  text: string,
): Promise<void> {
  await fireEvent.changeText(
    screen.getByTestId("conversation:composer"),
    text,
  );
  await fireEvent.press(screen.getByTestId("conversation:send"));
}

describe("KIN-MOBILE-001: the conversation tells the split list when a run starts or ends", () => {
  it("KIN-MOBILE-001 §4: a send that starts a run tells the list once", async () => {
    let accepted = false;
    const onRunChanged = jest.fn();
    const screen = await renderConversation({
      fetchImpl: liveFetch(() => accepted),
      onRunChanged,
    });
    await waitFor(() => expect(screen.getByText("all green")).toBeTruthy());
    // The first settled read is the baseline the list's own load covers.
    expect(onRunChanged).not.toHaveBeenCalled();

    accepted = true;
    await send(screen, "keep going");

    await waitFor(() => expect(onRunChanged).toHaveBeenCalledTimes(1));
    expect(onRunChanged).toHaveBeenCalledTimes(1);
  });

  it("KIN-MOBILE-001 §2: streamed items that leave running unchanged do not tell the list again", async () => {
    let accepted = false;
    const live = controlledSource();
    const onRunChanged = jest.fn();
    const screen = await renderConversation({
      fetchImpl: liveFetch(() => accepted),
      onRunChanged,
      source: live.source,
    });
    await waitFor(() => expect(screen.getByText("all green")).toBeTruthy());
    await waitFor(() => expect(live.opens()).toBe(1));

    accepted = true;
    await send(screen, "keep going");
    await waitFor(() => expect(onRunChanged).toHaveBeenCalledTimes(1));

    const chunk = event(5, "message", {
      speaker: "kin",
      content: "still working",
      visibility: { user: true, task: true },
    });
    await act(async () => {
      live.push(
        `event: event\ndata: ${JSON.stringify({ kind: "event", data: chunk })}\n\n`,
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => expect(screen.getByText("still working")).toBeTruthy());

    expect(onRunChanged).toHaveBeenCalledTimes(1);
  });

  it("KIN-MOBILE-001 §4: the round ending tells the list once more", async () => {
    let accepted = false;
    const live = controlledSource();
    const onRunChanged = jest.fn();
    const screen = await renderConversation({
      fetchImpl: liveFetch(() => accepted),
      onRunChanged,
      source: live.source,
    });
    await waitFor(() => expect(screen.getByText("all green")).toBeTruthy());
    await waitFor(() => expect(live.opens()).toBe(1));

    accepted = true;
    await send(screen, "keep going");
    await waitFor(() => expect(onRunChanged).toHaveBeenCalledTimes(1));

    const ended = event(5, "result", { is_error: false });
    await act(async () => {
      live.push(
        `event: event\ndata: ${JSON.stringify({ kind: "event", data: ended })}\n\n`,
      );
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    await waitFor(() => expect(onRunChanged).toHaveBeenCalledTimes(2));
  });

  it("KIN-MOBILE-001 §3: the first read does not tell the list", async () => {
    const onRunChanged = jest.fn();
    const screen = await renderConversation({
      fetchImpl: routedFetch((url) => {
        const pending = noPending(url);
        if (pending) return pending;
        return url.endsWith("/events")
          ? { body: HISTORY }
          : { body: task({ status: "running" }) };
      }),
      onRunChanged,
    });
    await waitFor(() => expect(screen.getByText("all green")).toBeTruthy());

    expect(onRunChanged).not.toHaveBeenCalled();
  });
});
