// @vitest-environment jsdom
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentProps, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Approval, TaskEvent, UserQuestion } from "../../api/client";
import { setLocale, t } from "../../i18n";
import { addPanel, removePanel } from "../../lib/panelPresence";
import type { RoundEvidence } from "../../lib/roundEvidence";
import RoundEvidenceCard from "../chat/RoundEvidenceCard";
import PanelSurface from "../layout/PanelSurface";
import Markdown from "../Markdown";
import FloatingApproval, { rectsOverlap } from "./FloatingApproval";
import UserQuestionCard from "./UserQuestionCard";

type Box = { top: number; bottom: number; left: number; right: number };
const box = (top: number, bottom: number, left: number, right: number): Box => ({ top, bottom, left, right });
const EMPTY = box(0, 0, 0, 0);
const domRect = (b: Box): DOMRect => ({ ...b, x: b.left, y: b.top, width: b.right - b.left, height: b.bottom - b.top, toJSON: () => b }) as DOMRect;
const approval = (id: string, taskId: string, createdAt: number, taskTitle?: string): Approval => ({
  id, task_id: taskId, kind: "tool", payload: { tool: "write_file", input: { path: "/tmp/a.txt" } }, decision: "pending", created_at: createdAt, ...(taskTitle ? { task_title: taskTitle } : {}),
});
const evidence: RoundEvidence = {
  files: [{ path: "notes.md", action: "edit", tool: "edit", seq: 2, additions: 1, deletions: 1 }],
  totalFiles: 1, additions: 1, deletions: 1, hasStats: true, source: "tools",
  events: [{ task_id: "task-evidence", event_epoch: 0, seq: 2, ts: 2, type: "tool_use", payload: { speaker: "kin", name: "edit", input: { path: "notes.md", old_string: "const a = 1;", new_string: "const a = 2;" } } } as TaskEvent],
};
const questionCard: UserQuestion = {
  id: "question-1", task_id: "task-1", status: "pending", created_at: 1_700_000_000_000,
  payload: { question: "Which release path?", options: [{ label: "Alpha", description: "The first way" }, { label: "Beta", description: "The second way" }] },
};
const makeProps = (over: Partial<ComponentProps<typeof FloatingApproval>> = {}) => {
  const onDecide = vi.fn();
  const onOpenTask = vi.fn();
  const props: ComponentProps<typeof FloatingApproval> = {
    approvals: [approval("newer", "task-2", 200), approval("oldest", "task-1", 100)],
    titleFor: (id: string) => (id === "task-1" ? "Fix the tests" : "Write the docs"),
    busy: {}, onDecide, onOpenTask, raised: false, screenKey: "/tasks/task-1", expectsBottomChrome: true, ...over,
  };
  return { props, onDecide, onOpenTask };
};
const setup = (over: Partial<ComponentProps<typeof FloatingApproval>> = {}) => {
  const ctx = makeProps(over);
  return { ...render(<FloatingApproval {...ctx.props} />), ...ctx };
};
const setViewport = (w: number, h: number) => {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: w });
  Object.defineProperty(window, "innerHeight", { configurable: true, writable: true, value: h });
};
const approveBtn = () => screen.queryByRole("button", { name: new RegExp(t("chat.approve")) });
const denyBtn = () => screen.queryByRole("button", { name: new RegExp(t("chat.deny")) });
const makeBand = (b: Box) => {
  const el = document.createElement("div");
  el.setAttribute("data-kin-bottom-chrome", "");
  el.getBoundingClientRect = () => domRect(b);
  document.body.appendChild(el);
  return el;
};

const CARD = box(442, 692, 692, 1076);
const STRIP = box(410, 442, 692, 900);
const ROW_UNDER_CARD = box(600, 632, 300, 900);
const CELL_UNDER_STRIP = box(400, 632, 700, 900);
const CELL_CLEAR = box(200, 232, 300, 600);
const geom = { card: CARD, strip: STRIP, collapsedStrip: null as Box | null, rows: [] as Box[], cells: [] as Box[], sessionRows: [] as Box[], band: box(700, 760, 0, 1100), prose: EMPTY, docked: [] as Box[] };

function stubRects() {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.tagName === "ASIDE" && this.hasAttribute("aria-label")) return domRect(geom.card);
    if (this.getAttribute("role") === "status") {
      return domRect(!document.querySelector("[data-kin-approval-card]") && geom.collapsedStrip ? geom.collapsedStrip : geom.strip);
    }
    for (const [attr, list] of [["data-kin-hit-row", geom.rows], ["data-kin-reading", geom.cells], ["data-session-row", geom.sessionRows]] as const) {
      if (this.hasAttribute(attr)) return domRect(list[Array.from(document.querySelectorAll(`[${attr}]`)).indexOf(this)] ?? EMPTY);
    }
    if (this.hasAttribute("data-kin-prose")) return domRect(geom.prose);
    if (this.hasAttribute("data-kin-bottom-chrome")) return domRect(geom.band);
    if (this.tagName === "SECTION" && this.getAttribute("aria-label") === "Comment") {
      return domRect(geom.docked[Array.from(document.querySelectorAll("section[aria-label='Comment']")).indexOf(this)] ?? EMPTY);
    }
    return domRect(EMPTY);
  });
}

beforeEach(() => setLocale("en"));
afterEach(() => {
  delete (document as unknown as Record<string, unknown>).elementsFromPoint;
  document.body.innerHTML = "";
  document.documentElement.style.removeProperty("--approval-strip-height");
  document.documentElement.style.removeProperty("--approval-strip-bottom");
  Object.assign(geom, { card: CARD, strip: STRIP, collapsedStrip: null, rows: [], cells: [], sessionRows: [], band: box(700, 760, 0, 1100), prose: EMPTY, docked: [] });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  setViewport(1024, 768);
});

describe("FloatingApproval queue, surface & focus", () => {
  it("renders empty vs oldest card with opaque surface and decision/open callbacks, plus phone collapsed strip", () => {
    const empty = setup({ approvals: [] });
    expect(empty.container.innerHTML).toBe("");
    empty.unmount();

    const v1 = setup();
    expect(screen.getAllByRole("button", { name: new RegExp(t("chat.approve")) })).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Fix the tests" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Write the docs" })).toBeNull();
    expect(screen.getByText("+1")).toBeTruthy();
    const cardSurface = Array.from(v1.container.querySelectorAll("aside > div.pointer-events-auto")).find((e) => e.querySelector("[class*='animate-slideIn']"));
    expect(cardSurface?.className).toContain("bg-kin-panel");
    const chip = v1.container.querySelector("aside > [role='status']");
    expect(chip?.className).toContain("bg-kin-panel");
    expect(chip?.className).not.toContain("kin-glass");
    fireEvent.click(approveBtn()!);
    expect(v1.onDecide).toHaveBeenCalledWith("oldest", "approved");
    fireEvent.click(denyBtn()!);
    expect(v1.onDecide).toHaveBeenCalledWith("oldest", "denied");
    fireEvent.click(screen.getByRole("button", { name: "Fix the tests" }));
    expect(v1.onOpenTask).toHaveBeenCalledWith("task-1");
    v1.unmount();

    const phone = setup({ raised: true, expectsBottomChrome: false, screenKey: "/sessions", approvals: [approval("n", "task-3", 300), approval("m", "task-2", 200), approval("o", "task-1", 100)] });
    expect(phone.container.querySelector("aside > [role='status']")?.getAttribute("aria-live")).toBe("polite");
    expect(approveBtn()).toBeNull();
    expect(denyBtn()).toBeNull();
    const ctrl = phone.container.querySelectorAll("aside button")[0] as HTMLElement;
    expect(ctrl.className).toContain("min-h-11");
    expect(ctrl.textContent).toContain("+2");
    expect(ctrl.getAttribute("aria-label")).toContain(t("approval.moreWaiting", { n: 2 }));
  });

  it.each([
    ["live title wins", "Fix the tests", "Old name", () => "Fix the tests"],
    ["joined task_title fallback", "", "Joined by the API", () => "Joined by the API"],
    ["default fallback", "", undefined, () => t("approval.floatingFallback")],
  ])("resolves task title (%s)", (_n, live, title, exp) => {
    setup({ approvals: [approval("o", "task-1", 100, title)], titleFor: () => live });
    expect(screen.getByRole("button", { name: exp() })).toBeTruthy();
  });

  it.each(["approve", "deny"] as const)("moves focus on %s answer and avoids stealing focus when busy fails", (action) => {
    const regex = new RegExp(t(action === "approve" ? "chat.approve" : "chat.deny"));
    const v1 = setup();
    const btn = screen.getByRole("button", { name: regex });
    btn.focus();
    fireEvent.click(btn);
    v1.rerender(<FloatingApproval {...v1.props} approvals={[approval("newer", "task-2", 200)]} />);
    const next = screen.getByRole("button", { name: regex });
    expect(document.activeElement).toBe(next);
    expect(next.className).toContain(action === "approve" ? "kin-btn-approve" : "kin-btn-deny");
    v1.unmount();

    const v2 = setup();
    const a2 = approveBtn()!;
    a2.focus();
    fireEvent.click(a2);
    v2.rerender(<FloatingApproval {...v2.props} busy={{ oldest: "approved" }} />);
    v2.rerender(<FloatingApproval {...v2.props} busy={{}} />);
    const elsewhere = document.createElement("input");
    document.body.appendChild(elsewhere);
    elsewhere.focus();
    v2.rerender(<FloatingApproval {...v2.props} approvals={[approval("newer", "task-2", 200)]} />);
    expect(document.activeElement).toBe(elsewhere);
  });
});

describe("FloatingApproval bottom chrome & observers", () => {
  it.each([["/tasks/task-1", 600], ["/new", 640]])("sits above %s chrome", (screenKey, top) => {
    makeBand(box(top, window.innerHeight, 0, 390));
    const { container } = setup({ screenKey });
    expect(container.querySelector("aside")?.style.bottom).toBe(`${window.innerHeight - top + 8}px`);
  });

  it("ignores 0x0 bands, observes late/route bands, clears on no-chrome routes, uses raised dock fallback, and disconnects observers", async () => {
    const hidden = makeBand(EMPTY);
    const hv = setup({ screenKey: "/tasks/task-1" });
    expect(hv.container.querySelector("aside")?.className).toContain("bottom-[calc(5.5rem");
    hv.unmount();
    hidden.remove();

    const { container, props, rerender, unmount } = setup({ screenKey: "/tasks/task-1" });
    const first = makeBand(box(500, window.innerHeight, 0, 390));
    await waitFor(() => expect(container.querySelector("aside")?.style.bottom).toBe(`${window.innerHeight - 500 + 8}px`));
    first.remove();
    makeBand(box(520, window.innerHeight, 0, 390));
    rerender(<FloatingApproval {...props} screenKey="/tasks/task-2" />);
    await waitFor(() => expect(container.querySelector("aside")?.style.bottom).toBe(`${window.innerHeight - 520 + 8}px`));
    rerender(<FloatingApproval {...props} screenKey="/sessions" expectsBottomChrome={false} />);
    expect(container.querySelector("aside")?.style.bottom).toBe("");
    unmount();

    makeBand(box(600, window.innerHeight, 0, 390));
    const raised = setup({ screenKey: "/sessions", expectsBottomChrome: false, raised: true });
    expect(raised.container.querySelector("aside")?.className).toContain("bottom-[calc(9.25rem");
    expect(raised.container.querySelector("aside")?.className).toContain("md:bottom-6");
    raised.unmount();
    const lowered = setup({ screenKey: "/sessions", expectsBottomChrome: false, raised: false });
    expect(lowered.container.querySelector("aside")?.className).toContain("bottom-[calc(5.5rem");
    lowered.unmount();

    for (const kind of ["ResizeObserver", "MutationObserver"] as const) {
      const disconnected = vi.fn();
      vi.stubGlobal(kind, class { observe() {} disconnect() { disconnected(); } });
      if (kind === "ResizeObserver") makeBand(box(600, window.innerHeight, 0, 390));
      const view = setup({ screenKey: "/tasks/task-1" });
      view.unmount();
      expect(disconnected).toHaveBeenCalled();
    }
  });
});

describe("FloatingApproval overlap, panel presence & strip band", () => {
  beforeEach(() => {
    setViewport(1100, 760);
    stubRects();
    const b = document.createElement("div");
    b.setAttribute("data-kin-bottom-chrome", "");
    document.body.appendChild(b);
  });

  const phoneCard = box(610, 662, 12, 378);
  const wideRowCard = box(768, 820, 360, 744);
  it.each([
    ["phone session row hides to sr-only", 390, 844, phoneCard, phoneCard, [box(596, 640, 12, 378)], [], [], { raised: true, expectsBottomChrome: false, screenKey: "/sessions" }, () => <div data-session-row="imported" />, false, false],
    ["0x0 session row keeps pill", 390, 844, phoneCard, phoneCard, [EMPTY], [], [], { raised: true, expectsBottomChrome: false, screenKey: "/sessions" }, () => <div data-session-row="imported" />, true, false],
    ["wide sidebar row keeps card", 768, 844, wideRowCard, wideRowCard, [box(760, 804, 64, 364)], [], [], { raised: false, screenKey: "/tasks/task-1" }, () => <div data-session-row="imported" />, true, true],
    ["changed-file row yields to strip", 1100, 760, CARD, STRIP, [], [ROW_UNDER_CARD], [], {}, () => <RoundEvidenceCard evidence={evidence} />, true, false],
    ["reading cell under card keeps strip", 1100, 760, CARD, STRIP, [], [], [box(600, 632, 700, 900)], {}, () => <div data-kin-reading="" />, true, false],
    ["reading cell under strip hides to sr-only", 1100, 760, CARD, STRIP, [], [], [CELL_UNDER_STRIP], {}, () => <div data-kin-reading="" />, false, false],
    ["phone project heading hides to sr-only", 390, 844, phoneCard, phoneCard, [], [box(599, 643, 62, 374)], [], { raised: true, expectsBottomChrome: false, screenKey: "/sessions" }, () => <div data-kin-hit-row="" />, false, false],
    ["wide project heading keeps strip", 1100, 760, CARD, STRIP, [], [box(610, 654, 700, 900)], [], { raised: false, expectsBottomChrome: true, screenKey: "/tasks/task-1" }, () => <div data-kin-hit-row="" />, true, false],
    ["prose never yields card", 390, 844, box(353, 622, 12, 378), box(353, 405, 12, 286), [], [], [], {}, () => <p data-kin-prose="">Reading prose</p>, true, true],
  ] as const)("%s", (name, w, h, card, strip, sRows, rows, cells, over, extra, expAside, expCard) => {
    setViewport(w, h);
    Object.assign(geom, { card, strip, sessionRows: [...sRows], rows: [...rows], cells: [...cells] });
    if (name.includes("prose")) geom.prose = box(500, 580, 40, 350);
    const { props } = makeProps(over);
    const view = render(<>{extra()}<FloatingApproval {...props} /></>);
    expect(Boolean(view.container.querySelector("aside"))).toBe(expAside);
    expect(Boolean(view.container.querySelector("[data-kin-approval-card]"))).toBe(expCard);
    if (!expAside) {
      const live = view.container.querySelector("[role='status']");
      expect(live?.classList.contains("sr-only")).toBe(true);
      expect(live?.textContent).toContain("Fix the tests");
    }
  });

  it("restores card on evidence collapse/scroll, keeps strip off UserQuestionCard/Markdown, and validates rectsOverlap", async () => {
    geom.rows = [ROW_UNDER_CARD];
    const { props } = makeProps();
    const v1 = render(<><RoundEvidenceCard evidence={evidence} /><FloatingApproval {...props} /></>);
    expect(approveBtn()).toBeNull();
    const presence: boolean[] = [false];
    const obs = new MutationObserver(() => {
      const now = Boolean(v1.container.querySelector("[data-kin-approval-card]"));
      if (presence[presence.length - 1] !== now) presence.push(now);
    });
    obs.observe(v1.container, { childList: true, subtree: true });
    fireEvent.click(v1.container.querySelector<HTMLElement>("button[aria-expanded]")!);
    await waitFor(() => expect(approveBtn()).toBeTruthy());
    fireEvent(window, new Event("resize"));
    expect(presence).toEqual([false, true]);
    obs.disconnect();
    v1.unmount();

    geom.rows = [];
    geom.cells = [CELL_UNDER_STRIP];
    const v2 = render(<><div data-kin-reading="" /><FloatingApproval {...props} /></>);
    expect(v2.container.querySelector("aside")).toBeNull();
    v2.rerender(<><div data-kin-reading="" /><FloatingApproval {...props} approvals={[approval("oldest", "task-1", 100), approval("second", "task-2", 200)]} /></>);
    expect(v2.container.querySelector("[role='status']")?.textContent).toContain(t("approval.moreWaiting", { n: 1 }));
    geom.cells = [CELL_CLEAR];
    fireEvent.scroll(document);
    await waitFor(() => expect(approveBtn()).toBeTruthy());
    v2.unmount();

    setViewport(390, 844);
    Object.assign(geom, { card: box(353, 622, 12, 378), strip: box(353, 405, 12, 286), collapsedStrip: box(570, 622, 12, 286), band: box(630, 844, 0, 390), rows: [box(349, 409, 31, 359)], cells: [] });
    const v3 = render(<><UserQuestionCard question={questionCard} onAnswer={vi.fn()} /><FloatingApproval {...props} /></>);
    expect(approveBtn()).toBeNull();
    expect(rectsOverlap(v3.container.querySelector("aside > [role='status']")!.getBoundingClientRect(), domRect(geom.rows[0]!))).toBe(false);
    v3.unmount();

    const md = render(<Markdown text={"| A | B |\n| --- | --- |\n| 1 | 2 |"} />);
    expect(Array.from(md.container.querySelectorAll("th, td")).every((c) => c.hasAttribute("data-kin-reading"))).toBe(true);
    md.unmount();

    for (const [a, b, exp] of [
      [box(100, 200, 100, 200), box(150, 250, 150, 250), true],
      [box(0, 500, 0, 500), box(100, 200, 100, 200), true],
      [box(100, 200, 0, 100), box(100, 200, 200, 300), false],
      [box(100, 200, 0, 200), box(300, 400, 0, 200), false],
      [box(100, 200, 0, 100), box(200, 300, 100, 200), false],
      [box(100, 200, 100, 100), box(150, 250, 0, 500), false],
    ] as const) {
      expect(rectsOverlap(domRect(a), domRect(b))).toBe(exp);
      expect(rectsOverlap(domRect(b), domRect(a))).toBe(exp);
    }
  });

  const renderWith = (node: ReactNode, over: Partial<ComponentProps<typeof FloatingApproval>> = {}) => {
    const { props } = makeProps(over);
    return { props, ...render(<>{node}<FloatingApproval {...props} /></>) };
  };

  it("yields to visible PanelSurface, offsets for column/docked layers, and publishes strip CSS vars", async () => {
    const vPanel = renderWith(<><PanelSurface key="f" label="Files">f</PanelSurface><PanelSurface key="p" label="PR">p</PanelSurface></>);
    expect(approveBtn()).toBeNull();
    vPanel.rerender(<FloatingApproval {...vPanel.props} />);
    expect(approveBtn()).toBeTruthy();
    vPanel.unmount();

    const vHidden = renderWith(<PanelSurface label="Files" hidden>f</PanelSurface>);
    expect(approveBtn()).toBeTruthy();
    vHidden.unmount();

    vi.restoreAllMocks();
    document.body.innerHTML = "";
    setViewport(1100, 768);
    makeBand(box(600, 768, 0, 390));
    const vCol = renderWith(<PanelSurface label="Files" shape="column">f</PanelSurface>);
    const aside = vCol.container.querySelector("aside")!;
    expect(aside.className).toContain("lg:right-[calc(380px+1.5rem)]");
    expect(aside.style.bottom).toBe("176px");
    setViewport(800, 768);
    fireEvent(window, new Event("resize"));
    expect(aside.style.bottom).toBe("");
    vCol.unmount();

    setViewport(390, 844);
    geom.docked = [box(560, 768, 0, 390), box(700, 768, 0, 390)];
    stubRects();
    const vDock = renderWith(<PanelSurface label="Files"><section aria-label="Comment" /><section aria-label="Comment" /></PanelSurface>);
    expect(vDock.container.querySelector("aside")!.style.bottom).toBe("292px");
    vDock.unmount();

    Object.assign(geom, { strip: box(610, 662, 12, 278), card: box(610, 662, 12, 278), cells: [] });
    const vVar = setup({ raised: true, screenKey: "/routines", expectsBottomChrome: false });
    const cssVar = (n: string) => document.documentElement.style.getPropertyValue(n);
    expect(cssVar("--approval-strip-height")).toBe("52px");
    expect(cssVar("--approval-strip-bottom")).toBe("182px");
    vVar.unmount();
    expect(cssVar("--approval-strip-height")).toBe("");
    geom.cells = [box(600, 700, 0, 390)];
    renderWith(<div data-kin-reading="" />, { raised: true, screenKey: "/routines", expectsBottomChrome: false });
    await waitFor(() => expect(document.querySelector("aside")).toBeNull());
    expect(cssVar("--approval-strip-height")).toBe("");
  });
});

describe("FloatingApproval scroll forwarding", () => {
  const ptr = (node: Element, type: string, x: number, y: number) =>
    fireEvent(node, new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0 }));
  const mkScroll = (clientHeight = 600, scrollHeight = 2000, scrollTop = 0) => {
    const el = document.createElement("div");
    el.style.overflowY = "auto";
    Object.defineProperty(el, "clientHeight", { configurable: true, value: clientHeight });
    Object.defineProperty(el, "scrollHeight", { configurable: true, value: scrollHeight });
    el.scrollTop = scrollTop;
    document.body.appendChild(el);
    return el;
  };
  const scene = (onOpenTask = vi.fn()) => {
    const transcript = mkScroll();
    const { props } = makeProps({ approvals: [approval("waiting", "task-2", 100)], onOpenTask });
    const view = render(<FloatingApproval {...props} />);
    const strip = view.container.querySelector<HTMLElement>("[role='status']")!;
    Object.defineProperty(document, "elementsFromPoint", { configurable: true, value: () => [strip, document.body, transcript] });
    return { transcript, strip, view, onOpenTask };
  };

  it.each([[{ deltaY: 120 }, 120], [{ deltaY: 3, deltaMode: 1 }, 48], [{ deltaY: 1, deltaMode: 2 }, 600]])(
    "forwards wheel %o -> %i",
    (wheelInit, expected) => {
      const { transcript, strip } = scene();
      expect(strip.style.touchAction).toBe("pan-x");
      fireEvent.wheel(strip, { ...wheelInit, clientX: 100, clientY: 700 });
      expect(transcript.scrollTop).toBe(expected);
    },
  );

  it("handles vertical vs horizontal drag, tap passthrough, nested scroller handoff, and panel remount", () => {
    const { transcript, strip, view, onOpenTask } = scene();
    ptr(strip, "pointerdown", 100, 700);
    ptr(strip, "pointermove", 100, 580);
    ptr(strip, "pointerup", 100, 580);
    expect(transcript.scrollTop).toBe(120);
    fireEvent.click(view.container.querySelector("[role='status'] button")!);
    expect(onOpenTask).not.toHaveBeenCalled();

    ptr(strip, "pointerdown", 100, 700);
    ptr(strip, "pointermove", 160, 706);
    ptr(strip, "pointerup", 160, 706);
    expect(transcript.scrollTop).toBe(120);

    ptr(strip, "pointerdown", 100, 700);
    ptr(strip, "pointermove", 100, 695);
    ptr(strip, "pointerup", 100, 695);
    fireEvent.click(view.container.querySelector("[role='status'] button")!);
    expect(onOpenTask).toHaveBeenCalledTimes(1);
    view.unmount();

    const pane = mkScroll(300, 1200, 100);
    const editor = mkScroll(100, 500, 400);
    pane.appendChild(editor);
    const { props } = makeProps({ approvals: [approval("waiting", "task-2", 100)] });
    const v2 = render(<FloatingApproval {...props} />);
    let s2 = v2.container.querySelector<HTMLElement>("[role='status']")!;
    Object.defineProperty(document, "elementsFromPoint", { configurable: true, value: () => [s2, editor, pane, document.body] });
    ptr(s2, "pointerdown", 100, 700);
    ptr(s2, "pointermove", 100, 660);
    ptr(s2, "pointerup", 100, 660);
    expect(editor.scrollTop).toBe(400);
    expect(pane.scrollTop).toBe(140);
    v2.unmount();

    Object.assign(geom, { cells: [box(0, 768, 0, 390)], strip: box(353, 405, 12, 286), card: box(353, 405, 12, 286) });
    stubRects();
    const reading = document.createElement("p");
    reading.setAttribute("data-kin-reading", "");
    document.body.appendChild(reading);
    const t3 = mkScroll();
    const v3 = render(<FloatingApproval {...props} />);
    expect(v3.container.querySelector("aside")).toBeNull();
    act(() => addPanel());
    try {
      s2 = v3.container.querySelector<HTMLElement>("[role='status']")!;
      Object.defineProperty(document, "elementsFromPoint", { configurable: true, value: () => [s2, document.body, t3] });
      fireEvent.wheel(s2, { deltaY: 120, clientX: 100, clientY: 700 });
      expect(t3.scrollTop).toBe(120);
    } finally {
      act(() => removePanel());
    }
  });
});
