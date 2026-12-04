// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import type { Approval, TaskEvent } from "../../api/client";
import { setLocale, t } from "../../i18n";
import FloatingApproval from "../cards/FloatingApproval";
import ChatStream from "./ChatStream";

const ev = (seq: number, type: string, payload: TaskEvent["payload"]): TaskEvent => ({
  task_id: "task-queue",
  event_epoch: 0,
  seq,
  ts: seq,
  type,
  payload,
});

const userMsg = (seq: number, text: string, extra: TaskEvent["payload"] = {}) =>
  ev(seq, "message", { role: "user", content: [{ type: "text", text }], ...extra });

const assistantMsg = (seq: number, text: string, extra: TaskEvent["payload"] = {}) =>
  ev(seq, "message", { role: "assistant", speaker: "kin", content: [{ type: "text", text }], ...extra });

const waiting = userMsg(1, "hold that thought");
const rowOf = (text: string) => screen.getByText(text).closest("[data-message-key]") as HTMLElement;
const placeOf = (text: string) => rowOf(text).querySelector("[data-queue-place]")?.textContent ?? null;

beforeEach(() => {
  setLocale("en");
});

describe("queued messages, controls, and focus", () => {
  const first = userMsg(1, "first thought");
  const second = userMsg(2, "second thought");
  const third = userMsg(3, "third thought");
  const threeQueued = new Set([1, 2, 3]);
  const threePos = new Map([
    [1, 1],
    [2, 2],
    [3, 3],
  ]);

  it("offers withdraw and edit controls only when queued and enabled, and keeps 44px phone tap targets", () => {
    const onUnqueue = vi.fn();
    const onEditQueued = vi.fn();
    const withdrawBtn = () =>
      screen.queryByRole("button", { name: t("chat.withdrawNamed", { text: "hold that thought" }) });
    const editBtn = () =>
      screen.queryByRole("button", { name: t("chat.editQueuedNamed", { text: "hold that thought" }) });

    const { rerender } = render(
      <ChatStream
        events={[waiting]}
        hostSpeaker="kin"
        queuedSeqs={new Set([1])}
        onUnqueue={onUnqueue}
        onEditQueued={onEditQueued}
      />,
    );

    expect(screen.getByText(t("chat.queued"))).toBeTruthy();
    for (const btn of [withdrawBtn()!, editBtn()!]) {
      expect(btn.hasAttribute("data-touch-mini")).toBe(false);
      expect(btn.className).not.toContain("touch-mini");
    }
    fireEvent.click(withdrawBtn()!);
    expect(onUnqueue).toHaveBeenCalledWith(1);
    fireEvent.click(editBtn()!);
    expect(onEditQueued).toHaveBeenCalledWith(1);

    rerender(<ChatStream events={[waiting]} hostSpeaker="kin" queuedSeqs={new Set([1])} onUnqueue={onUnqueue} />);
    expect(editBtn()).toBeNull();

    rerender(<ChatStream events={[waiting]} hostSpeaker="kin" queuedSeqs={new Set([1])} />);
    expect(screen.getByText(t("chat.queued"))).toBeTruthy();
    expect(withdrawBtn()).toBeNull();

    rerender(<ChatStream events={[waiting]} hostSpeaker="kin" queuedSeqs={new Set()} onUnqueue={onUnqueue} />);
    expect(withdrawBtn()).toBeNull();

    rerender(<ChatStream events={[waiting]} hostSpeaker="kin" queuedSeqs={new Set([1])} onUnqueue={onUnqueue} />);
    expect(withdrawBtn()).toBeTruthy();
  });

  it("shows queue places only for multiple items, hides boundary arrows, excerpts long text, and emits move deltas", () => {
    const onMoveQueued = vi.fn();
    const long = "a queued instruction long enough to need an excerpt";
    const { rerender } = render(
      <ChatStream
        events={[first, second, userMsg(3, long)]}
        hostSpeaker="kin"
        queuedSeqs={threeQueued}
        queuePositions={threePos}
        queueLength={3}
        onUnqueue={vi.fn()}
        onMoveQueued={onMoveQueued}
      />,
    );

    expect(placeOf("first thought")).toBe("1");
    expect(placeOf("second thought")).toBe("2");
    expect(within(rowOf("first thought")).getByText(t("chat.queued"))).toBeTruthy();

    expect(screen.queryByRole("button", { name: t("chat.moveQueuedUpNamed", { text: "first thought" }) })).toBeNull();
    const upLong = screen.getByRole("button", {
      name: t("chat.moveQueuedUpNamed", { text: "a queued instruction lon…" }),
    });
    expect(upLong.getAttribute("type")).toBe("button");
    expect(upLong.className).toContain("focus-visible:ring-2");
    expect(upLong.className).toContain("ring-kin-focus-ring");
    upLong.focus();
    expect(document.activeElement).toBe(upLong);

    fireEvent.click(screen.getByRole("button", { name: t("chat.moveQueuedDownNamed", { text: "second thought" }) }));
    expect(onMoveQueued).toHaveBeenCalledWith(2, 1);
    fireEvent.click(upLong);
    expect(onMoveQueued).toHaveBeenLastCalledWith(3, -1);
    expect(placeOf("second thought")).toBe("2");

    // Read-only omits arrows while keeping place numbers.
    rerender(
      <ChatStream
        events={[first, second, third]}
        hostSpeaker="kin"
        queuedSeqs={threeQueued}
        queuePositions={threePos}
        queueLength={3}
        onMoveQueued={onMoveQueued}
      />,
    );
    expect(placeOf("second thought")).toBe("2");
    expect(
      screen.queryByRole("button", { name: t("chat.moveQueuedDownNamed", { text: "second thought" }) }),
    ).toBeNull();

    // Single waiting item omits queue place.
    rerender(
      <ChatStream
        events={[first]}
        hostSpeaker="kin"
        queuedSeqs={new Set([1])}
        queuePositions={new Map([[1, 1]])}
        queueLength={1}
        onUnqueue={vi.fn()}
      />,
    );
    expect(placeOf("first thought")).toBeNull();
  });

  it.each([
    [
      "first place -> surviving down arrow",
      true,
      new Map([
        [1, 2],
        [2, 1],
        [3, 3],
      ]),
      "1",
    ],
    [
      "last place -> surviving up arrow",
      false,
      new Map([
        [1, 1],
        [3, 2],
        [2, 3],
      ]),
      "3",
    ],
  ])("moves focus after reordering into %s", (_label, moveUp, nextPositions, expectedPlace) => {
    const props = {
      events: [first, second, third],
      hostSpeaker: "kin",
      queuedSeqs: threeQueued,
      queueLength: 3,
      onUnqueue: vi.fn(),
      onMoveQueued: vi.fn(),
    };
    const initial = new Map([
      [1, 1],
      [2, 2],
      [3, 3],
    ]);
    const view = render(<ChatStream {...props} queuePositions={initial} />);
    const startBtn = screen.getByRole("button", {
      name: t(moveUp ? "chat.moveQueuedUpNamed" : "chat.moveQueuedDownNamed", { text: "second thought" }),
    });
    startBtn.focus();
    fireEvent.click(startBtn);

    view.rerender(<ChatStream {...props} queuePositions={nextPositions} />);
    expect(placeOf("second thought")).toBe(expectedPlace);
    const survivor = screen.getByRole("button", {
      name: t(moveUp ? "chat.moveQueuedDownNamed" : "chat.moveQueuedUpNamed", { text: "second thought" }),
    });
    expect(document.activeElement).toBe(survivor);
  });
});

describe("FloatingApproval queue yield", () => {
  type Box = { top: number; bottom: number; left: number; right: number };
  const EMPTY: Box = { top: 0, bottom: 0, left: 0, right: 0 };
  const domRect = (b: Box): DOMRect =>
    ({ ...b, x: b.left, y: b.top, width: b.right - b.left, height: b.bottom - b.top, toJSON: () => b }) as DOMRect;
  const PHONE = {
    card: { top: 353, bottom: 622, left: 12, right: 378 },
    strip: { top: 353, bottom: 405, left: 12, right: 286 },
    band: { top: 630, bottom: 844, left: 0, right: 390 },
    pill: { top: 460, bottom: 528, left: 150, right: 300 },
  };
  const WIDE = {
    card: { top: 442, bottom: 692, left: 692, right: 1076 },
    strip: { top: 410, bottom: 442, left: 692, right: 900 },
    band: { top: 700, bottom: 760, left: 0, right: 1100 },
    pill: { top: 120, bottom: 188, left: 60, right: 260 },
  };
  const geometry = { card: PHONE.card, strip: PHONE.strip, band: PHONE.band, rows: [] as Box[] };
  let band: HTMLDivElement;

  const setViewport = (width: number, height: number) => {
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: width });
    Object.defineProperty(window, "innerHeight", { configurable: true, writable: true, value: height });
  };

  const queued = [userMsg(2, "first thought"), userMsg(3, "second thought")];
  const queuedProps = {
    events: queued,
    hostSpeaker: "kin",
    queuedSeqs: new Set([2, 3]),
    queuePositions: new Map([
      [2, 1],
      [3, 2],
    ]),
    queueLength: 2,
    onUnqueue: vi.fn(),
  };
  const approval: Approval = {
    id: "waiting",
    task_id: "task-2",
    kind: "tool",
    payload: { tool: "write_file", input: { path: "/tmp/a.txt" } },
    decision: "pending",
    created_at: 100,
  };
  const floating = () => (
    <FloatingApproval
      approvals={[approval]}
      titleFor={() => "Another conversation"}
      busy={{}}
      onDecide={vi.fn()}
      onOpenTask={vi.fn()}
      raised={false}
      screenKey="/tasks/task-1"
      expectsBottomChrome
    />
  );

  beforeEach(() => {
    setViewport(390, 844);
    geometry.card = PHONE.card;
    geometry.strip = PHONE.strip;
    geometry.band = PHONE.band;
    geometry.rows = [];
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      if (this.tagName === "ASIDE" && this.hasAttribute("aria-label")) return domRect(geometry.card);
      if (this.getAttribute("role") === "status") return domRect(geometry.strip);
      if (this.hasAttribute("data-kin-hit-row")) {
        const rows = Array.from(document.querySelectorAll("[data-kin-hit-row]"));
        return domRect(geometry.rows[rows.indexOf(this)] ?? EMPTY);
      }
      if (this.hasAttribute("data-kin-bottom-chrome")) return domRect(geometry.band);
      return domRect(EMPTY);
    });
    band = document.createElement("div");
    band.setAttribute("data-kin-bottom-chrome", "");
    document.body.appendChild(band);
  });

  afterEach(() => {
    band.remove();
    vi.restoreAllMocks();
    setViewport(1024, 768);
  });

  it("R-queue-reorder-yield: marks queued pill as hit row, yields on overlap, stays floating when clear, and clicks move", () => {
    const onMoveQueued = vi.fn();
    geometry.rows = [PHONE.pill];
    const view = render(
      <>
        <ChatStream {...queuedProps} onMoveQueued={onMoveQueued} />
        {floating()}
      </>,
    );

    const down = screen.getByRole("button", { name: t("chat.moveQueuedDownNamed", { text: "first thought" }) });
    const up = screen.getByRole("button", { name: t("chat.moveQueuedUpNamed", { text: "second thought" }) });
    const pill = up.closest("[data-kin-hit-row]");
    expect(pill).not.toBeNull();
    expect(down.closest("[data-kin-hit-row]")).not.toBe(pill);
    expect(pill!.contains(screen.getByRole("button", { name: t("chat.withdrawNamed", { text: "second thought" }) }))).toBe(true);
    expect(pill!.contains(screen.getByText("second thought"))).toBe(false);

    // Yields over the phone pill.
    expect(view.container.querySelector("[data-kin-approval-card]")).toBeNull();
    expect(screen.queryByRole("button", { name: new RegExp(t("chat.approve")) })).toBeNull();
    expect(view.container.querySelector("aside > [role='status']")).not.toBeNull();
    expect(screen.getByRole("button", { name: /Another conversation/ })).toBeTruthy();

    fireEvent.click(up);
    expect(onMoveQueued).toHaveBeenCalledWith(3, -1);

    // Clear on a wide viewport: card remains floating.
    view.unmount();
    setViewport(1100, 760);
    geometry.card = WIDE.card;
    geometry.strip = WIDE.strip;
    geometry.band = WIDE.band;
    geometry.rows = [WIDE.pill];
    const wideView = render(
      <>
        <ChatStream {...queuedProps} onMoveQueued={onMoveQueued} />
        {floating()}
      </>,
    );
    expect(wideView.container.querySelector("[data-kin-approval-card]")).not.toBeNull();
    expect(screen.getByRole("button", { name: new RegExp(t("chat.approve")) })).toBeTruthy();
  });
});

describe("discarded queue notes and pending sends", () => {
  const discardEvents = (count: number): TaskEvent[] => [
    userMsg(1, "写个方案", { speaker: "user" }),
    ev(2, "task_started", {}),
    assistantMsg(3, "我先看一遍代码", { partial: true, message_id: "m1", index: 0 }),
    userMsg(4, "排队一条追问", { speaker: "user", source: "follow_up" }),
    ev(5, "error", { message: `${count} queued prompt(s) discarded with the canceled task`, count }),
  ];

  it("R-stop-discard-copy: renders localized discard notes without error styling, keeping ordinary errors red", () => {
    setLocale("zh");
    const zh = render(<ChatStream events={discardEvents(1)} hostSpeaker="kin" />);
    expect(screen.getByText("已丢弃 1 条排队消息").className).toContain("text-kin-muted");
    expect(zh.container.querySelector(".text-kin-red-ink")).toBeNull();
    expect(zh.container.textContent).toContain("排队一条追问");
    expect(zh.container.textContent).not.toContain("queued prompt(s) discarded");
    zh.unmount();

    setLocale("en");
    const en = render(<ChatStream events={discardEvents(2)} hostSpeaker="kin" />);
    const note = screen.getByText(/queued messages discarded/);
    expect(note.textContent).toContain("2");
    expect(note.textContent).toContain("conversation");
    expect(note.textContent).not.toContain("task");
    en.unmount();

    const err = render(
      <ChatStream
        events={[userMsg(1, "写个方案", { speaker: "user" }), ev(2, "error", { message: "boom", count: 2 })]}
        hostSpeaker="kin"
      />,
    );
    expect(screen.getByText("boom").className).toContain("text-kin-red-ink");
    expect(err.container.textContent).not.toContain(t("chat.discardedPrompts", { count: 2 }));
  });

  it("draws a pending send bubble before the thinking row when loading, and omits waiting when idle", () => {
    const { container, rerender } = render(
      <ChatStream
        events={[assistantMsg(1, "ready when you are")]}
        hostSpeaker="kin"
        loading
        pendingUserMessages={[{ key: "pending-1", text: "hello" }]}
      />,
    );
    const bubble = screen.getByText("hello");
    const thinking = screen.getByRole("status", { name: t("chat.thinking") });
    expect(bubble.compareDocumentPosition(thinking) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(container.textContent).toContain("ready when you are");

    rerender(
      <ChatStream
        events={[]}
        hostSpeaker="kin"
        pendingUserMessages={[{ key: "pending-1", text: "hello" }]}
      />,
    );
    expect(screen.getByText("hello")).toBeTruthy();
    expect(screen.queryByRole("status", { name: t("chat.thinking") })).toBeNull();
  });
});
