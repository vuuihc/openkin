import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, within } from "@testing-library/react-native";
import {
  Platform,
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
import type { Approval } from "../../../ui/src/api/contract";
import type { ThreadState } from "../thread/threadModel";
import { palette } from "../theme/tokens";
import { t } from "../i18n";
import ConversationView from "./ConversationView";
import type { ApprovalsScreenProps } from "./Approvals";

/**
 * KIN-MOBILE-002 R4b — the reading surface's spine, bubble and inline
 * emphasis, drawn in the real conversation.
 *
 * The spine is the phone's signature (DESIGN.md "活动脊"): every agent turn
 * carries a 3pt left edge whose colour is the round's state. The person's own
 * message is a right-aligned blue bubble, and inline bold, italic, code and
 * link labels come from the console's shared inline parse.
 *
 * `useColorScheme` is mocked at the platform module the hook imports, as
 * `theme.test.ts` does. A case reads one scheme per render.
 */

jest.mock("react-native/Libraries/Utilities/useColorScheme", () => ({
  __esModule: true,
  default: jest.fn(),
}));

const systemScheme = jest.mocked(useColorScheme) as jest.MockedFunction<
  () => ReturnType<typeof useColorScheme> | undefined
>;

const TASK_ID = "task-visual";
const MONO = Platform.select({ ios: "Menlo", default: "monospace" });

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
/** The same turn from a named host agent (KIN-MOBILE-002 R4d). */
const agentTurnBy = (speaker: string, ...items: ChatItem[]): Turn => ({
  kind: "agent",
  speaker,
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

function pendingApprovals(): ApprovalsScreenProps {
  const approval = {
    id: "a1",
    task_id: TASK_ID,
    kind: "tool_use",
    payload: { tool_name: "Bash", input: { command: "npm test" } },
    decision: "pending",
    created_at: 1,
  } as Approval;
  return {
    state: {
      status: "ready",
      items: [
        { key: "a1", kind: "approval", id: "a1", createdAt: 1, approval, phase: "idle", pending: true },
      ],
      pendingCount: 1,
      online: true,
      revision: 1,
    },
    t,
    onApprove: jest.fn(),
    onDeny: jest.fn(),
    onAnswer: jest.fn(),
  };
}
/** The flattened style a host node paints with. */
function styleOf(node: { props: { style?: unknown } }): Record<string, unknown> {
  const flat = StyleSheet.flatten(node.props.style as StyleProp<ViewStyle>);
  return (flat ?? {}) as Record<string, unknown>;
}

const onBack = jest.fn();

async function renderView(
  turns: Turn[],
  overrides: Partial<ThreadState> = {},
  approvals?: ApprovalsScreenProps,
) {
  return render(
    <ConversationView
      approvals={approvals}
      onBack={onBack}
      state={{
        taskId: TASK_ID,
        title: "一轮对话",
        status: "ready",
        turns,
        running: false,
        sendQueue: [],
        banner: null,
        reason: null,
        ...overrides,
      }}
      t={t}
    />,
  );
}

describe("KIN-MOBILE-002 R4b the reading surface", () => {
  beforeEach(() => {
    systemScheme.mockReset();
    systemScheme.mockReturnValue("light");
  });

  it("KIN-MOBILE-002 R4b: the person's message is a right-aligned bubble painted from the scheme", async () => {
    const light = await renderView([userTurn("把结论写成三条。")]);

    expect(styleOf(light.getByTestId("conversation:turn:0"))).toMatchObject({
      alignSelf: "flex-end",
      backgroundColor: palette.light.bubbleUser,
      borderRadius: 18,
      maxWidth: "82%",
      paddingHorizontal: 16,
      paddingVertical: 11,
    });
    const ink = styleOf(light.getByText("把结论写成三条。"));
    expect(ink.color).toBe(palette.light.onBrand);
    expect(ink.color).not.toBe(palette.light.text);

    // The same bubble under a dark phone reads the dark scheme's blue.
    systemScheme.mockReturnValue("dark");
    const dark = await renderView([userTurn("把结论写成三条。")]);
    expect(styleOf(dark.getByTestId("conversation:turn:0")).backgroundColor).toBe(
      palette.dark.bubbleUser,
    );
    expect(styleOf(dark.getByText("把结论写成三条。")).color).toBe(
      palette.dark.onBrand,
    );
  });

  it("KIN-MOBILE-002 R4b: every agent turn carries a 3pt spine and the running turn is blue", async () => {
    const view = await renderView(
      [
        userTurn("一"),
        agentTurn(message("a1", "第一轮答完了")),
        userTurn("二"),
        agentTurn(message("a2", "这一轮在做")),
      ],
      { running: true },
    );

    expect(styleOf(view.getByTestId("conversation:turn:1"))).toMatchObject({
      borderLeftColor: palette.light.green,
      borderLeftWidth: 3,
      paddingLeft: 8,
    });
    expect(styleOf(view.getByTestId("conversation:turn:3"))).toMatchObject({
      borderLeftColor: palette.light.blue,
      borderLeftWidth: 3,
      paddingLeft: 8,
    });
    // The person's turns are bubbles, not spines.
    expect(styleOf(view.getByTestId("conversation:turn:0")).borderLeftWidth).toBeUndefined();
    expect(styleOf(view.getByTestId("conversation:turn:2")).borderLeftWidth).toBeUndefined();
  });

  it("KIN-MOBILE-002 R4b: a finished turn's spine is green, a turn holding an error item is red", async () => {
    const view = await renderView([
      userTurn("一"),
      agentTurn(message("a1", "答完了")),
      userTurn("二"),
      agentTurn(message("a2", "做到一半"), {
        kind: "error",
        key: "e1",
        message: "命令失败",
      }),
    ]);

    expect(styleOf(view.getByTestId("conversation:turn:1")).borderLeftColor).toBe(
      palette.light.green,
    );
    expect(styleOf(view.getByTestId("conversation:turn:3")).borderLeftColor).toBe(
      palette.light.red,
    );
  });

  it("KIN-MOBILE-002 R4b: a newer ask leaves the old answer done, while its stopped note stays red", async () => {
    const waiting = await renderView(
      [
        userTurn("一"),
        agentTurn(message("a1", "上一轮答完了")),
        userTurn("二"),
      ],
      { running: true },
    );

    expect(
      styleOf(waiting.getByTestId("conversation:turn:1")).borderLeftColor,
    ).toBe(palette.light.green);

    const stopped = await renderView(
      [
        userTurn("一"),
        agentTurn(message("a2", "做到一半"), {
          kind: "meta",
          key: "stopped-1",
          label: t("chat.stoppedNote"),
        }),
        userTurn("二"),
      ],
      { running: true },
    );

    expect(
      styleOf(stopped.getByTestId("conversation:turn:1")).borderLeftColor,
    ).toBe(palette.light.red);
  });

  it("KIN-MOBILE-002 R4b: a pending approval turns the last agent turn's spine orange", async () => {
    const view = await renderView([agentTurn(message("m1", "这一步要你批准"))], {
      running: true,
    }, pendingApprovals());

    expect(styleOf(view.getByTestId("conversation:turn:0")).borderLeftColor).toBe(
      palette.light.orange,
    );
  });

  it("KIN-MOBILE-002 R4b: a standalone error or stopped note draws no spine", async () => {
    const view = await renderView([
      { kind: "standalone", item: { kind: "error", key: "e1", message: "读取失败" } },
      {
        kind: "standalone",
        item: { kind: "meta", key: "stopped-1", label: t("chat.stoppedNote") },
      },
    ]);

    for (const id of ["conversation:turn:0", "conversation:turn:1"]) {
      const style = styleOf(view.getByTestId(id));
      expect(style.borderLeftWidth).toBeUndefined();
      expect(style.paddingLeft).toBeUndefined();
    }
  });

  it("KIN-MOBILE-002 R4b: bold, italic and inline code inside a paragraph draw as emphasis, not markers", async () => {
    const view = await renderView([
      agentTurn(message("m1", "**结论** 是这个 *重点*，跑 `npm test`。")),
    ]);

    expect(styleOf(view.getByText("结论")).fontWeight).toBe("700");
    expect(styleOf(view.getByText("重点")).fontStyle).toBe("italic");
    expect(styleOf(view.getByText("npm test"))).toMatchObject({
      backgroundColor: palette.light.fillStrong,
      color: palette.light.blueInk,
      fontFamily: MONO,
    });
    // The source with its markers reaches no text node.
    expect(
      view.queryByText("**结论** 是这个 *重点*，跑 `npm test`。"),
    ).toBeNull();
  });
  it("KIN-MOBILE-002 R4b: inline emphasis works inside a bullet list item", async () => {
    const view = await renderView([
      agentTurn(message("m1", "- 第一 **重点** 项\n- 第二 `npm test` 项")),
    ]);

    expect(styleOf(view.getByText("重点")).fontWeight).toBe("700");
    expect(styleOf(view.getByText("npm test"))).toMatchObject({
      backgroundColor: palette.light.fillStrong,
      fontFamily: MONO,
    });
  });

  it("KIN-MOBILE-002 R4b: a fenced code block keeps its asterisks and backticks literal", async () => {
    const literal = "const a = `x`; // **not bold**";
    const view = await renderView([
      agentTurn(message("m1", ["看样例：", "```", literal, "```"].join("\n"))),
    ]);

    expect(styleOf(view.getByText(literal)).fontFamily).toBe(MONO);
    expect(styleOf(view.getByText(literal)).fontWeight).not.toBe("700");
    expect(view.getByTestId("conversation:md:code:1")).toBeTruthy();
  });

  it("KIN-MOBILE-002 R4b: an unmatched ** or backtick stays visible as typed", async () => {
    const typed = "未闭合 **粗体 与 孤立 `反引号";
    const view = await renderView([agentTurn(message("m1", typed))]);

    expect(view.getByText(typed)).toBeTruthy();
  });

  it("KIN-MOBILE-002 R4b: a link renders its label in link ink and is not a pressable", async () => {
    const view = await renderView([
      agentTurn(
        message("m1", "见 [文档](https://kin.test/doc) 与 [点我](javascript:alert)。"),
      ),
    ]);

    const label = view.getByText("文档");
    expect(styleOf(label)).toMatchObject({
      color: palette.light.blueInk,
      textDecorationLine: "underline",
    });
    expect(label.props.onPress).toBeUndefined();
    // No phase of the link is a control: KIN-MOBILE-001 stays as signed.
    expect(view.queryByRole("link")).toBeNull();
    // An unsafe href degrades to plain inline text: no nested run, no ink.
    expect(view.getByTestId("conversation:md:p:0").props.children).toEqual([
      "见 ",
      expect.anything(),
      " 与 ",
      "点我",
      "。",
    ]);
  });
});

describe("KIN-MOBILE-002 R4c tool row type", () => {
  beforeEach(() => {
    systemScheme.mockReset();
    systemScheme.mockReturnValue("light");
  });

  it.each(["light", "dark"] as const)(
    "KIN-MOBILE-001 a collapsed tool group is one borderless 44pt reading row in %s",
    async (scheme) => {
      systemScheme.mockReturnValue(scheme);
      const steps = Array.from({ length: 6 }, (_, index) =>
        toolStep({ key: `call-${index}` }),
      );
      const view = await renderView([agentTurn(toolCard("work", steps))]);
      const row = view.getByRole("button", { name: "6 个工具调用 · 全部完成" });
      expect(styleOf(row).minHeight).toBeGreaterThanOrEqual(44);
      expect(styleOf(row).borderWidth ?? 0).toBe(0);
      const label = view.getByText("6 个工具调用 · 全部完成");
      expect(styleOf(label)).toMatchObject({
        color: palette[scheme].secondary,
        fontSize: 13,
      });
      // Status counts may wrap at large text sizes instead of being clipped.
      expect(label.props.numberOfLines).toBeUndefined();
      expect(view.queryAllByTestId(/^conversation:tool:/)).toHaveLength(0);
      await fireEvent.press(row);
      expect(view.getAllByText("bash")).toHaveLength(6);
      expect(view.queryAllByTestId(/^conversation:tool:/)).toHaveLength(6);
    },
  );

  it("KIN-MOBILE-002 R4c: a collapsed tool row is one mono line", async () => {
    const view = await renderView([agentTurn(toolCard("call-1", [toolStep()]))]);

    const name = view.getByText("bash");
    expect(name.props.numberOfLines).toBe(1);
    expect(styleOf(name)).toMatchObject({ fontFamily: MONO, fontSize: 13 });

    const status = view.getByText(t("chat.progress.done"));
    expect(styleOf(status).fontFamily).toBe(MONO);

    expect(
      styleOf(view.getByTestId("conversation:tool:call-1")).minHeight,
    ).toBeGreaterThanOrEqual(44);
    expect(view.getByText(t("chat.progress.details"))).toBeTruthy();
  });

  it("KIN-MOBILE-002 R4c: an expanded tool row draws its input and output in mono", async () => {
    const view = await renderView([agentTurn(toolCard("call-1", [toolStep()]))]);

    await fireEvent.press(view.getByTestId("conversation:tool:call-1"));

    const input = view.getByText(/"command": "npm test"/);
    const output = view.getByText("all green");
    for (const node of [input, output]) {
      expect(styleOf(node).fontFamily).toBe(MONO);
      expect(styleOf(node).fontSize as number).toBeGreaterThanOrEqual(12);
      expect(styleOf(node).fontSize as number).toBeLessThanOrEqual(13);
    }
    expect(
      view.getByTestId("conversation:tool:call-1").props.accessibilityState,
    ).toEqual({ expanded: true });
  });

  it("KIN-MOBILE-002 R4c: a long tool name truncates to one line and keeps its status", async () => {
    const longName = "very-long-tool-name-".repeat(6);
    expect(longName.length).toBeGreaterThan(100);
    const view = await renderView([
      agentTurn(toolCard("call-1", [toolStep({ name: longName })])),
    ]);

    const name = view.getByText(longName);
    expect(name.props.numberOfLines).toBe(1);
    expect(name.props.ellipsizeMode).toBe("tail");
    expect(styleOf(name).fontSize).toBe(13);

    expect(view.getByText(t("chat.progress.done"))).toBeTruthy();
    expect(
      styleOf(view.getByTestId("conversation:tool:call-1")).minHeight,
    ).toBeGreaterThanOrEqual(44);
  });
});

describe("KIN-MOBILE-002 R4d the agent identity row", () => {
  beforeEach(() => {
    systemScheme.mockReset();
    systemScheme.mockReturnValue("light");
  });

  it("KIN-MOBILE-002 R4d the agent turn names its speaker above the spine", async () => {
    systemScheme.mockReturnValue("dark");
    const view = await renderView([
      agentTurnBy("claude-code", message("m1", "done")),
    ]);

    expect(view.getAllByTestId("conversation:turn:0:identity")).toHaveLength(1);
    const name = within(
      view.getByTestId("conversation:turn:0:identity"),
    ).getByText("Claude Code");
    expect(styleOf(name)).toMatchObject({
      color: palette.dark.secondary,
      fontSize: 13,
      fontWeight: "600",
    });
    expect(name.props.numberOfLines).toBe(1);

    // The dot is decoration; the name is the row's meaning. It is hidden from
    // accessibility, so the query opts in to hidden elements.
    const dot = view.getByTestId("conversation:turn:0:identity-dot", {
      includeHiddenElements: true,
    });
    expect(styleOf(dot)).toMatchObject({
      backgroundColor: palette.dark.agentClaude,
      borderRadius: 3,
      height: 6,
      width: 6,
    });
    // The name carries the meaning, so the mark stays out of the tree.
    expect(dot.props.accessibilityElementsHidden).toBe(true);
    expect(dot.props.importantForAccessibility).toBe("no-hide-descendants");
  });

  it("KIN-MOBILE-002 R4d the identity dot follows the agent family", async () => {
    const view = await renderView([
      agentTurnBy("codex", message("c1", "done")),
      agentTurnBy("mystery-agent", message("x1", "done")),
    ]);

    expect(view.getByText("Codex")).toBeTruthy();
    expect(
      styleOf(
        view.getByTestId("conversation:turn:0:identity-dot", {
          includeHiddenElements: true,
        }),
      ).backgroundColor,
    ).toBe(palette.light.agentCodex);
    expect(
      within(view.getByTestId("conversation:turn:1:identity")).getByText(
        "mystery-agent",
      ),
    ).toBeTruthy();
    expect(
      styleOf(
        view.getByTestId("conversation:turn:1:identity-dot", {
          includeHiddenElements: true,
        }),
      ).backgroundColor,
    ).toBe(palette.light.blue);
  });

  it("KIN-MOBILE-002 R4d one identity row per agent turn and none on user or standalone turns", async () => {
    const view = await renderView([
      agentTurnBy(
        "claude-code",
        { kind: "meta", key: "note-1", label: "已停止" },
        toolCard("call-1", [toolStep()]),
        message("m1", "完成了"),
      ),
      userTurn("谢谢"),
      {
        kind: "standalone",
        item: { kind: "error", key: "e1", message: "读取失败" },
      },
    ]);

    // Three items, one turn, one identity row.
    expect(view.getAllByTestId("conversation:turn:0:identity")).toHaveLength(1);
    expect(
      view.getAllByTestId("conversation:turn:0:identity-dot", {
        includeHiddenElements: true,
      }),
    ).toHaveLength(1);
    // The person's bubble and a standalone note carry no speaker identity.
    for (const turnIndex of [1, 2]) {
      expect(
        view.queryByTestId(`conversation:turn:${turnIndex}:identity`),
      ).toBeNull();
      expect(
        view.queryByTestId(`conversation:turn:${turnIndex}:identity-dot`, {
          includeHiddenElements: true,
        }),
      ).toBeNull();
    }
  });
});
