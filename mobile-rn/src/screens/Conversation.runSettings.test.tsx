import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import {
  act,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react-native";
import { StyleSheet } from "react-native";
import { focusNode } from "../a11y/focus";
import type { Task, TaskEvent } from "../../../ui/src/api/contract";
import type { Session } from "../auth/tokenStore";
import { t } from "../i18n";
import { createDraftMemory, type DraftMemory } from "../thread/draftMemory";
import { createQueueMemory, type QueueMemory } from "../thread/queueMemory";
import {
  createRunSettingsMemory,
  type RunSettingsMemory,
} from "../thread/runSettings";
import type { StreamSource } from "../thread/stream";
import { sheetDevices, storedSession } from "../start/testSupport";
import ConversationScreen from "./ConversationScreen";

/**
 * KIN-CONTINUE-001 §5 — the open conversation's run settings: the footer names
 * the task's values, a pick rides the next prompt, a refusal keeps the words
 * and reverts the pick, a leave keeps it beside the draft, and a queued prompt
 * carries the pick made when it was written.
 */

const TASK_ID = "task-1";
const ORIGIN = "https://kin.example.com";
const TOKEN = "test-token";

function task(overrides: Partial<Task> = {}): Task {
  return {
    id: TASK_ID,
    title: "A conversation",
    agent: "claude",
    cwd: "/work",
    prompt: "hello",
    model: "opus",
    permission_mode: "default",
    status: "succeeded",
    tokens_in: 0,
    tokens_out: 0,
    created_at: 1,
    event_epoch: 0,
    executing_device_id: "dev-a",
    ...overrides,
  };
}

function event(
  seq: number,
  type = "message",
  payload: TaskEvent["payload"] = {},
): TaskEvent {
  return { task_id: TASK_ID, event_epoch: 0, seq, ts: 1_000 + seq, type, payload };
}

const WHO = { user: true, task: true };

function history(running = false): TaskEvent[] {
  const user = event(1, "message", {
    speaker: "user",
    role: "user",
    content: "run the tests",
    visibility: WHO,
  });
  if (running) {
    return [
      user,
      event(2, "task_started"),
      event(3, "message", {
        speaker: "kin",
        content: "working on it",
        visibility: WHO,
      }),
    ];
  }
  return [
    user,
    event(2, "message", { speaker: "kin", content: "all green", visibility: WHO }),
    event(3, "result", { is_error: false }),
  ];
}

function ok(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

type Reply = { status?: number; body: unknown };
type Router = (url: string, init?: RequestInit) => Reply | Promise<Reply>;
type Call = { url: string; init: RequestInit };

function recordingFetch(route: Router, calls: Call[] = []) {
  const impl = jest.fn(async (input: string, init?: RequestInit) => {
    calls.push({ url: input, init: init ?? {} });
    const reply = await route(input, init);
    return ok(reply.body, reply.status ?? 200);
  });
  return { fetchImpl: impl as unknown as typeof fetch, calls };
}

function noPending(url: string): Reply | undefined {
  return url.includes("?status=pending") ? { body: [] } : undefined;
}

/** An idle conversation, with an optional prompt answer (refusal, held POST). */
function idleRouter(
  overrides: {
    task?: () => Task;
    prompt?: (body: unknown) => Reply | Promise<Reply>;
  } = {},
): Router {
  const currentTask = overrides.task ?? (() => task());
  return (url, init) => {
    const pending = noPending(url);
    if (pending) return pending;
    if (url.endsWith(`/api/tasks/${TASK_ID}/prompt`)) {
      const body = JSON.parse(String(init?.body ?? "{}"));
      return overrides.prompt ? overrides.prompt(body) : { body: currentTask() };
    }
    if (url.endsWith("/events")) return { body: history() };
    return { body: currentTask() };
  };
}

const promptCalls = (calls: Call[]) =>
  calls.filter((c) => c.url.endsWith(`/api/tasks/${TASK_ID}/prompt`));

const bodyOf = (call: Call): unknown => JSON.parse(String(call.init.body));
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

type Memories = {
  draft?: DraftMemory;
  queue?: QueueMemory;
  runSettings?: RunSettingsMemory;
};

function freshMemories(): Memories {
  return {
    draft: createDraftMemory(),
    queue: createQueueMemory(),
    runSettings: createRunSettingsMemory(),
  };
}

function renderConversation(fetchImpl: typeof fetch, memories: Memories = {}) {
  return render(
    <ConversationScreen
      devices={sheetDevices()}
      draftMemory={memories.draft ?? createDraftMemory()}
      fetchImpl={fetchImpl}
      onBack={jest.fn()}
      queueMemory={memories.queue ?? createQueueMemory()}
      readSessionImpl={storedSession}
      runSettingsMemory={memories.runSettings ?? createRunSettingsMemory()}
      source={silentSource()}
      taskId={TASK_ID}
    />,
  );
}

jest.mock("../a11y/focus", () => ({ focusNode: jest.fn(() => true) }));

const focusMock = jest.mocked(focusNode);

/** The testID of the node each recorded focus call landed on. */
function focusedTestIDs(): unknown[] {
  return focusMock.mock.calls.map(([ref]) => {
    const current = (ref as { current?: { props?: Record<string, unknown> } })
      ?.current;
    return current?.props?.testID;
  });
}

type Screen = Awaited<ReturnType<typeof renderConversation>>;
async function openThreadSheet(screen: Screen) {
  await fireEvent.press(screen.getByTestId("conversation:run-settings"));
}

async function pickRow(
  screen: Screen,
  row: "agent" | "model" | "permission",
  id: string,
) {
  await fireEvent.press(screen.getByTestId(`thread-row-${row}`));
  await fireEvent.press(screen.getByTestId(`thread-option:${id}`));
}

async function send(screen: Screen, words: string) {
  await fireEvent.changeText(screen.getByTestId("conversation:composer"), words);
  await fireEvent.press(screen.getByTestId("conversation:send"));
}

function entry(screen: Screen) {
  return screen.getByTestId("conversation:run-settings");
}

const label = (agent: string, model: string, permission: string) =>
  [agent, model, permission].join(" · ");

async function openIdle(fetchImpl: typeof fetch, memories: Memories = {}) {
  const screen = await renderConversation(fetchImpl, memories);
  await waitFor(() => expect(screen.getByText("all green")).toBeTruthy());
  return screen;
}

describe("KIN-CONTINUE-001 §5 the conversation's run settings", () => {
  beforeEach(() => {
    focusMock.mockClear();
  });

  it("KIN-CONTINUE-001 §5 起点: the entry names the task's agent model and permission before the sheet opens", async () => {
    const { fetchImpl } = recordingFetch(idleRouter());
    const screen = await openIdle(fetchImpl);

    const shown = label("Claude Code", "opus", t("permission.default"));
    expect(entry(screen)).toHaveTextContent(shown);
    expect(entry(screen).props.accessibilityLabel).toBe(
      t("chat.runSettingsOpen", { value: shown }),
    );

    await openThreadSheet(screen);
    const rowText = (id: string, value: string) =>
      within(screen.getByTestId(id)).getByText(value);
    expect(rowText("thread-row-agent", "Claude Code")).toBeTruthy();
    expect(rowText("thread-row-model", "opus")).toBeTruthy();
    expect(rowText("thread-row-permission", t("permission.default"))).toBeTruthy();
  });

  it("KIN-CONTINUE-001 §5: a picked model rides the next prompt verbatim", async () => {
    const { fetchImpl, calls } = recordingFetch(idleRouter());
    const screen = await openIdle(fetchImpl);

    await openThreadSheet(screen);
    // The row's options are a second layer over a fixed-height body.
    const height = () =>
      StyleSheet.flatten(
        screen.getByTestId("thread-run-sheet-body").props.style,
      ).height as number;
    const closed = height();
    expect(typeof closed).toBe("number");
    expect(closed).toBeGreaterThan(0);
    await fireEvent.press(screen.getByTestId("thread-row-model"));
    expect(
      StyleSheet.flatten(
        screen.getByTestId("thread-run-layer").props.style,
      ).position,
    ).toBe("absolute");
    expect(height()).toBe(closed);
    await fireEvent.press(screen.getByTestId("thread-option:sonnet"));
    expect(screen.queryByTestId("thread-run-layer")).toBeNull();
    expect(entry(screen)).toHaveTextContent(
      label("Claude Code", "sonnet", t("permission.default")),
    );

    await send(screen, "try the smaller model");
    await waitFor(() => expect(promptCalls(calls)).toHaveLength(1));
    expect(bodyOf(promptCalls(calls)[0])).toEqual({
      prompt: "try the smaller model",
      model: "sonnet",
    });
  });

  it("KIN-CONTINUE-001 §5: a picked agent re-reads its own catalogue and the changed values travel", async () => {
    const { fetchImpl, calls } = recordingFetch(idleRouter());
    const screen = await openIdle(fetchImpl);

    await openThreadSheet(screen);
    await pickRow(screen, "agent", "codex");
    expect(entry(screen)).toHaveTextContent(
      label("Codex", "gpt-6.1-sol", t("permission.yolo")),
    );

    await send(screen, "hand this to codex");
    await waitFor(() => expect(promptCalls(calls)).toHaveLength(1));
    expect(bodyOf(promptCalls(calls)[0])).toEqual({
      prompt: "hand this to codex",
      agent: "codex",
      model: "gpt-6.1-sol",
      permission_mode: "yolo",
    });
  });

  it("KIN-CONTINUE-001 §5: a picked permission rides the next prompt as permission_mode", async () => {
    const { fetchImpl, calls } = recordingFetch(idleRouter());
    const screen = await openIdle(fetchImpl);

    await openThreadSheet(screen);
    await pickRow(screen, "permission", "accept_edits");
    expect(entry(screen)).toHaveTextContent(
      label("Claude Code", "opus", t("permission.acceptEdits")),
    );

    await send(screen, "edit the files");
    await waitFor(() => expect(promptCalls(calls)).toHaveLength(1));
    expect(bodyOf(promptCalls(calls)[0])).toEqual({
      prompt: "edit the files",
      permission_mode: "accept_edits",
    });
  });

  it("KIN-CONTINUE-001 §5: unchanged defaults attach nothing even when the row predates the model field", async () => {
    // A legacy row runs the agent's default (opus), which is what the sheet
    // shows; choosing that same displayed value changes nothing.
    const legacy = task({ model: undefined });
    const { fetchImpl, calls } = recordingFetch(
      idleRouter({ task: () => legacy, prompt: () => ({ body: legacy }) }),
    );
    const screen = await openIdle(fetchImpl);

    expect(entry(screen)).toHaveTextContent(
      label("Claude Code", "opus", t("permission.default")),
    );
    await openThreadSheet(screen);
    await pickRow(screen, "model", "opus");
    await send(screen, "same settings");
    await waitFor(() => expect(promptCalls(calls)).toHaveLength(1));
    expect(bodyOf(promptCalls(calls)[0])).toEqual({ prompt: "same settings" });
  });

  it("KIN-CONTINUE-001 §5 失败: a refused prompt keeps the words, says the node's reason and reverts the pick", async () => {
    const refusal = "this agent cannot run that model";
    const { fetchImpl, calls } = recordingFetch(
      idleRouter({ prompt: () => ({ status: 400, body: { error: refusal } }) }),
    );
    const screen = await openIdle(fetchImpl);

    await openThreadSheet(screen);
    await pickRow(screen, "model", "sonnet");
    await send(screen, "这条不能丢");
    await waitFor(() => expect(promptCalls(calls)).toHaveLength(1));

    await waitFor(() =>
      expect(screen.getByTestId("conversation:composer").props.value).toBe(
        "这条不能丢",
      ),
    );
    expect(screen.getByTestId("conversation:sendFailure")).toHaveTextContent(
      refusal,
    );
    // The pick did not apply: entry and sheet are the task's values again.
    expect(entry(screen)).toHaveTextContent(
      label("Claude Code", "opus", t("permission.default")),
    );
    expect(entry(screen)).not.toHaveTextContent(/sonnet/);
    await openThreadSheet(screen);
    expect(
      within(screen.getByTestId("thread-row-model")).getByText("opus"),
    ).toBeTruthy();
  });

  it("KIN-CONTINUE-001 §5 离开再回来: the pick stays with the draft across a remount", async () => {
    const memories = freshMemories();
    const { fetchImpl } = recordingFetch(idleRouter());
    const first = await openIdle(fetchImpl, memories);

    await openThreadSheet(first);
    await pickRow(first, "model", "sonnet");
    await fireEvent.changeText(
      first.getByTestId("conversation:composer"),
      "keep my words",
    );
    await first.unmount();
    expect(memories.runSettings?.read(TASK_ID)?.model).toBe("sonnet");

    const reopened = await openIdle(fetchImpl, memories);
    expect(entry(reopened)).toHaveTextContent(
      label("Claude Code", "sonnet", t("permission.default")),
    );
    expect(reopened.getByTestId("conversation:composer").props.value).toBe(
      "keep my words",
    );
  });

  it("KIN-CONTINUE-001 §5: a queued prompt posts the pick it was written with, even after a later pick", async () => {
    let ended = false;
    const { fetchImpl, calls } = recordingFetch((url) => {
      const pending = noPending(url);
      if (pending) return pending;
      if (url.includes(`/api/tasks/${TASK_ID}/prompt`)) return { body: task() };
      if (url.endsWith("/events")) return { body: history(!ended) };
      return { body: task({ status: ended ? "succeeded" : "running" }) };
    });
    const memories = freshMemories();

    const first = await renderConversation(fetchImpl, memories);
    await waitFor(() => expect(first.getByText("working on it")).toBeTruthy());
    await openThreadSheet(first);
    await pickRow(first, "model", "sonnet");
    await send(first, "first");
    await waitFor(() => expect(first.getByText("first")).toBeTruthy());

    // A later pick: the waiting row was already written with sonnet.
    await openThreadSheet(first);
    await pickRow(first, "model", "opus");
    await send(first, "second");
    await waitFor(() => expect(first.getByText("second")).toBeTruthy());
    expect(promptCalls(calls)).toHaveLength(0);
    await first.unmount();

    // The round ended while the route was gone; reopening flushes in order.
    ended = true;
    await openIdle(fetchImpl, memories);
    await waitFor(() => expect(promptCalls(calls)).toHaveLength(2));
    expect(bodyOf(promptCalls(calls)[0])).toEqual({
      prompt: "first",
      model: "sonnet",
    });
    expect(bodyOf(promptCalls(calls)[1])).toEqual({ prompt: "second" });
    expect(memories.queue?.read(TASK_ID)).toEqual([]);
  });

  it("KIN-CONTINUE-001 §5: a late refusal does not clear a pick made while the post was in flight", async () => {
    let releasePrompt!: (reply: Reply) => void;
    const held = new Promise<Reply>((resolve) => {
      releasePrompt = resolve;
    });
    const { fetchImpl, calls } = recordingFetch(
      idleRouter({ prompt: () => held }),
    );
    const memories = freshMemories();
    const screen = await openIdle(fetchImpl, memories);

    await openThreadSheet(screen);
    await pickRow(screen, "model", "sonnet");
    await send(screen, "still waiting");
    await waitFor(() => expect(promptCalls(calls)).toHaveLength(1));

    // The newer pick changes the permission the refused send never carried, so
    // an unconditional revert is visible rather than coinciding with baseline.
    await openThreadSheet(screen);
    await pickRow(screen, "permission", "accept_edits");
    const newer = label("Claude Code", "sonnet", t("permission.acceptEdits"));
    expect(entry(screen)).toHaveTextContent(newer);

    await act(async () => {
      releasePrompt({ status: 400, body: { error: "refused" } });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.getByTestId("conversation:composer").props.value).toBe(
      "still waiting",
    );
    expect(entry(screen)).toHaveTextContent(newer);
    expect(screen.getByTestId("conversation:sendFailure")).toHaveTextContent(
      "refused",
    );

    // The memory owes the newer pick to the next visit too.
    await screen.unmount();
    const reopened = await openIdle(fetchImpl, memories);
    expect(entry(reopened)).toHaveTextContent(newer);
  });

  it("KIN-CONTINUE-001 §5 失败: an offline send keeps the pick because the node never refused it", async () => {
    const { fetchImpl, calls } = recordingFetch(
      idleRouter({
        prompt: () => {
          throw new TypeError("Network request failed");
        },
      }),
    );
    const screen = await openIdle(fetchImpl);

    await openThreadSheet(screen);
    await pickRow(screen, "model", "sonnet");
    await send(screen, "offline words");
    await waitFor(() => expect(promptCalls(calls)).toHaveLength(1));

    // The POST never reached the node, so nothing refused the pick: the entry
    // and the memory still carry sonnet for the next prompt.
    await waitFor(() =>
      expect(screen.getByTestId("conversation:composer").props.value).toBe(
        "offline words",
      ),
    );
    expect(entry(screen)).toHaveTextContent(
      label("Claude Code", "sonnet", t("permission.default")),
    );
    expect(entry(screen)).not.toHaveTextContent(/opus/);
  });

  it("KIN-CONTINUE-001 §5: the sheet's × closes the model layer first, then the sheet returns focus to the entry", async () => {
    const { fetchImpl } = recordingFetch(idleRouter());
    const screen = await openIdle(fetchImpl);

    await openThreadSheet(screen);
    await fireEvent.press(screen.getByTestId("thread-row-model"));
    expect(screen.getByTestId("thread-run-layer")).toBeTruthy();

    // The first × dismisses the open layer only; the sheet stays.
    await fireEvent.press(screen.getByTestId("thread-run-close"));
    expect(screen.queryByTestId("thread-run-layer")).toBeNull();
    expect(screen.getByTestId("thread-run-sheet")).toBeTruthy();

    // The second × closes the sheet and puts the reader back on the entry.
    await fireEvent.press(screen.getByTestId("thread-run-close"));
    await waitFor(() => expect(screen.queryByTestId("thread-run-sheet")).toBeNull());
    await waitFor(() =>
      expect(focusedTestIDs()).toContain("conversation:run-settings"),
    );
  });

});
