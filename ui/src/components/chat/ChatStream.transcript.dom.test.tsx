// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import type { TaskEvent } from "../../api/client";
import { setLocale, t } from "../../i18n";
import ChatStream from "./ChatStream";

const VIS = { user: true, task: true };

const ev = (seq: number, type: string, payload: TaskEvent["payload"], ts = seq * 1_000): TaskEvent => ({
  task_id: "task-stream",
  event_epoch: 0,
  seq,
  ts,
  type,
  payload,
});

const userMsg = (seq: number, text: string, extra: TaskEvent["payload"] = {}, ts = seq * 1_000) =>
  ev(seq, "message", { role: "user", content: [{ type: "text", text }], ...extra }, ts);

const assistantMsg = (seq: number, text: string, extra: TaskEvent["payload"] = {}, ts = seq * 1_000) =>
  ev(seq, "message", { role: "assistant", speaker: "kin", content: [{ type: "text", text }], ...extra }, ts);

const noteMsg = (seq: number, role: string, text: string, partial = false, ts = seq * 1_000) =>
  ev(seq, "message", { role, phase: "progress", speaker: "kin", content: [{ type: "text", text }], partial, visibility: VIS }, ts);

const toolCall = (seq: number, id = "call-1", ts = seq * 1_000) =>
  ev(seq, "tool_use", { speaker: "kin", tool_use_id: id, name: "bash", input: { command: "ls" }, visibility: VIS }, ts);

const toolRes = (seq: number, id = "call-1", ok = true, ts = seq * 1_000) =>
  ev(
    seq,
    "tool_result",
    { speaker: "kin", tool_use_id: id, name: "bash", output: ok ? "a.ts b.ts" : "ERROR: no such file", ok, visibility: VIS },
    ts,
  );

const renderStream = (events: TaskEvent[], props: Partial<ComponentProps<typeof ChatStream>> = {}) =>
  render(<ChatStream events={events} hostSpeaker="kin" {...props} />);

const disclosure = (container: HTMLElement) => container.querySelector<HTMLButtonElement>("button[aria-expanded]");

beforeEach(() => {
  setLocale("en");
  Element.prototype.scrollIntoView = vi.fn() as unknown as Element["scrollIntoView"];
  Object.defineProperty(window, "matchMedia", {
    value: vi.fn(() => ({
      matches: false,
      media: "(max-width: 639px)",
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
    configurable: true,
  });
});

describe("context compaction in the transcript", () => {
  const FIRST = "The messages after this summary are the most recent messages from before compaction, kept verbatim.";
  const LAST = "Everything before that was folded into the summary above.";
  const SUMMARY = `${FIRST} ${LAST}`;

  const cmpChunk = (seq: number, text: string) => assistantMsg(seq, text, { phase: "compaction", partial: true, visibility: VIS });
  const cmpFinal = (seq: number, text: string) => assistantMsg(seq, text, { phase: "compaction", partial: false, visibility: VIS });
  const cmpNotice = (seq: number) => ev(seq, "notice", { speaker: "acp", severity: "info", title: "context compacted", message: "" });
  const hints = (c: HTMLElement) => Array.from(c.querySelectorAll<HTMLElement>("[data-compaction-hint]"));
  const hintButton = (c: HTMLElement) => hints(c)[0]?.querySelector<HTMLButtonElement>("button") ?? null;

  const settledEvents = [userMsg(1, "please fix the parser"), cmpChunk(2, FIRST), cmpFinal(3, SUMMARY), assistantMsg(4, "Fixed.")];

  it("collapses a settled compaction, expands its full accessible summary, and hides it from find/share", () => {
    const { container } = renderStream(settledEvents);
    expect(hints(container)).toHaveLength(1);
    const btn = hintButton(container)!;
    expect(btn.getAttribute("aria-expanded")).toBe("false");
    expect(btn.textContent).toContain(t("chat.compaction.show"));
    expect(container.textContent).not.toContain(FIRST);

    fireEvent.click(btn);
    expect(btn.getAttribute("aria-expanded")).toBe("true");
    expect(container.textContent).toContain(FIRST);
    expect(container.textContent).toContain(LAST);
    const region = hints(container)[0].querySelector<HTMLElement>('[role="region"]');
    expect(region?.getAttribute("tabindex")).toBe("0");
    expect(region?.getAttribute("aria-label")).toBe(t("chat.compaction.label"));

    // Not findable or share-selectable.
    fireEvent.keyDown(window, { key: "f", metaKey: true });
    fireEvent.change(screen.getByRole("textbox", { name: t("chat.find.label") }), { target: { value: FIRST } });
    expect(screen.getByText(t("chat.find.noMatches"))).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: t("chat.message.shareTitle") }));
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
    expect(hints(container)[0].querySelector('[role="checkbox"]')).toBeNull();
  });

  it("shows running hint while streaming without generic thinking, folds duplicate notices, and handles tool/notice-only turns", () => {
    const streaming = renderStream([userMsg(1, "go"), cmpChunk(2, FIRST)], { loading: true });
    expect(screen.getByText(t("chat.compaction.running"))).toBeTruthy();
    expect(hints(streaming.container)[0].getAttribute("aria-live")).toBe("polite");
    expect(streaming.container.textContent).not.toContain(FIRST);
    expect(screen.queryByRole("status", { name: t("chat.thinking") })).toBeNull();
    streaming.unmount();

    const withNotices = renderStream([
      userMsg(1, "go"),
      toolCall(2),
      toolRes(3),
      cmpChunk(4, FIRST),
      cmpNotice(5),
      cmpFinal(6, SUMMARY),
      cmpNotice(7),
      assistantMsg(8, "Fixed."),
    ]);
    expect(hints(withNotices.container)).toHaveLength(1);
    const captions = Array.from(withNotices.container.querySelectorAll("p")).map((p) => (p.textContent ?? "").trim().toLowerCase());
    expect(captions).not.toContain("context compacted");
    fireEvent.click(hintButton(withNotices.container)!);
    expect(withNotices.container.textContent).toContain(LAST);
    withNotices.unmount();

    const noticeOnly = renderStream([userMsg(1, "go"), cmpNotice(2), ev(3, "result", { is_error: false })]);
    expect(hints(noticeOnly.container)).toHaveLength(1);
    expect(hints(noticeOnly.container)[0].textContent).toContain(t("chat.compaction.label"));
    expect(hints(noticeOnly.container)[0].querySelector("button")).toBeNull();
  });
});

describe("images, interrupts, and silent stops", () => {
  const RAW = "look at this\n\nAttached image:\n- shot.png: /Users/me/.kin/uploads/abc.png";
  const uploadedImage = () => document.querySelector<HTMLImageElement>('img[src^="/api/uploads/"]');

  it("renders inline user images, falls back on error, and draws pending/fallback images", () => {
    const inline = renderStream([userMsg(1, RAW, { speaker: "user" })]);
    const img = uploadedImage()!;
    expect(img.getAttribute("alt")).toBe("shot.png");
    expect(inline.container.innerHTML).not.toContain("/Users/");
    fireEvent.error(img);
    expect(inline.container.querySelector("img")).toBeNull();
    expect(screen.getByText("shot.png")).toBeTruthy();
    inline.unmount();

    const pending = renderStream([], {
      loading: true,
      pendingUserMessages: [
        { key: "pending-1", text: "look at this\n\nAttached image: shot.png", images: [{ name: "shot.png", src: "/api/uploads/abc.png" }] },
      ],
    });
    expect(uploadedImage()).toBeTruthy();
    pending.unmount();

    renderStream([], {
      fallbackUserPrompt: "look at this\n\nAttached image: shot.png",
      fallbackUserPromptImages: [{ name: "shot.png", src: "/api/uploads/abc.png" }],
    });
    expect(uploadedImage()).toBeTruthy();
  });

  it("shows localized interrupt marks above interrupting prompts, even after queued follow-ups", () => {
    setLocale("zh");
    const base = [
      userMsg(1, "写个方案"),
      ev(2, "task_started", {}),
      assistantMsg(3, "我先看一遍代码", { partial: true, message_id: "m1", index: 0 }),
    ];
    const simple = renderStream([...base, userMsg(4, "等等，换个方向", { speaker: "user", source: "interrupt", interrupted: true })]);
    expect(screen.getByText(t("chat.interruptedNote")).textContent).toContain("已打断");
    expect(simple.container.textContent).toContain("我先看一遍代码");
    simple.unmount();

    renderStream([
      ...base,
      userMsg(4, "再加一节", { speaker: "user", source: "follow_up" }),
      userMsg(5, "等等，换个方向", { speaker: "user", source: "interrupt", interrupted: true }),
    ]);
    const mark = screen.getByText(t("chat.interruptedNote"));
    const interrupting = screen.getByText("等等，换个方向");
    expect(mark.compareDocumentPosition(interrupting) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText("再加一节")).toBeTruthy();
  });

  it("closes a silently stopped canceled task only once settled", () => {
    const silentlyStopped = [
      userMsg(1, "写个方案", { speaker: "user" }),
      ev(2, "task_started", {}),
      assistantMsg(3, "我先看一遍代码", { partial: true, message_id: "m1", index: 0 }),
      toolCall(4),
    ];
    setLocale("zh");
    const { container, rerender } = renderStream(silentlyStopped, { loading: false, taskStatus: "canceled" });
    expect(screen.getByText(t("chat.stoppedNote")).textContent).toContain("已停止本轮");
    expect(container.textContent).toContain("我先看一遍代码");

    rerender(<ChatStream events={silentlyStopped} hostSpeaker="kin" loading taskStatus="canceled" />);
    expect(screen.queryByText(t("chat.stoppedNote"))).toBeNull();
    rerender(<ChatStream events={silentlyStopped} hostSpeaker="kin" loading={false} taskStatus="succeeded" />);
    expect(screen.queryByText(t("chat.stoppedNote"))).toBeNull();
  });
});

describe("quiet transcript, live prose, and summary rows", () => {
  it("shows one quiet wait cue and keeps narration unlabeled while labeling reasoning", () => {
    const wait = renderStream([userMsg(1, "hello")], { loading: true });
    expect(wait.container.textContent).not.toContain(t("chat.thinking"));
    const cues = screen.getAllByRole("status", { name: t("chat.thinking") });
    expect(cues).toHaveLength(1);
    expect(cues[0].querySelectorAll(".kin-dot")).toHaveLength(3);
    wait.unmount();

    const narration = renderStream([userMsg(1, "fix"), noteMsg(2, "assistant", "the parser is fine")], { loading: true });
    const row = narration.container.querySelector<HTMLElement>('[data-message-key="note-2"]')!;
    expect(row.querySelector("span.bg-kin-green")).not.toBeNull();
    expect(row.textContent?.trim()).toBe("the parser is fine");
    narration.unmount();

    const reasoning = renderStream([userMsg(1, "fix"), noteMsg(2, "reasoning", "checking the parser")], { loading: true });
    const reasonRow = reasoning.container.querySelector<HTMLElement>('[data-message-key="note-2"]')!;
    expect(reasonRow.textContent).toContain(t("chat.progress.thinking"));
    expect(reasonRow.textContent).toContain("checking the parser");
  });

  it("renders live prose before folded tools, keeps earlier rounds folded, and collapses settled turns with duration", () => {
    const events = [
      userMsg(1, "please fix the parser"),
      noteMsg(2, "reasoning", "checking the parser", false, 1_000),
      toolCall(3, "call-1", 2_000),
      toolRes(4, "call-1", true, 3_000),
      noteMsg(5, "assistant", "the parser is fine", false, 3_000),
    ];

    const live = renderStream(events, { loading: true });
    const noteRow = live.container.querySelector<HTMLElement>('[data-message-key="note-2"]')!;
    expect(noteRow.closest("[aria-expanded]")).toBeNull();
    expect(live.container.querySelector("[data-progress-duration]")).toBeNull();
    const liveToggle = disclosure(live.container)!;
    expect(liveToggle.getAttribute("aria-expanded")).toBe("false");
    expect(noteRow.compareDocumentPosition(liveToggle) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(liveToggle);
    expect(screen.getByText("shell")).toBeTruthy();
    live.unmount();

    const settled = renderStream(events);
    const toggle = disclosure(settled.container)!;
    expect(toggle.textContent).toContain(t("chat.progress.summaryDone", { activity: "shell × 1" }));
    expect(settled.container.querySelector("[data-progress-duration]")?.textContent).toContain("2s");
    expect(toggle.textContent).not.toContain("checking the parser");
    fireEvent.click(toggle);
    expect(screen.getByText("checking the parser")).toBeTruthy();
    settled.unmount();

    const followUp = renderStream(
      [
        userMsg(1, "first"),
        noteMsg(2, "reasoning", "first round thinking"),
        noteMsg(3, "assistant", "first round answer"),
        userMsg(4, "follow up"),
        noteMsg(5, "reasoning", "second round thinking"),
      ],
      { loading: true },
    );
    expect(followUp.container.querySelector('[data-message-key="note-5"]')?.textContent).toContain("second round thinking");
    expect(followUp.container.querySelector('[data-message-key="note-2"]')).toBeNull();
    fireEvent.click(disclosure(followUp.container)!);
    expect(screen.getByText("first round thinking")).toBeTruthy();
  });

  it("summarizes folded tool counts, running/settled/failed states, notes-only cards, and unstamped runs", () => {
    const twoCalls = renderStream([userMsg(1, "run"), toolCall(2, "c1"), toolRes(3, "c1"), toolCall(4, "c2"), toolRes(5, "c2")]);
    const toggle = disclosure(twoCalls.container)!;
    expect(toggle.textContent).toContain("Called shell × 2");
    expect(toggle.textContent).not.toContain("done");
    expect(toggle.textContent).not.toContain("steps collapsed");
    fireEvent.click(toggle);
    expect(screen.getAllByText("shell")).toHaveLength(2);
    fireEvent.click(toggle);
    expect(screen.queryByText("shell")).toBeNull();
    twoCalls.unmount();

    const running = renderStream([userMsg(1, "look"), toolCall(2), noteMsg(3, "reasoning", "waiting")], { loading: true });
    expect(screen.getByText(t("chat.progress.summaryRunning", { activity: "shell" }))).toBeTruthy();
    expect(disclosure(running.container)?.querySelector(".animate-breathe")).not.toBeNull();
    running.unmount();

    const returnedLive = renderStream([userMsg(1, "run"), toolCall(2), toolRes(3)], { loading: true });
    const returnedToggle = disclosure(returnedLive.container)!;
    expect(returnedToggle.querySelector(".animate-breathe")).not.toBeNull();
    expect(returnedToggle.textContent).toContain("Called shell × 1");
    returnedLive.unmount();

    const failedTool = renderStream([userMsg(1, "run"), toolCall(2), toolRes(3, "call-1", false)]);
    expect(disclosure(failedTool.container)?.textContent).toContain("1 failed");
    expect(disclosure(failedTool.container)?.querySelector('[data-progress-state="failed"]')?.className).toContain("bg-kin-red");
    failedTool.unmount();

    const partialFailedNotes = renderStream([
      userMsg(1, "fix"),
      noteMsg(2, "assistant", "ok"),
      noteMsg(3, "assistant", "dropped", true),
      ev(4, "error", { message: "provider dropped" }),
    ]);
    const partialToggle = disclosure(partialFailedNotes.container)!;
    expect(partialToggle.querySelector('[data-progress-state="partial_failed"]')).not.toBeNull();
    expect(partialToggle.textContent).toContain("1 failed");
    expect(partialToggle.textContent).not.toContain("0 failed");
    partialFailedNotes.unmount();

    const failedNotes = renderStream([
      userMsg(1, "fix"),
      noteMsg(2, "assistant", "dropped", true),
      ev(3, "error", { message: "provider dropped" }),
    ]);
    expect(disclosure(failedNotes.container)?.querySelector('[data-progress-state="failed"]')).not.toBeNull();
    failedNotes.unmount();

    const unstamped = renderStream([
      userMsg(1, "fix", {}, 0),
      noteMsg(2, "reasoning", "checking", false, 0),
      toolCall(3, "c1", 0),
      toolRes(4, "c1", true, 0),
    ]);
    expect(disclosure(unstamped.container)).not.toBeNull();
    expect(unstamped.container.querySelector("[data-progress-duration]")).toBeNull();
    expect(unstamped.container.textContent).not.toContain("<1s");
  });
});
