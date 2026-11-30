import { describe, expect, it, jest } from "@jest/globals";
import { render } from "@testing-library/react-native";
import type { Approval, Task, TaskEvent } from "../../../ui/src/api/contract";
import { t } from "../i18n";
import { projectThread, type ThreadState } from "../thread/threadModel";
import ConversationView from "./ConversationView";

/**
 * KIN-MOBILE-001 §6 离开再回来 — the line that asked reads its answer.
 *
 * Once a decision lands, the pending list stops listing the ask and the phone
 * used to leave 「需要你的审批 ↓」 in the transcript forever. The decided set
 * now comes from the events (proven in `threadModel.decidedApproval.test.ts`);
 * this suite is the surface: the same meta line the shared projection built
 * speaks the card's own settled title instead of the waiting sentence, and a
 * card that still waits keeps the waiting sentence.
 *
 * The turns are built by the real `projectThread`, so the line under test is
 * the production one, not a hand-written lookalike.
 */

const TASK_ID = "task-1";

function task(): Task {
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

/** A decided state; the appeal of a waiting row is `pending`, not an answer. */
type Decision = Exclude<Approval["decision"], "pending">;

/** The ask as the transcript carries it: a request line and its decision. */
function history(decision: Decision | null): TaskEvent[] {
  return [
    event(1, "message", {
      speaker: "user",
      role: "user",
      content: "run the tests",
      visibility: { user: true, task: true },
    }),
    event(2, "approval_requested", {
      approval_id: "ap-1",
      kind: "tool_use",
      payload: { tool_name: "Bash", input: { command: "npm test" } },
    }),
    ...(decision === null
      ? []
      : [
          event(3, "approval_decided", {
            approval_id: "ap-1",
            decision,
            decided_at: 2_000,
          }),
        ]),
  ];
}

function approval(decision: Decision): Approval {
  return {
    id: "ap-1",
    task_id: TASK_ID,
    kind: "tool_use",
    payload: { tool_name: "Bash", input: { command: "npm test" } },
    decision,
    created_at: 1_000,
    decided_at: 2_000,
  };
}

function readyState(
  events: TaskEvent[],
  decided: Approval[] | undefined,
): ThreadState {
  return {
    taskId: TASK_ID,
    title: "A conversation",
    status: "ready",
    turns: projectThread(events, task()),
    running: false,
    sendQueue: [],
    banner: null,
    reason: null,
    ...(decided === undefined ? {} : { decidedApprovals: decided }),
  };
}

describe("KIN-MOBILE-001 §6 decided approval in the conversation", () => {
  it("KIN-MOBILE-001 §6: a decided approval reads as 已批准, not 需要你的审批", async () => {
    const screen = await render(
      <ConversationView
        onBack={jest.fn()}
        state={readyState(history("approved"), [approval("approved")])}
        t={t}
      />,
    );

    expect(screen.getByText(t("approval.approvedTitle"))).toBeTruthy();
    expect(screen.queryByText(t("chat.needsApproval"))).toBeNull();
  });

  it("KIN-MOBILE-001 §6: a denied approval reads as 已拒绝", async () => {
    const screen = await render(
      <ConversationView
        onBack={jest.fn()}
        state={readyState(history("denied"), [approval("denied")])}
        t={t}
      />,
    );

    expect(screen.getByText(t("approval.deniedTitle"))).toBeTruthy();
    expect(screen.queryByText(t("chat.needsApproval"))).toBeNull();
  });

  it("KIN-MOBILE-001 §6: an approval with no decision still says 需要你的审批", async () => {
    const screen = await render(
      <ConversationView
        onBack={jest.fn()}
        state={readyState(history(null), [])}
        t={t}
      />,
    );

    expect(screen.getByText(t("chat.needsApproval"))).toBeTruthy();
    expect(screen.queryByText(t("approval.approvedTitle"))).toBeNull();
  });
});
