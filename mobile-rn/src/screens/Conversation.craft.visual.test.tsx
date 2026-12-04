import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { render, within } from "@testing-library/react-native";
import {
  StyleSheet,
  useColorScheme,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import type {
  ChatItem,
  ProgressItem,
  ToolStep,
  Turn,
} from "../../../ui/src/components/chat/transcriptProjection";
import type { ProvidersView } from "../providers/providersModel";
import type { ThreadState } from "../thread/threadModel";
import { palette } from "../theme/tokens";
import { t } from "../i18n";
import ConversationView from "./ConversationView";

jest.mock("react-native/Libraries/Utilities/useColorScheme", () => ({
  __esModule: true,
  default: jest.fn(),
}));

const systemScheme = jest.mocked(useColorScheme) as jest.MockedFunction<
  () => ReturnType<typeof useColorScheme> | undefined
>;

const TASK_ID = "task-craft";

/** A settled usage read; the header only needs the prop to draw its entry. */
const USAGE: ProvidersView = {
  status: "empty",
  days: 30,
  providers: [],
  usage: [],
};

const userTurn = (text: string): Turn => ({
  kind: "user",
  item: { kind: "message", key: `user-${text}`, speaker: "you", text },
});
const message = (key: string, text: string): ChatItem => ({
  kind: "message",
  key,
  speaker: "kin",
  text,
});
const agentTurn = (...items: ChatItem[]): Turn => ({
  kind: "agent",
  speaker: "kin",
  items,
});
const toolStep = (overrides: Partial<ToolStep> = {}): ToolStep => ({
  kind: "tool",
  key: "call-1",
  speaker: "kin",
  name: "bash",
  summary: "checking the suite",
  status: "done",
  input: { command: "npm test" },
  output: "all green",
  ...overrides,
});
const toolCard = (key: string, steps: ToolStep[]): ProgressItem => ({
  kind: "progress",
  key,
  speaker: "kin",
  steps,
});

/** The flattened style a host node paints with. */
function styleOf(node: {
  props: { style?: unknown };
}): Record<string, unknown> {
  const flat = StyleSheet.flatten(node.props.style as StyleProp<ViewStyle>);
  return (flat ?? {}) as Record<string, unknown>;
}

function state(turns: Turn[], overrides: Partial<ThreadState> = {}): ThreadState {
  return {
    taskId: TASK_ID,
    title: "一轮对话",
    status: "ready",
    turns,
    running: false,
    sendQueue: [],
    banner: null,
    reason: null,
    ...overrides,
  };
}

type ViewProps = Partial<Parameters<typeof ConversationView>[0]>;

async function renderView(
  turns: Turn[],
  overrides: Partial<ThreadState> = {},
  extra: ViewProps = {},
) {
  return render(
    <ConversationView
      onBack={jest.fn()}
      state={state(turns, overrides)}
      t={t}
      {...extra}
    />,
  );
}

describe("KIN-MOBILE-002 R4b craft — the reading surface's signed type and row surface", () => {
  beforeEach(() => {
    systemScheme.mockReset();
    systemScheme.mockReturnValue("light");
  });

  it("KIN-MOBILE-002 R4b craft: the header is the approved circular back, title block and token pill", async () => {
    const view = await renderView([
      userTurn("在吗"),
      agentTurn(message("m1", "在")),
    ], { running: true, tokensUsed: 1545 }, {
      usage: { state: USAGE, onSelectWindow: jest.fn() },
    });

    expect(styleOf(view.getByTestId("conversation:back"))).toMatchObject({
      backgroundColor: palette.light.fill,
      borderRadius: 22,
      minHeight: 44,
      minWidth: 44,
    });
    expect(view.getByTestId("conversation:back").props.accessibilityLabel).toBe(
      t("app.back"),
    );
    expect(styleOf(view.getByTestId("conversation:title"))).toMatchObject({
      fontSize: 17,
      fontWeight: "600",
    });
    expect(within(view.getByTestId("conversation:header-subtitle")).getByText(
      t("sessions.statusRunning"),
    )).toBeTruthy();
    expect(within(view.getByTestId("conversation:header-subtitle")).getByText(
      "Kin",
    )).toBeTruthy();
    expect(styleOf(view.getByTestId("conversation:usage"))).toMatchObject({
      backgroundColor: palette.light.fill,
      borderRadius: 18,
      minHeight: 44,
      minWidth: 44,
    });
    expect(styleOf(within(view.getByTestId("conversation:usage")).getByText(`${t("usage.title")} 1.5k`))).toMatchObject({
      fontSize: 13,
      fontWeight: "700",
    });
  });

  it("KIN-MOBILE-002 R4b craft: an answer paragraph reads at 16pt with the 1.45 line height", async () => {
    const view = await renderView([
      agentTurn(message("m1", "第一段。\n\n第二段。\n\n- 甲\n- 乙")),
    ]);

    // 16 × 1.45 = 23.2, painted as the integer 23 RN accepts.
    expect(styleOf(view.getByTestId("conversation:md:p:0"))).toMatchObject({
      fontSize: 16,
      lineHeight: 23,
    });
    const list = view.getByTestId("conversation:md:ul:2");
    expect(styleOf(within(list).getByText("甲"))).toMatchObject({
      fontSize: 16,
      lineHeight: 23,
    });
  });

  it("KIN-MOBILE-002 R4b craft: a collapsed tool group is the signed elevated row, not a bare line", async () => {
    const view = await renderView([
      agentTurn(
        toolCard("work", [
          toolStep({ key: "call-1" }),
          toolStep({ key: "call-2", summary: "running the suite" }),
        ]),
      ),
    ]);

    const summary = view.getByTestId("conversation:tools:call-1");
    expect(styleOf(summary)).toMatchObject({
      backgroundColor: palette.light.fill,
      borderRadius: 12,
      paddingHorizontal: 12,
      minHeight: 44,
    });
    const label = `${t("chat.progress.toolCalls", { count: 2 })} · ${t("chat.progress.allCompleted")}`;
    expect(styleOf(within(summary).getByText(label)).fontSize).toBe(13);
  });

  it("KIN-MOBILE-002 R4b craft: the running footer is the frame's 13pt caption beside a 6pt dot", async () => {
    const view = await renderView(
      [userTurn("在吗"), agentTurn(message("a1", "在的。"))],
      { running: true, tokensUsed: 1545 },
    );

    const row = view.getByTestId("conversation:activity");
    expect(
      styleOf(
        within(row).getByText(
          t("chat.activityRunningTokens", { tokens: "1.5k" }),
        ),
      ),
    ).toMatchObject({ fontSize: 13, color: palette.light.blueInk });

    const dot = view.getByTestId("conversation:activity-dot", {
      includeHiddenElements: true,
    });
    expect(styleOf(dot)).toMatchObject({
      width: 6,
      height: 6,
      borderRadius: 3,
    });
  });
});
