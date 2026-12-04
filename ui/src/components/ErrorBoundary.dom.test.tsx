// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ErrorBoundary from "./ErrorBoundary";

function Boom(): null {
  throw new Error("bad payload");
}

describe("ErrorBoundary", () => {
  afterEach(() => vi.restoreAllMocks());

  it("handles null fallback, default recovery alert, and resetKey recovery", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const empty = render(<ErrorBoundary fallback={null}><Boom /></ErrorBoundary>);
    expect(empty.container.innerHTML).toBe("");
    empty.unmount();

    const alertView = render(<ErrorBoundary><Boom /></ErrorBoundary>);
    expect(screen.getByRole("alert")).toBeTruthy();
    alertView.unmount();

    const { rerender } = render(<ErrorBoundary fallback={null} resetKey="a"><Boom /></ErrorBoundary>);
    expect(document.body.textContent).toBe("");
    rerender(<ErrorBoundary fallback={null} resetKey="b"><p>recovered</p></ErrorBoundary>);
    expect(screen.getByText("recovered")).toBeTruthy();
  });
});
