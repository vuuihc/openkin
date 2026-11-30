import { describe, expect, it, jest } from "@jest/globals";
import { render } from "@testing-library/react-native";
import type { Task, TaskEvent } from "../../../ui/src/api/contract";
import type {
  ApprovalEntry,
  ApprovalsState,
} from "../approvals/approvalsModel";
import { t } from "../i18n";
import { projectThread, type ThreadState } from "../thread/threadModel";
import type { ApprovalsScreenProps } from "./Approvals";
import ConversationView from "./ConversationView";

/**
 * KIN-MOBILE-001 §4 立刻看到 — a finished round says how it ended.
 *
 * The signed cell reads 「流结束时状态从「运行中」变为「已完成」」. Before this
 * suite the header dropped its one word when `running` turned false, so a
 * settled round looked like a conversation that never ran and a failed round
 * hid its failure. The turns are built by the real `projectThread` from the
 * events the model feeds it, and the settled states are the exact state
 * `threadModel` publishes when a `result`/`error` frame arrives
 * (`threadModel.ts:522-545`: turns reprojected, `running: false`).
 */

const TASK_ID = "task-turn-status";

type TaskStatus = Task["status"];

function task(status: TaskStatus): Pick<Task, "agent" | "model" | "status"> {
  return { agent: "kin", model: "model-x", status };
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

/** The ask that opens the round. */
function ask(): TaskEvent {
  return event(1, "message", {
    speaker: "user",
    role: "user",
    content: "run the tests",
    visibility: { user: true, task: true },
  });
}

/** The round's own start marker, so a bare Stop can close it. */
function started(): TaskEvent {
  return event(2, "task_started");
}

/** Text the agent is still streaming when the frame below arrives. */
function answer(): TaskEvent {
  return event(3, "message", {
    role: "assistant",
    speaker: "kin",
    partial: true,
    message_id: "m1",
    index: 0,
    content: [{ type: "text", text: "here is the first half" }],
  });
}

function result(isError: boolean): TaskEvent {
  return event(4, "result", { is_error: isError });
}

function errorFrame(message: string): TaskEvent {
  return event(4, "error", { message });
}

/**
 * The transcript a bare Stop leaves: a started round with a cut half-answer,
 * a process step, the adapter's cancel error and the failed result. The
 * projection is what writes `chat.stoppedNote` into the agent turn
 * (`ui/src/components/chat/transcriptProjection.ts:1334-1341`).
 */
function stoppedEvents(): TaskEvent[] {
  return [
    ask(),
    started(),
    answer(),
    event(4, "tool_use", {
      speaker: "kin",
      tool_use_id: "call-1",
      name: "bash",
      visibility: { user: true, task: true },
    }),
    event(5, "error", { message: "canceled" }),
    event(6, "result", { is_error: true }),
  ];
}

/** The state the model publishes for these events (tasks share one shape). */
function thread(
  events: TaskEvent[],
  status: TaskStatus,
  running: boolean,
): ThreadState {
  return {
    taskId: TASK_ID,
    title: "A conversation",
    status: "ready",
    turns: projectThread(events, task(status)),
    running,
    sendQueue: [],
    banner: null,
    reason: null,
  };
}

/** One pending card, already scoped to this task by the container. */
function pendingApprovals(): ApprovalsScreenProps {
  const entry: ApprovalEntry = {
    key: "approval:a1",
    kind: "approval",
    id: "a1",
    createdAt: 1,
    approval: {
      id: "a1",
      task_id: TASK_ID,
      kind: "tool_use",
      payload: { tool_name: "Bash", input: { command: "npm test" } },
      decision: "pending",
      created_at: 1,
    },
    phase: "idle",
    pending: true,
  };
  const state: ApprovalsState = {
    status: "ready",
    items: [entry],
    pendingCount: 1,
    online: true,
    revision: 1,
  };
  return {
    state,
    t,
    onApprove: jest.fn(),
    onDeny: jest.fn(),
    onAnswer: jest.fn(),
  };
}

function screen(state: ThreadState, approvals?: ApprovalsScreenProps) {
  return (
    <ConversationView
      onBack={jest.fn()}
      state={state}
      t={t}
      {...(approvals === undefined ? {} : { approvals })}
    />
  );
}

describe("KIN-MOBILE-001 §4 the header's settled round", () => {
  it("KIN-MOBILE-001 §4: a running round reads 运行中 in the header", async () => {
    const view = await render(
      screen(thread([ask(), started(), answer()], "running", true)),
    );

    expect(view.getByText(t("sessions.statusRunning"))).toBeTruthy();
    expect(view.queryByText(t("sessions.statusSucceeded"))).toBeNull();
  });

  it("KIN-MOBILE-001 §4: a settled round reads 已完成 and drops 运行中", async () => {
    const view = await render(
      screen(thread([ask(), started(), answer(), result(false)], "succeeded", false)),
    );

    expect(view.getByText(t("sessions.statusSucceeded"))).toBeTruthy();
    expect(view.queryByText(t("sessions.statusRunning"))).toBeNull();
  });

  it("KIN-MOBILE-001 §4: an error round reads 失败, not 已完成", async () => {
    const view = await render(
      screen(
        thread(
          [ask(), started(), answer(), errorFrame("boom"), result(true)],
          "failed",
          false,
        ),
      ),
    );

    expect(view.getByText(t("sessions.statusFailed"))).toBeTruthy();
    expect(view.queryByText(t("sessions.statusSucceeded"))).toBeNull();
  });

  it("KIN-MOBILE-001 §4: a stopped round reads neither 已完成 nor 失败", async () => {
    const view = await render(
      screen(thread(stoppedEvents(), "canceled", false)),
    );

    expect(view.getByText(t("chat.stoppedNote"))).toBeTruthy();
    expect(view.queryByText(t("sessions.statusSucceeded"))).toBeNull();
    expect(view.queryByText(t("sessions.statusFailed"))).toBeNull();
  });

  it("KIN-MOBILE-001 §4: an empty transcript shows no status", async () => {
    const view = await render(screen(thread([], "running", false)));

    expect(view.queryByText(t("sessions.statusRunning"))).toBeNull();
    expect(view.queryByText(t("sessions.statusSucceeded"))).toBeNull();
    expect(view.queryByText(t("sessions.statusFailed"))).toBeNull();
  });

  it("KIN-MOBILE-001 §4: a waiting approval does not read 已完成", async () => {
    const view = await render(
      screen(
        thread([ask(), started(), answer(), result(false)], "succeeded", false),
        pendingApprovals(),
      ),
    );

    expect(view.queryByText(t("sessions.statusSucceeded"))).toBeNull();
  });

  it("KIN-MOBILE-001 §4: a reopened conversation reads its last settled round as 已完成", async () => {
    const view = await render(
      screen(thread([ask(), started(), answer(), result(false)], "succeeded", false)),
    );

    expect(view.getByText(t("sessions.statusSucceeded"))).toBeTruthy();
  });
});
