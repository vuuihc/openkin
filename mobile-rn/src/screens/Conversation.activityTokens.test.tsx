import { describe, expect, it, jest } from "@jest/globals";
import { render } from "@testing-library/react-native";
import type { Turn } from "../../../ui/src/components/chat/transcriptProjection";
import type { ThreadState } from "../thread/threadModel";
import { t } from "../i18n";
import ConversationView, { shouldShowActivity } from "./ConversationView";

/**
 * KIN-MOBILE-002 §3 慢 — the running round's activity line.
 *
 * The signed slow cell reads 流式时脊为蓝、活动行「运行中 · 已用 N Token」. The
 * thinking row owns the silence before the first token; once content exists
 * the activity line is the next cue, so the two never share a moment
 * (TASTE 15). The count is the task row's cumulative total from the daemon;
 * without one the line stays away and the header's 「运行中」 is the cue.
 */

const TASK_ID = "task-activity";

type ViewProps = Partial<Parameters<typeof ConversationView>[0]>;

function state(turns: Turn[], overrides: Partial<ThreadState> = {}): ThreadState {
  return {
    taskId: TASK_ID,
    title: "A conversation",
    status: "ready",
    turns,
    running: false,
    sendQueue: [],
    banner: null,
    reason: null,
    ...overrides,
  };
}

function userTurn(text: string): Turn {
  return {
    kind: "user",
    item: { kind: "message", key: `user-${text}`, speaker: "user", text },
  };
}

function answerTurn(text: string): Turn {
  return {
    kind: "agent",
    speaker: "kin",
    items: [{ kind: "message", key: `answer-${text}`, speaker: "kin", text }],
  };
}

const onBack = jest.fn();

function element(turns: Turn[], extra: ViewProps = {}) {
  return <ConversationView onBack={onBack} state={state(turns)} t={t} {...extra} />;
}

async function renderView(turns: Turn[], extra: ViewProps = {}) {
  return render(element(turns, extra));
}

describe("KIN-MOBILE-002 §3 慢 the activity token line", () => {
  it("KIN-MOBILE-002 §3 慢: a running round with content draws 运行中 · 已用 N Token", async () => {
    const turns = [userTurn("在吗"), answerTurn("在的，我看一下。")];
    const view = await renderView(turns, {
      state: state(turns, { running: true, tokensUsed: 1234 }),
    });

    // The shared formatter (ui/src/lib/usage.ts) owns the number's spelling:
    // 1234 tokens is "1.2k", and the row carries the signed sentence.
    expect(
      view.getByText(t("chat.activityRunningTokens", { tokens: "1.2k" })),
    ).toBeTruthy();
    expect(view.getByTestId("conversation:activity")).toBeTruthy();
  });

  it("KIN-MOBILE-002 §3 慢: the activity row and the thinking row never share a moment", async () => {
    const silent = [userTurn("在吗")];
    const first = await renderView(silent, {
      state: state(silent, { running: true, tokensUsed: 1545 }),
    });
    expect(first.getByTestId("conversation:thinking")).toBeTruthy();
    expect(first.queryByTestId("conversation:activity")).toBeNull();

    const spoken = [userTurn("在吗"), answerTurn("在的。")];
    const second = await renderView(spoken, {
      state: state(spoken, { running: true, tokensUsed: 1545 }),
    });
    expect(second.getByTestId("conversation:activity")).toBeTruthy();
    expect(second.queryByTestId("conversation:thinking")).toBeNull();

    // The footer checks the thinking row first, so the exclusion inside the
    // predicate is invisible to the rendered tree; pin it directly.
    expect(
      shouldShowActivity(state(silent, { running: true, tokensUsed: 1545 }), true),
    ).toBe(false);
    expect(
      shouldShowActivity(state(spoken, { running: true, tokensUsed: 1545 }), false),
    ).toBe(true);
  });

  it("KIN-MOBILE-002 §3 慢: a settled round draws no activity row", async () => {
    const turns = [userTurn("在吗"), answerTurn("在的。")];
    const view = await renderView(turns, {
      state: state(turns, { running: false, tokensUsed: 1545 }),
    });

    expect(view.getByText("在的。")).toBeTruthy();
    expect(view.queryByTestId("conversation:activity")).toBeNull();
  });

  it("KIN-MOBILE-002 §3 慢: without a token count the line stays away", async () => {
    const turns = [userTurn("在吗"), answerTurn("在的。")];
    const view = await renderView(turns, {
      state: state(turns, { running: true }),
    });

    expect(view.queryByTestId("conversation:activity")).toBeNull();
  });

  it("KIN-MOBILE-002 §3 慢: the activity row is a polite status, not a control", async () => {
    const turns = [userTurn("在吗"), answerTurn("在的。")];
    const view = await renderView(turns, {
      state: state(turns, { running: true, tokensUsed: 1545 }),
    });

    const row = view.getByTestId("conversation:activity");
    expect(row.props.accessibilityLiveRegion).toBe("polite");
    expect(row.props.accessibilityRole).toBeUndefined();
    expect(row.props.onPress).toBeUndefined();
    // The dot is decoration beside the spoken sentence, never read alone.
    // It is hidden from accessibility trees, so the query must ask for it.
    expect(
      view.getByTestId("conversation:activity-dot", {
        includeHiddenElements: true,
      }).props.accessibilityElementsHidden,
    ).toBe(true);
  });
});
