// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  isMessageActionsToggleTap,
  toggleMobileMessageActions,
  useMobileMessageActionsRevealed,
} from "./mobileMessageActions";

describe("mobileMessageActions", () => {
  it("reveals one scoped message at a time and hides on second tap", () => {
    const a = renderHook(() => useMobileMessageActionsRevealed("task-a:t-1"));
    const b = renderHook(() => useMobileMessageActionsRevealed("task-b:t-1"));
    expect([a.result.current, b.result.current]).toEqual([false, false]);

    act(() => toggleMobileMessageActions("task-a:t-1"));
    expect([a.result.current, b.result.current]).toEqual([true, false]);

    act(() => toggleMobileMessageActions("task-b:t-1"));
    expect([a.result.current, b.result.current]).toEqual([false, true]);

    act(() => toggleMobileMessageActions("task-b:t-1"));
    expect(b.result.current).toBe(false);

    a.unmount();
    b.unmount();
  });

  it("ignores interactive elements and active text selections", () => {
    document.body.innerHTML =
      '<div data-message><p id="p">hello world</p><button id="b">copy</button><a id="l" href="#">link</a></div>';
    const p = document.getElementById("p")!;
    expect(isMessageActionsToggleTap(document.getElementById("b")!)).toBe(false);
    expect(isMessageActionsToggleTap(document.getElementById("l")!)).toBe(false);
    expect(isMessageActionsToggleTap(document.querySelector("[data-message]")!)).toBe(true);
    expect(isMessageActionsToggleTap(p)).toBe(true);

    const sel = window.getSelection()!;
    const range = document.createRange();
    range.setStart(p.firstChild!, 0);
    range.setEnd(p.firstChild!, 5);
    sel.removeAllRanges();
    sel.addRange(range);
    expect(isMessageActionsToggleTap(p)).toBe(false);
    sel.removeAllRanges();
    document.body.innerHTML = "";
  });
});
