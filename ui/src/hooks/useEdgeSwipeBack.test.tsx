// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { useEdgeSwipeBack } from "./useEdgeSwipeBack";

function Harness({ enabled = true, onBack }: { enabled?: boolean; onBack: () => void }) {
  const { handlers, offset, dragging } = useEdgeSwipeBack(enabled, onBack);
  return <div data-testid="edge" data-offset={offset} data-dragging={dragging ? "1" : "0"} {...handlers} />;
}

function send(node: Element, type: string, clientX: number, clientY = 20, extra: Record<string, unknown> = {}) {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY, button: 0 });
  if ("timeStamp" in extra) Object.defineProperty(event, "timeStamp", { value: extra.timeStamp });
  const { timeStamp: _t, ...rest } = extra;
  Object.assign(event, rest);
  fireEvent(node, event);
}
const edgeEl = () => screen.getByTestId("edge");
const offset = () => Number(edgeEl().getAttribute("data-offset"));
const dragging = () => edgeEl().getAttribute("data-dragging") === "1";

const originalMatchMedia = window.matchMedia;
afterEach(() => { window.matchMedia = originalMatchMedia; });

describe("useEdgeSwipeBack", () => {
  it("tracks bounded offset during drag and commits once past threshold or on fling", () => {
    const onBack = vi.fn(), first = render(<Harness onBack={onBack} />), edge = edgeEl();
    send(edge, "pointerdown", 5);
    send(edge, "pointermove", 30);
    const step1 = offset();
    expect(step1).toBeGreaterThan(0);
    expect(dragging()).toBe(true);
    send(edge, "pointermove", 900);
    expect(offset()).toBeGreaterThan(step1);
    expect(offset()).toBeLessThanOrEqual(Math.ceil(window.innerWidth / 3));
    expect(onBack).not.toHaveBeenCalled();
    send(edge, "pointerup", 900);
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(offset()).toBe(0);
    first.unmount();

    const flingBack = vi.fn();
    render(<Harness onBack={flingBack} />);
    for (const [type, x, t] of [["pointerdown", 5, 1000], ["pointermove", 20, 1100], ["pointermove", 35, 1120], ["pointerup", 35, 1125]] as const) {
      send(edgeEl(), type, x, 20, { timeStamp: t });
    }
    expect(flingBack).toHaveBeenCalledTimes(1);
    expect(offset()).toBe(0);
  });

  it("resets without navigating on short release, cancel, reduced-motion, or disable", () => {
    for (const endType of ["pointerup", "pointercancel"] as const) {
      const onBack = vi.fn(), view = render(<Harness onBack={onBack} />);
      send(edgeEl(), "pointerdown", 5);
      send(edgeEl(), "pointermove", 40);
      expect(offset()).toBeGreaterThan(0);
      send(edgeEl(), endType, 40);
      expect([offset(), dragging()]).toEqual([0, false]);
      expect(onBack).not.toHaveBeenCalled();
      view.unmount();
    }

    const onDis = vi.fn(), view = render(<Harness enabled onBack={onDis} />);
    send(edgeEl(), "pointerdown", 5);
    send(edgeEl(), "pointermove", 40);
    expect(offset()).toBeGreaterThan(0);
    view.rerender(<Harness enabled={false} onBack={onDis} />);
    expect([offset(), dragging()]).toEqual([0, false]);
    view.unmount();
    expect(onDis).not.toHaveBeenCalled();

    window.matchMedia = ((media: string) => ({
      matches: true, media, onchange: null,
      addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
    const onRm = vi.fn();
    render(<Harness onBack={onRm} />);
    send(edgeEl(), "pointerdown", 5);
    send(edgeEl(), "pointermove", 90);
    expect(offset()).toBe(0);
    send(edgeEl(), "pointerup", 90);
    expect(onRm).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["vertical drag", true, [[5, 20], [20, 120]] as const, {}],
    ["leftward swipe", true, [[5, 20], [-40, 20]] as const, {}],
    ["away from edge", true, [[60, 20], [140, 20]] as const, {}],
    ["mouse pointerType", true, [[5, 20], [140, 20]] as const, { pointerId: 1, pointerType: "mouse" }],
    ["disabled on list page", false, [[5, 20], [120, 20]] as const, {}],
  ])("ignores %s", (_label, enabled, points, extra) => {
    const onBack = vi.fn();
    render(<Harness enabled={enabled} onBack={onBack} />);
    send(edgeEl(), "pointerdown", points[0][0], points[0][1], extra);
    send(edgeEl(), "pointermove", points[1][0], points[1][1], extra);
    expect(offset()).toBe(0);
    send(edgeEl(), "pointerup", points[1][0], points[1][1], extra);
    expect(onBack).not.toHaveBeenCalled();
  });
});
