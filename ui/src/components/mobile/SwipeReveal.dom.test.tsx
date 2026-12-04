// @vitest-environment jsdom
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import SwipeReveal from "./SwipeReveal";
import SessionRowActions, { SESSION_ROW_ACTIONS_WIDTH } from "./SessionRowActions";

const pointer = (node: Window | Element, type: string, clientX: number, clientY = 20) =>
  fireEvent(node, new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY, button: 0 }));

function setupSwipe(opts: {
  open?: boolean;
  onLongPress?: () => void;
  reorder?: { onStart: () => void; onMove: (clientY: number) => void; onEnd: (cancelled: boolean) => void };
} = {}) {
  cleanup();
  const onClick = vi.fn();
  const onOpenChange = vi.fn();
  const capture = vi.fn();
  const release = vi.fn();
  const { container } = render(
    <SwipeReveal open={opts.open ?? false} onOpenChange={onOpenChange} onLongPress={opts.onLongPress} reorder={opts.reorder} actions={null}>
      <button type="button" onClick={onClick}>Row</button>
    </SwipeReveal>,
  );
  const wrapper = container.firstElementChild as HTMLElement;
  wrapper.setPointerCapture = capture;
  wrapper.releasePointerCapture = release;
  return { capture, release, onClick, onOpenChange, row: screen.getByRole("button", { name: "Row" }) };
}

describe("SwipeReveal", () => {
  it("slides cover to action strip width when open and rests at 0 when closed", () => {
    const { container, rerender } = render(
      <SwipeReveal open onOpenChange={() => {}} width={SESSION_ROW_ACTIONS_WIDTH} actions={<SessionRowActions onPin={vi.fn()} onArchive={vi.fn()} onDelete={vi.fn()} />}>
        <span>row</span>
      </SwipeReveal>,
    );
    const chips = screen.getAllByRole("button");
    const measured = chips.reduce((s, c) => s + parseFloat((c as HTMLElement).style.width), 0);
    expect(measured).toBe(SESSION_ROW_ACTIONS_WIDTH);
    expect(parseFloat(chips[0]!.parentElement!.style.width)).toBe(measured);
    const cover = container.firstElementChild?.lastElementChild as HTMLElement;
    expect(cover.style.transform).toBe(`translateX(-${measured}px)`);

    rerender(<SwipeReveal open={false} onOpenChange={() => {}} width={SESSION_ROW_ACTIONS_WIDTH} actions={null}><span>row</span></SwipeReveal>);
    expect((container.firstElementChild?.lastElementChild as HTMLElement).style.transform).toBe("translateX(0px)");
  });

  it("distinguishes tap, horizontal drag capture/click-swallow, and long-press click-swallow", () => {
    const tap = setupSwipe();
    pointer(tap.row, "pointerdown", 200);
    pointer(tap.row, "pointerup", 200);
    fireEvent.click(tap.row);
    expect(tap.capture).not.toHaveBeenCalled();
    expect(tap.onClick).toHaveBeenCalledTimes(1);

    const drag = setupSwipe();
    pointer(drag.row, "pointerdown", 200);
    pointer(drag.row, "pointermove", 100);
    expect(drag.capture).toHaveBeenCalledTimes(1);
    pointer(drag.row, "pointerup", 100);
    fireEvent.click(drag.row);
    expect(drag.onOpenChange).toHaveBeenCalledWith(true);
    expect(drag.onClick).not.toHaveBeenCalled();

    vi.useFakeTimers();
    try {
      const onLongPress = vi.fn();
      const lp = setupSwipe({ onLongPress });
      pointer(lp.row, "pointerdown", 200);
      act(() => vi.advanceTimersByTime(600));
      expect(onLongPress).toHaveBeenCalledTimes(1);
      pointer(lp.row, "pointerup", 200);
      fireEvent.click(lp.row);
      expect(lp.onClick).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("handles reorder hold vs tolerance, touchmove preventDefault, window move/end, pointercancel, and long-press fallback", () => {
    vi.useFakeTimers();
    try {
      const reorder = { onStart: vi.fn(), onMove: vi.fn(), onEnd: vi.fn() };
      const onLongPress = vi.fn();
      const r1 = setupSwipe({ onLongPress, reorder });
      pointer(r1.row, "pointerdown", 200, 20);
      act(() => vi.advanceTimersByTime(500));
      expect(reorder.onStart).toHaveBeenCalledTimes(1);
      expect(onLongPress).not.toHaveBeenCalled();
      const touchMove = new Event("touchmove", { bubbles: true, cancelable: true });
      r1.row.dispatchEvent(touchMove);
      expect(touchMove.defaultPrevented).toBe(true);
      pointer(r1.row, "pointermove", 202, 80);
      expect(reorder.onMove).toHaveBeenCalledWith(80);
      pointer(window, "pointermove", 200, 120);
      expect(reorder.onMove).toHaveBeenLastCalledWith(120);
      pointer(window, "pointerup", 200, 120);
      expect(reorder.onEnd).toHaveBeenCalledWith(false);

      const r2 = setupSwipe({ reorder: { onStart: vi.fn(), onMove: vi.fn(), onEnd: reorder.onEnd } });
      pointer(r2.row, "pointerdown", 200, 20);
      act(() => vi.advanceTimersByTime(500));
      pointer(r2.row, "pointercancel", 200, 60);
      expect(r2.release).toHaveBeenCalledTimes(1);
      expect(reorder.onEnd).toHaveBeenLastCalledWith(true);

      const movedEarly = { onStart: vi.fn(), onMove: vi.fn(), onEnd: vi.fn() };
      const r3 = setupSwipe({ onLongPress, reorder: movedEarly });
      pointer(r3.row, "pointerdown", 200, 20);
      pointer(r3.row, "pointermove", 200, 40);
      act(() => vi.advanceTimersByTime(600));
      expect(movedEarly.onStart).not.toHaveBeenCalled();
      expect(onLongPress).not.toHaveBeenCalled();

      const r4 = setupSwipe({ onLongPress });
      pointer(r4.row, "pointerdown", 200, 20);
      act(() => vi.advanceTimersByTime(500));
      expect(onLongPress).toHaveBeenCalledTimes(1);
      pointer(r4.row, "pointerup", 200, 20);
    } finally {
      vi.useRealTimers();
    }
  });

  it("mounts inert actions during drag, enables on commit, and delays strip unmount 180ms on drag close or prop close", () => {
    function Harness({ initialOpen = false }: { initialOpen?: boolean }) {
      const [open, setOpen] = useState(initialOpen);
      return (
        <SwipeReveal open={open} onOpenChange={setOpen} width={100} actions={<button type="button">Pin</button>}>
          <button type="button">Row</button>
        </SwipeReveal>
      );
    }
    const strip = () => screen.getByRole("button", { name: "Pin", hidden: true }).parentElement!;

    const v1 = render(<Harness />);
    expect(screen.queryByRole("button", { name: "Pin", hidden: true })).toBeNull();
    const r1 = screen.getByRole("button", { name: "Row" });
    pointer(r1, "pointerdown", 200);
    pointer(r1, "pointermove", 150);
    expect(strip().getAttribute("aria-hidden")).toBe("true");
    expect(strip().hasAttribute("inert")).toBe(true);
    expect(strip().style.pointerEvents).toBe("none");
    expect((v1.container.firstElementChild?.lastElementChild as HTMLElement).style.transform).toBe("translateX(-50px)");

    pointer(r1, "pointermove", 140);
    pointer(r1, "pointerup", 140);
    expect(strip().hasAttribute("inert")).toBe(false);
    expect(strip().getAttribute("aria-hidden")).toBeNull();
    expect(screen.getByRole("button", { name: "Pin" })).toBeTruthy();
    v1.unmount();

    vi.useFakeTimers();
    try {
      const v2 = render(<Harness initialOpen />);
      const r2 = screen.getByRole("button", { name: "Row" });
      pointer(r2, "pointerdown", 200);
      pointer(r2, "pointermove", 260);
      pointer(r2, "pointerup", 260);
      expect(strip().hasAttribute("inert")).toBe(true);
      act(() => vi.advanceTimersByTime(179));
      expect(screen.queryByRole("button", { name: "Pin", hidden: true })).not.toBeNull();
      act(() => vi.advanceTimersByTime(1));
      expect(screen.queryByRole("button", { name: "Pin", hidden: true })).toBeNull();
      v2.unmount();

      const actions = <button type="button">Pin</button>;
      const v3 = render(<SwipeReveal open onOpenChange={() => {}} width={100} actions={actions}><button type="button">Row</button></SwipeReveal>);
      v3.rerender(<SwipeReveal open={false} onOpenChange={() => {}} width={100} actions={actions}><button type="button">Row</button></SwipeReveal>);
      expect(screen.queryByRole("button", { name: "Pin", hidden: true })).not.toBeNull();
      act(() => vi.advanceTimersByTime(180));
      expect(screen.queryByRole("button", { name: "Pin", hidden: true })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
