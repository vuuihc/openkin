import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, within } from "@testing-library/react-native";
import { StyleSheet } from "react-native";
import type {
  ChatItem,
  ToolStep,
  Turn,
} from "../../../ui/src/components/chat/transcriptProjection";
import type { ThreadState } from "../thread/threadModel";
import { setLocale, t } from "../i18n";
import ConversationView from "./ConversationView";

const tools = (): ToolStep[] =>
  Array.from({ length: 6 }, (_, index) => ({
    kind: "tool",
    key: `call-${index}`,
    speaker: "kin",
    name: "Bash",
    summary: `check ${index}`,
    status: "done",
    input: { command: `check-${index}` },
    output: `result-${index}`,
  }));

const progress = (steps: ToolStep[]): ChatItem => ({
  kind: "progress",
  key: "work",
  speaker: "kin",
  steps,
});

const answer: ChatItem = {
  kind: "message",
  key: "answer",
  speaker: "kin",
  text:
    "The checks are complete. Here is the result.\n\n" +
    "| Check | Result |\n| --- | --- |\n" +
    Array.from({ length: 6 }, (_, index) => `| Check ${index} | Passed |`).join(
      "\n",
    ) +
    "\n\nThe output remains available in the tool details. Read the results and continue the conversation.",
};

function element(items: ChatItem[]) {
  const turns: Turn[] = [{ kind: "agent", speaker: "kin", items }];
  const state: ThreadState = {
    taskId: "task-tool-noise",
    title: "Tool summary",
    status: "ready",
    turns,
    running: false,
    sendQueue: [],
    banner: null,
    reason: null,
  };
  return <ConversationView onBack={jest.fn()} state={state} t={t} />;
}

afterEach(() => setLocale("zh"));

describe("KIN-MOBILE-001 tool noise", () => {
  it.each([
    ["zh", "6 个工具调用 · 全部完成"],
    ["en", "6 tool calls · All completed"],
  ] as const)(
    "KIN-MOBILE-001 six completed calls collapse to one accessible summary in %s",
    async (locale, label) => {
      setLocale(locale);
      const view = await render(element([progress(tools()), answer]));

      const summary = view.getByRole("button", { name: label });
      expect(summary.props.accessibilityState).toEqual({ expanded: false });
      expect(
        StyleSheet.flatten(summary.props.style).minHeight,
      ).toBeGreaterThanOrEqual(44);
      expect(view.getByText(label)).toBeTruthy();
      expect(view.queryAllByTestId(/^conversation:tools:/)).toHaveLength(1);
      expect(view.queryAllByTestId(/^conversation:tool:/)).toHaveLength(0);
      expect(view.queryByText("result-0")).toBeNull();
    },
  );
  it.each([
    ["running", "6 个工具调用 · 1 个运行中"],
    ["error", "6 个工具调用 · 1 个失败"],
  ] as const)(
    "KIN-MOBILE-001 collapsed summary reports %s without claiming all completed",
    async (status, label) => {
      const steps = tools();
      steps[3] = { ...steps[3]!, status };
      const view = await render(element([progress(steps)]));

      expect(view.getByRole("button", { name: label })).toBeTruthy();
      expect(view.queryByText(/全部完成/)).toBeNull();
      expect(view.queryAllByTestId(/^conversation:tool:/)).toHaveLength(0);
      await fireEvent.press(view.getByRole("button", { name: label }));
      const affected = view.getByTestId("conversation:tool:call-3");
      expect(
        within(affected).getByText(
          t(`chat.progress.${status === "error" ? "failed" : "running"}`),
        ),
      ).toBeTruthy();
      await fireEvent.press(affected);
      expect(view.getByText("result-3")).toBeTruthy();
    },
  );

  it("KIN-MOBILE-001 an open single call stays open when a second call streams in and collapses on one press", async () => {
    const steps = tools().slice(0, 2);
    const view = await render(element([progress(steps.slice(0, 1))]));
    await fireEvent.press(view.getByTestId("conversation:tool:call-0"));
    expect(view.getByText("result-0")).toBeTruthy();

    await view.rerender(element([progress(steps)]));
    expect(view.getByText("result-0")).toBeTruthy();
    const summary = view.getByTestId("conversation:tools:call-0");
    expect(summary.props.accessibilityState).toEqual({ expanded: true });
    await fireEvent.press(summary);
    expect(view.queryByText("result-0")).toBeNull();
    expect(view.queryAllByTestId(/^conversation:tool:/)).toHaveLength(0);
    await fireEvent.press(view.getByTestId("conversation:tools:call-0"));
    expect(view.getByText("result-0")).toBeTruthy();
  });

  it("KIN-MOBILE-001 closing inherited detail keeps its group open", async () => {
    const steps = tools().slice(0, 2);
    const view = await render(element([progress(steps.slice(0, 1))]));
    await fireEvent.press(view.getByTestId("conversation:tool:call-0"));
    await view.rerender(element([progress(steps)]));
    await fireEvent.press(view.getByTestId("conversation:tool:call-0"));
    expect(view.queryByText("result-0")).toBeNull();
    expect(view.getByTestId("conversation:tools:call-0").props.accessibilityState).toEqual({ expanded: true });
    expect(view.queryAllByTestId(/^conversation:tool:/)).toHaveLength(2);
    expect(view.getByTestId("conversation:tool:call-1")).toBeTruthy();
  });

  it("KIN-MOBILE-001 six-call disclosure and recorded details survive an appended answer and call", async () => {
    const steps = tools();
    const view = await render(element([progress(steps)]));
    await fireEvent.press(view.getByTestId("conversation:tools:call-0"));
    expect(view.queryAllByTestId(/^conversation:tool:/)).toHaveLength(6);
    for (const step of steps) {
      await fireEvent.press(view.getByTestId(`conversation:tool:${step.key}`));
      expect(view.getByText(JSON.stringify(step.input, null, 2))).toBeTruthy();
      expect(view.getByText(step.output!)).toBeTruthy();
    }
    const next = { ...steps[0]!, key: "call-6", output: "result-6" };
    await view.rerender(element([progress([...steps, next]), answer]));
    expect(
      view.getByTestId("conversation:tools:call-0").props.accessibilityState,
    ).toEqual({ expanded: true });
    expect(view.getByText("7 个工具调用 · 全部完成")).toBeTruthy();
    expect(view.getByText("result-5")).toBeTruthy();
    expect(
      view.getByText("The checks are complete. Here is the result."),
    ).toBeTruthy();
    await fireEvent.press(view.getByTestId("conversation:tools:call-0"));
    expect(view.queryAllByTestId(/^conversation:tool:/)).toHaveLength(0);
  });

  it.each([
    ["zh", "6 个工具调用 · 2 个运行中 · 1 个失败", "6 个工具调用 · 全部完成"],
    [
      "en",
      "6 tool calls · 2 running · 1 failed",
      "6 tool calls · All completed",
    ],
  ] as const)(
    "KIN-MOBILE-001 mixed running and error counts update while collapsed in %s",
    async (locale, mixed, complete) => {
      setLocale(locale);
      const steps = tools();
      steps[1] = { ...steps[1]!, status: "running" };
      steps[2] = { ...steps[2]!, status: "running" };
      steps[4] = { ...steps[4]!, status: "error" };
      const view = await render(element([progress(steps)]));
      expect(view.getByRole("button", { name: mixed })).toBeTruthy();
      expect(view.queryByText(complete)).toBeNull();
      await view.rerender(element([progress(tools())]));
      expect(
        view.getByRole("button", { name: complete }).props.accessibilityState,
      ).toEqual({ expanded: false });
      expect(view.queryAllByTestId(/^conversation:tool:/)).toHaveLength(0);
    },
  );

  it("KIN-MOBILE-001 notes split tool disclosures without hiding prose errors or meta", async () => {
    const steps = tools();
    const item: ChatItem = {
      kind: "progress",
      key: "with-note",
      speaker: "kin",
      steps: [
        ...steps.slice(0, 3),
        {
          kind: "note",
          key: "note",
          speaker: "kin",
          text: "Visible progress note",
          status: "done",
          source: "reasoning",
        },
        ...steps.slice(3),
      ],
    };
    const view = await render(
      element([
        item,
        { kind: "error", key: "error", message: "Visible error" },
        { kind: "meta", key: "meta", label: "Visible metadata" },
        answer,
      ]),
    );
    expect(view.queryAllByTestId(/^conversation:tools:/)).toHaveLength(2);
    expect(view.getByText("Visible progress note")).toBeTruthy();
    expect(view.getByText("Visible error")).toBeTruthy();
    expect(view.getByText("Visible metadata")).toBeTruthy();
    expect(
      view.getByText("The checks are complete. Here is the result."),
    ).toBeTruthy();
    await fireEvent.press(view.getByTestId("conversation:tools:call-0"));
    expect(view.queryAllByTestId(/^conversation:tool:/)).toHaveLength(3);
    expect(view.queryByTestId("conversation:tool:call-3")).toBeNull();
    await fireEvent.press(view.getByTestId("conversation:tools:call-3"));
    expect(view.queryAllByTestId(/^conversation:tool:/)).toHaveLength(6);
  });
});
