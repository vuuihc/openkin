// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ConsoleReady, markConsoleInteractive } from "./consoleInteractive";
import type { KinDesktopAPI } from "./desktop";

const bridge = (mark: () => void): KinDesktopAPI => ({
  isDesktop: true,
  platform: "darwin",
  selectDirectory: async () => null,
  markConsoleInteractive: mark,
});

afterEach(() => {
  delete (window as { kinDesktop?: KinDesktopAPI }).kinDesktop;
});

function Probe({ onRender }: { onRender: () => void }): null {
  onRender();
  return null;
}

describe("ConsoleReady", () => {
  it("no-ops outside desktop, invokes bridge once after first commit, and swallows bridge errors", () => {
    expect(() => render(<ConsoleReady />)).not.toThrow();
    expect(() => markConsoleInteractive()).not.toThrow();

    const order: string[] = [];
    const mark = vi.fn(() => void order.push("mark"));
    window.kinDesktop = bridge(mark);
    render(<><ConsoleReady /><Probe onRender={() => order.push("render")} /><span>console</span></>);
    expect(order).toEqual(["render", "mark"]);
    expect(mark).toHaveBeenCalledTimes(1);

    const boom = vi.fn(() => { throw new Error("bridge gone"); });
    window.kinDesktop = bridge(boom);
    render(<><ConsoleReady /><span>alive</span></>);
    expect(boom).toHaveBeenCalledTimes(1);
    expect(screen.getByText("alive")).toBeTruthy();
    expect(() => markConsoleInteractive()).not.toThrow();
  });
});
