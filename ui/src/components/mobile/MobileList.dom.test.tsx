// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { fireEvent, render } from "@testing-library/react";
import { MobileScreen } from "./MobileList";

const ROW_HEIGHT = 60;
const VIEWPORT = 200;
const SAVED = 240;
let contentHeight = 0;
let scrollTop = 0;
const observers: Array<{ callback: ResizeObserverCallback; targets: Set<Element> }> = [];

globalThis.ResizeObserver = class {
  readonly callback: ResizeObserverCallback;
  readonly targets = new Set<Element>();
  constructor(cb: ResizeObserverCallback) { this.callback = cb; observers.push(this); }
  observe(t: Element) { this.targets.add(t); }
  unobserve(t: Element) { this.targets.delete(t); }
  disconnect() { this.targets.clear(); }
} as unknown as typeof ResizeObserver;

Object.defineProperty(HTMLElement.prototype, "scrollHeight", { configurable: true, get: () => contentHeight });
Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => VIEWPORT });
Object.defineProperty(HTMLElement.prototype, "scrollTop", {
  configurable: true,
  get: () => scrollTop,
  set: (v: number) => { scrollTop = Math.max(0, Math.min(v, Math.max(0, contentHeight - VIEWPORT))); },
});

const grow = (rows: number) => {
  contentHeight = rows * ROW_HEIGHT;
  for (const o of observers) {
    if ([...o.targets].some((t) => !t.hasAttribute("data-phone-scroll"))) o.callback([], o as unknown as ResizeObserver);
  }
};
const listNode = (rows: number, when: unknown = rows) => (
  <MobileScreen scrollKey="kin.listScroll" scrollWhen={when}>
    {Array.from({ length: rows }, (_, i) => <div key={i} style={{ height: ROW_HEIGHT }}>row {i}</div>)}
  </MobileScreen>
);
const mount = (rows: number, when: unknown = rows) => {
  contentHeight = rows * ROW_HEIGHT;
  scrollTop = 0;
  const view = render(listNode(rows, when));
  return { view, body: view.container.querySelector<HTMLElement>("[data-phone-scroll]")! };
};
const collapse = (body: HTMLElement) => { contentHeight = 0; scrollTop = 0; fireEvent.scroll(body); };
const stored = () => sessionStorage.getItem("kin.listScroll");

beforeEach(() => {
  sessionStorage.clear();
  contentHeight = 0;
  scrollTop = 0;
  observers.length = 0;
});

describe("MobileScreen keyed scroll preservation", () => {
  it("restores scroll across remounts, skips short lists, retries on ResizeObserver growth, and flushes throttled writes on unmount", () => {
    const first = mount(10);
    first.body.scrollTop = SAVED;
    fireEvent.scroll(first.body);
    first.view.unmount();
    expect(stored()).toBe(String(SAVED));

    const short = mount(2);
    expect(short.body.scrollTop).toBe(0);
    short.view.unmount();
    expect(stored()).toBe(String(SAVED));

    const delayed = mount(2, 10);
    expect(delayed.body.scrollTop).toBe(0);
    grow(10);
    expect(delayed.body.scrollTop).toBe(SAVED);
    delayed.body.scrollTop = 80;
    fireEvent.scroll(delayed.body);
    grow(12);
    expect(delayed.body.scrollTop).toBe(80);
    delayed.view.unmount();

    const clampedTouch = mount(2, 10);
    fireEvent.pointerDown(clampedTouch.body);
    grow(10);
    expect(clampedTouch.body.scrollTop).toBe(0);
    clampedTouch.view.unmount();
    expect(stored()).toBe("80");

    const preClamp = mount(10);
    preClamp.body.scrollTop = SAVED;
    fireEvent.scroll(preClamp.body);
    scrollTop = 0;
    preClamp.view.unmount();
    expect(stored()).toBe(String(SAVED));

    const throttled = mount(10);
    fireEvent.scroll(throttled.body);
    throttled.body.scrollTop = 300;
    fireEvent.scroll(throttled.body);
    expect(stored()).not.toBe("300");
    scrollTop = 0;
    throttled.view.unmount();
    expect(stored()).toBe("300");
  });

  it("ignores collapsed-body clamps across Back/forward swaps while letting explicit wheel/touch scrolls to 0 win", () => {
    const save345 = () => {
      const f = mount(10);
      f.body.scrollTop = 345;
      fireEvent.scroll(f.body);
      f.view.unmount();
    };

    save345();
    const kept = mount(10);
    expect(kept.body.scrollTop).toBe(345);
    fireEvent.pointerDown(kept.body);
    fireEvent.pointerUp(kept.body);
    collapse(kept.body);
    expect(stored()).toBe("345");
    grow(10);
    expect(kept.body.scrollTop).toBe(345);
    kept.view.unmount();

    save345();
    const back = mount(0, -1);
    grow(10);
    expect(back.body.scrollTop).toBe(345);
    collapse(back.body);
    back.view.rerender(listNode(14, 14));
    grow(14);
    expect(back.body.scrollTop).toBe(345);
    expect(stored()).toBe("345");
    back.view.unmount();

    for (const gesture of ["wheel", "touch"] as const) {
      save345();
      const reader = mount(10);
      if (gesture === "wheel") fireEvent.wheel(reader.body);
      else {
        fireEvent.pointerDown(reader.body);
        fireEvent.pointerCancel(reader.body);
      }
      reader.body.scrollTop = 0;
      fireEvent.scroll(reader.body);
      expect(stored()).toBe("0");
      grow(12);
      expect(reader.body.scrollTop).toBe(0);
      reader.view.unmount();
    }
  });
});
