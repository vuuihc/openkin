import { describe, expect, it, jest } from "@jest/globals";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";
import { createElement } from "react";
import type { Task, TaskEvent } from "../../../ui/src/api/contract";
import { t } from "../i18n";
import ConversationScreen from "../screens/ConversationScreen";
import ConversationView from "../screens/ConversationView";
import { ORIGIN, TOKEN, task as fixtureTask } from "../start/testSupport";
import { createThread, type ThreadState } from "../thread/threadModel";
import type { StreamRequest, StreamSource } from "../thread/stream";
import { canRetry, shouldResume, type AppStateLike, type AppStateStatus } from "./reconnect";

const TASK_ID = "task-1";
const ev = (seq: number, type = "message", payload: TaskEvent["payload"] = {}): TaskEvent =>
  ({ task_id: TASK_ID, event_epoch: 0, seq, ts: 1_000 + seq, type, payload });
const userMsg = (seq: number, content: string) =>
  ev(seq, "message", { speaker: "user", role: "user", content, visibility: { user: true, task: true } });
const agentMsg = (seq: number, content: string) =>
  ev(seq, "message", { speaker: "kin", content, visibility: { user: true, task: true } });
const frame = (value: TaskEvent) => `event: event\ndata: ${JSON.stringify({ kind: "event", data: value })}\n\n`;
const count = (haystack: string, needle: string) => haystack.split(needle).length - 1;
const task = (overrides: Partial<Task> = {}): Task => ({ ...fixtureTask(), ...overrides });

function routedFetch(route: (url: string) => { status?: number; body: unknown }): typeof fetch {
  return jest.fn(async (input: string) => {
    const { body, status = 200 } = route(input);
    return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
  }) as unknown as typeof fetch;
}

function fakeStream() {
  const opened: { afterSeq: number; url: string; push(chunk: string): void; end(): void }[] = [];
  let failing = false;
  const source: StreamSource = {
    async open(request: StreamRequest) {
      if (failing) throw new Error("unreachable");
      const pending: string[] = [];
      let waiting: ((r: IteratorResult<string>) => void) | null = null;
      let ended = false;
      const push = (chunk: string) => {
        if (waiting) { const resolve = waiting; waiting = null; resolve({ done: false, value: chunk }); }
        else pending.push(chunk);
      };
      const end = () => {
        ended = true;
        if (waiting) { const resolve = waiting; waiting = null; resolve({ done: true, value: undefined }); }
      };
      opened.push({ afterSeq: request.afterSeq, url: request.url, push, end });
      return {
        status: 200,
        chunks: {
          [Symbol.asyncIterator]: () => ({
            next: () =>
              pending.length > 0
                ? Promise.resolve({ done: false, value: pending.shift()! })
                : ended
                  ? Promise.resolve({ done: true, value: undefined })
                  : new Promise<IteratorResult<string>>((r) => { waiting = r; }),
          }),
        },
      };
    },
  };
  return { opened, failOpen: () => { failing = true; }, allowOpen: () => { failing = false; }, source };
}

function fakeAppState(initial: AppStateStatus) {
  const listeners = new Set<(status: AppStateStatus) => void>();
  let current = initial;
  let removed = 0;
  const port: AppStateLike = {
    get currentState() { return current; },
    addEventListener: (_type, listener) => {
      listeners.add(listener);
      return { remove: () => { removed += 1; listeners.delete(listener); } };
    },
  };
  return {
    port,
    emit: (status: AppStateStatus) => { current = status; for (const listener of [...listeners]) listener(status); },
    removals: () => removed,
  };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

const liveThread = (fetchImpl: typeof fetch, source: StreamSource) =>
  createThread({
    origin: ORIGIN,
    token: TOKEN,
    taskId: TASK_ID,
    fetchImpl,
    source,
    schedule: (run) => { queueMicrotask(run); return () => undefined; },
    backoff: { baseMs: 1, maxMs: 1, maxAttempts: 1 },
  });

describe("KIN-MOBILE-001 R7 reconnect", () => {
  it("KIN-MOBILE-001 R7: a foreground return reopens the stream from the last applied seq and appends only the new event", async () => {
    const fake = fakeStream();
    const model = liveThread(
      routedFetch((url) => (url.includes("/events") ? { body: url.includes("since_seq=") ? [] : [userMsg(1, "first question")] } : { body: task() })),
      fake.source,
    );
    await model.start();
    await settle();
    expect(fake.opened).toHaveLength(1);
    expect(fake.opened[0]!.afterSeq).toBe(1);

    fake.opened[0]!.push(frame(agentMsg(2, "first answer")));
    await settle();
    const before = model.getState().turns;
    expect(count(JSON.stringify(before), "first answer")).toBe(1);

    fake.failOpen();
    fake.opened[0]!.end();
    await settle();
    expect(model.getState().banner).toBe("unreachable");

    fake.allowOpen();
    await model.resume();
    await settle();
    expect(fake.opened).toHaveLength(2);
    expect(fake.opened[1]!.afterSeq).toBe(2);

    fake.opened[1]!.push(frame(userMsg(3, "next question")));
    await settle();
    const after = model.getState().turns;
    expect(after).toHaveLength(before.length + 1);
    expect(count(JSON.stringify(after), "first answer")).toBe(1);
    expect(count(JSON.stringify(after), "next question")).toBe(1);
    expect(model.getState().banner).toBeNull();
    model.close();
  });

  it("KIN-MOBILE-001 R7: a failed resume keeps the read content and the queued send", async () => {
    const fake = fakeStream();
    let reachable = true;
    const model = liveThread(
      routedFetch((url) =>
        !reachable
          ? { status: 500, body: {} }
          : url.includes("/events")
            ? { body: [userMsg(1, "do it"), ev(2, "task_started"), agentMsg(3, "working")] }
            : { body: task() },
      ),
      fake.source,
    );
    await model.start();
    await settle();
    expect(await model.send("keep this draft")).toEqual({ ok: true, queued: true });
    fake.failOpen();
    fake.opened[0]!.end();
    await settle();
    expect(model.getState().banner).toBe("unreachable");
    const { turns: beforeTurns, sendQueue: beforeQueue } = model.getState();

    reachable = false;
    await model.resume();
    await settle();
    const state = model.getState();
    expect(state.turns).toBe(beforeTurns);
    expect(state.sendQueue).toBe(beforeQueue);
    expect(state.sendQueue).toEqual([{ id: expect.any(String), text: "keep this draft" }]);
    expect(state.banner).toBe("unreachable");
    expect(fake.opened).toHaveLength(1);
    model.close();
  });

  it("KIN-MOBILE-001 R7: healthy conversation is not reopened, and resume after close paints nothing", async () => {
    const fake = fakeStream();
    const model = liveThread(routedFetch((url) => (url.includes("/events") ? { body: [userMsg(1, "hello")] } : { body: task() })), fake.source);
    const painted: ThreadState[] = [];
    model.subscribe((next) => painted.push(next));
    await model.start();
    await settle();
    expect(fake.opened).toHaveLength(1);
    expect(painted.length).toBeGreaterThan(0);

    const healthy = model.getState();
    expect(await model.resume()).toBe(healthy);
    expect(model.getState()).toBe(healthy);
    expect(model.getState().banner).toBeNull();

    model.close();
    painted.length = 0;
    expect(await model.resume()).toBe(healthy);
    await settle();
    expect(painted).toEqual([]);
    expect(fake.opened).toHaveLength(1);
  });

  it("KIN-MOBILE-001 R7: the offline banner offers one retry that reopens the stream", async () => {
    const offline: ThreadState = {
      taskId: TASK_ID,
      title: "Morning planning",
      status: "ready",
      turns: [{ kind: "user", item: { kind: "message", key: "user-1", speaker: "you", text: "hello" } }],
      running: false,
      sendQueue: [],
      banner: "offline",
      reason: "unreachable",
    };
    const onReconnect = jest.fn();
    const down = await render(createElement(ConversationView, { onBack: () => undefined, onReconnect, state: offline, t }));
    expect(down.getByText(t("pairing.deviceOffline"))).toBeTruthy();
    expect(down.getByText(t("pairing.retry"))).toBeTruthy();
    await fireEvent.press(down.getByTestId("conversation:reconnect"));
    expect(onReconnect).toHaveBeenCalledTimes(1);
    await down.unmount();

    const up = await render(createElement(ConversationView, { onBack: () => undefined, onReconnect, state: { ...offline, banner: null, reason: null }, t }));
    expect(up.queryByTestId("conversation:reconnect")).toBeNull();
    await up.unmount();
  });

  it("KIN-MOBILE-001 R7: a foreground return on the conversation screen reopens the dead stream", async () => {
    const fake = fakeStream();
    const appState = fakeAppState("active");
    const fetchImpl = routedFetch((url) => {
      if (url.endsWith("/api/approvals?status=pending") || url.endsWith("/api/user-questions?status=pending")) return { body: [] };
      if (url.includes("/prompt")) return { status: 500, body: {} };
      if (url.includes("/events")) return { body: url.includes("since_seq=") ? [] : [userMsg(1, "hello")] };
      return { body: task({ status: "succeeded" }) };
    });

    const screen = await render(
      createElement(ConversationScreen, {
        appState: appState.port,
        fetchImpl,
        onBack: () => undefined,
        readSessionImpl: async () => ({ kind: "node" as const, origin: ORIGIN, token: TOKEN }),
        source: fake.source,
        taskId: TASK_ID,
      }),
    );
    await waitFor(() => expect(fake.opened).toHaveLength(1));
    await waitFor(() => expect(screen.getByText("hello")).toBeTruthy());
    await fireEvent.changeText(screen.getByTestId("conversation:composer"), "ping");
    await fireEvent.press(screen.getByTestId("conversation:send"));
    await waitFor(() => expect(screen.getByTestId("conversation:reconnect")).toBeTruthy());

    await act(async () => { appState.emit("background"); appState.emit("active"); });
    await waitFor(() => expect(fake.opened).toHaveLength(2));
    expect(fake.opened[1]!.afterSeq).toBe(1);
    await screen.unmount();
    expect(appState.removals()).toBe(1);
  });

  it.each([
    ["offline", "ready", true],
    ["unreachable", "ready", true],
    [null, "ready", false],
    ["resuming", "ready", false],
    ["offline", "error", false],
    ["resuming", "error", false],
  ] as const)("KIN-MOBILE-001 R7: canRetry(%s, %s) === %s", (banner, status, expected) => {
    expect(canRetry({ banner, status })).toBe(expected);
  });

  it.each([
    ["background", "active", true],
    ["inactive", "active", true],
    ["unknown", "active", true],
    ["active", "active", false],
    ["active", "background", false],
    ["active", "inactive", false],
    ["background", "inactive", false],
  ] as const)("KIN-MOBILE-001 R7: shouldResume(%s, %s) === %s", (prev, next, expected) => {
    expect(shouldResume(prev, next)).toBe(expected);
  });
});
