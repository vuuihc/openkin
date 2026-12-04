// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLayoutEffect } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import AreaRoute from "./AreaRoute";

type Commit = { page: string; motion: string | null };
let commits: Commit[] = [];

function Page({ name }: { name: string }) {
  useLayoutEffect(() => {
    commits.push({ page: name, motion: document.querySelector(".kin-route")?.getAttribute("data-motion") ?? null });
  }, [name]);
  return <div data-testid={`page-${name}`}>{name}</div>;
}

function Nav() {
  const navigate = useNavigate();
  return (
    <>
      <button onClick={() => navigate("/tasks/t1")}>open-task-1</button>
      <button onClick={() => navigate("/tasks/t2")}>open-task-2</button>
      <button onClick={() => navigate("/routines")}>open-routines</button>
      <button onClick={() => navigate("/settings?tab=agents")}>open-agents-tab</button>
      <button onClick={() => navigate(-1)}>go-back</button>
    </>
  );
}

function renderShell(initialEntry = "/sessions", emptyTask = false) {
  function Shell() {
    const location = useLocation();
    return (
      <div data-pathname={location.pathname}>
        <div data-testid="sentinel" />
        <Nav />
        <AreaRoute>
          <Routes>
            <Route path="/sessions" element={<Page name="sessions" />} />
            <Route path="/tasks/:id" element={emptyTask ? null : <Page name="task" />} />
            <Route path="/routines" element={<Page name="routines" />} />
            <Route path="/settings" element={<Page name="settings" />} />
          </Routes>
        </AreaRoute>
      </div>
    );
  }
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <Shell />
    </MemoryRouter>,
  );
}

const wrapper = () => document.querySelector<HTMLElement>(".kin-route")!;

function stubMotion(reduced: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: reduced && query.includes("prefers-reduced-motion"),
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
}

beforeEach(() => {
  commits = [];
  stubMotion(false);
});
afterEach(() => vi.unstubAllGlobals());

describe("AreaRoute", () => {
  it.each([
    [false, "push", "pop", "area"],
    [true, "fade", "fade", "fade"],
  ])("sets motion kind before commit (reducedMotion=%s)", (reduced, pushMotion, popMotion, areaMotion) => {
    stubMotion(reduced);
    renderShell();
    const sentinel = screen.getByTestId("sentinel");
    expect(wrapper().getAttribute("data-motion")).toBe("none");
    commits = [];

    fireEvent.click(screen.getByRole("button", { name: "open-task-1" }));
    expect(wrapper().getAttribute("data-motion")).toBe(pushMotion);
    expect(commits).toEqual([{ page: "task", motion: pushMotion }]);
    expect(screen.queryByTestId("page-sessions")).toBeNull();
    expect(document.querySelectorAll(".kin-route > *")).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "go-back" }));
    expect(wrapper().getAttribute("data-motion")).toBe(popMotion);
    expect(commits.at(-1)).toEqual({ page: "sessions", motion: popMotion });

    fireEvent.click(screen.getByRole("button", { name: "open-task-1" }));
    fireEvent.click(screen.getByRole("button", { name: "open-task-2" }));
    expect(wrapper().getAttribute("data-motion")).toBe("none");
    expect(document.querySelectorAll("[data-testid^='page-']")).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: "open-routines" }));
    expect(wrapper().getAttribute("data-motion")).toBe(areaMotion);
    expect(commits.at(-1)).toEqual({ page: "routines", motion: areaMotion });
    expect(screen.getByTestId("sentinel")).toBe(sentinel);
  });

  it("ignores query-only changes and collapses wrapper when route renders null", () => {
    const queryView = renderShell("/settings");
    commits = [];
    fireEvent.click(screen.getByRole("button", { name: "open-agents-tab" }));
    expect(screen.getByTestId("page-settings")).toBeTruthy();
    expect(wrapper().getAttribute("data-motion")).toBe("none");
    expect(commits).toEqual([]);
    queryView.unmount();

    renderShell("/sessions", true);
    fireEvent.click(screen.getByRole("button", { name: "open-task-1" }));
    expect(wrapper().matches(":empty")).toBe(true);
    expect(wrapper().classList.contains("empty:hidden")).toBe(true);
    expect(wrapper().getAttribute("data-motion")).toBe("push");

    commits = [];
    fireEvent.click(screen.getByRole("button", { name: "go-back" }));
    expect(wrapper().childNodes.length).toBeGreaterThan(0);
    expect(commits).toEqual([{ page: "sessions", motion: "pop" }]);
  });
});
