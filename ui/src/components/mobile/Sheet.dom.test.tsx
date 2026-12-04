// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import Sheet from "./Sheet";

const original = window.matchMedia;
const back = vi.spyOn(window.history, "back").mockImplementation(() => {});

function stubMatchMedia(matches: boolean) {
  const listeners = new Set<() => void>();
  window.matchMedia = ((query: string) => ({
    get matches() { return matches; },
    media: query, onchange: null,
    addEventListener: (_: string, fn: () => void) => listeners.add(fn),
    removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
    addListener: (fn: () => void) => listeners.add(fn),
    removeListener: (fn: () => void) => listeners.delete(fn),
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
  return { set: (next: boolean) => { matches = next; for (const fn of listeners) fn(); } };
}

function pull(node: Element, from: number, to: number) {
  const mk = (type: string, y: number) => {
    const ev = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 120, clientY: y, button: 0 });
    Object.defineProperty(ev, "pointerType", { value: "touch" });
    return ev;
  };
  fireEvent(node, mk("pointerdown", from));
  fireEvent(node, mk("pointermove", to));
  fireEvent(node, mk("pointerup", to));
}

beforeEach(() => back.mockClear());
afterEach(() => {
  window.matchMedia = original;
  vi.useRealTimers();
});

describe("Sheet", () => {
  it("tracks desktop breakpoint transitions and anyWidth policy without history churn", () => {
    const media = stubMatchMedia(false);
    const onClose = vi.fn();
    render(<Sheet open onClose={onClose} title="Model">body</Sheet>);
    media.set(false);
    expect(onClose).not.toHaveBeenCalled();
    media.set(true);
    expect(onClose).toHaveBeenCalledTimes(1);

    cleanup();
    const m2 = stubMatchMedia(false);
    const spy2 = vi.fn();
    const r2 = render(<Sheet open onClose={spy2} title="Model" anyWidth>body</Sheet>);
    expect(document.querySelector("[data-kin-sheet]")?.className).not.toContain("md:hidden");
    m2.set(true);
    expect(spy2).not.toHaveBeenCalled();
    r2.rerender(<Sheet open onClose={spy2} title="Model">body</Sheet>);
    expect(spy2).toHaveBeenCalledTimes(1);

    cleanup();
    stubMatchMedia(false);
    back.mockClear();
    const spy3 = vi.fn();
    const r3 = render(<Sheet open onClose={spy3} title="Model">body</Sheet>);
    r3.rerender(<Sheet open onClose={spy3} title="Model" anyWidth>body</Sheet>);
    expect(spy3).not.toHaveBeenCalled();
    expect(back).not.toHaveBeenCalled();
  });

  it("routes Escape, popstate Back, and aria-modal only to the frontmost stacked sheet", () => {
    const outerClose = vi.fn();
    const innerClose = vi.fn();
    render(
      <>
        <Sheet open onClose={outerClose} title="Outer">outer</Sheet>
        <Sheet open onClose={innerClose} title="Inner">inner</Sheet>
      </>,
    );
    expect(screen.getByRole("dialog", { name: "Outer" }).getAttribute("aria-modal")).toBeNull();
    expect(screen.getByRole("dialog", { name: "Inner" }).getAttribute("aria-modal")).toBe("true");
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(innerClose).toHaveBeenCalledTimes(1);
    expect(outerClose).not.toHaveBeenCalled();

    act(() => {
      window.history.replaceState({}, "");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(innerClose).toHaveBeenCalledTimes(2);
    expect(outerClose).not.toHaveBeenCalled();

    cleanup();
    function Nested() {
      const [outerOpen, setOuterOpen] = useState(true);
      const [innerOpen, setInnerOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setInnerOpen(true)}>open inner</button>
          <Sheet open={outerOpen} onClose={() => setOuterOpen(false)} title="Outer">outer</Sheet>
          <Sheet open={innerOpen} onClose={() => setInnerOpen(false)} title="Inner">
            <button type="button" onClick={() => setInnerOpen(false)}>close inner</button>
          </Sheet>
        </>
      );
    }
    render(<Nested />);
    const outerMarker = (window.history.state as { kinSheet?: string }).kinSheet;
    fireEvent.click(screen.getByRole("button", { name: "open inner" }));
    fireEvent.click(screen.getByRole("button", { name: "close inner" }));
    expect(screen.queryByRole("dialog", { name: "Inner" })).toBeNull();
    expect(back).toHaveBeenCalledTimes(1);
    act(() => {
      window.history.replaceState({ kinSheet: outerMarker }, "");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    expect(screen.getByRole("dialog", { name: "Outer" })).toBeTruthy();
  });

  it.each([
    ["title pull closes", true, "title", 40, 300, 0, true],
    ["short pull springs back", true, "title", 40, 90, 0, false],
    ["scrolled body ignores pull", true, "body", 40, 300, 40, false],
    ["top-of-body pulls closed", true, "body", 40, 300, 0, true],
  ] as const)("pull-down: %s", (_name, _t, target, from, to, scrollTop, expectsClose) => {
    vi.useFakeTimers();
    const onClose = vi.fn();
    render(<Sheet open onClose={onClose} title="Model">body</Sheet>);
    document.querySelector<HTMLElement>("[data-sheet-body]")!.scrollTop = scrollTop;
    pull(target === "title" ? screen.getByRole("heading", { name: "Model" }) : screen.getByText("body"), from, to);
    act(() => { vi.advanceTimersByTime(220); });
    expect(onClose).toHaveBeenCalledTimes(expectsClose ? 1 : 0);
  });

  it("ignores horizontal body drags", () => {
    const onClose = vi.fn();
    render(<Sheet open onClose={onClose} title="Model">body</Sheet>);
    const body = screen.getByText("body");
    const h = (t: string, x: number) => new MouseEvent(t, { bubbles: true, cancelable: true, clientX: x, clientY: 60, button: 0 });
    fireEvent(body, h("pointerdown", 250));
    fireEvent(body, h("pointermove", 100));
    fireEvent(body, h("pointerup", 100));
    expect(onClose).not.toHaveBeenCalled();
  });
});
