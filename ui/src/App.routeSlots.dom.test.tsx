// @vitest-environment jsdom
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { useSyncExternalStore } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { setLocale } from "./i18n";
import AreaRoute from "./components/layout/AreaRoute";
import TaskSessionHost from "./pages/TaskSessionHost";

const live = vi.hoisted(() => {
  const listeners = new Set<() => void>(), state = { version: 0, list: [] as unknown[] };
  return {
    state, subscribe: (l: () => void) => { listeners.add(l); return () => listeners.delete(l); },
    version: () => state.version, reset: (list: unknown[]) => { state.version = 0; state.list = list; },
  };
});
const makeTask = (id: string) => ({
  id, title: `Conversation ${id}`, status: "succeeded", agent: "kin", cwd: "/work",
  prompt: `Conversation ${id}`, tokens_in: 0, tokens_out: 0, event_epoch: 0, created_at: 1, finished_at: 2,
});

vi.mock("./api/useLiveResources", () => ({
  useTaskList: () => { useSyncExternalStore(live.subscribe, live.version, live.version); return { data: live.state.list, loading: false, error: null, loaded: true }; },
  usePendingResources: () => ({ data: { approvals: [], questions: [] } }),
  useTaskResource: (id: string, enabled = true) => {
    useSyncExternalStore(live.subscribe, live.version, live.version);
    return { loaded: enabled, error: null, data: { task: enabled ? makeTask(id) : null, events: [], deleted: false } };
  },
}));
vi.mock("./hooks/useMachines", () => ({ useMachines: () => ({ machines: [], agents: [], loading: false, failed: false, refresh: vi.fn() }) }));
vi.mock("./hooks/useAgentRoles", () => ({ useAgentRoles: () => [] }));
vi.mock("./pages/TaskDetailPage", () => ({ default: ({ taskId }: { taskId: string }) => <div data-testid="local-detail">{taskId}</div> }));

const contributes = (el: HTMLElement) =>
  el.classList.contains("flex-1") && !el.classList.contains("hidden") && !(el.matches(":empty") && el.classList.contains("empty:hidden"));

function renderAt(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <main className="kin-main flex-1 min-h-0 overflow-hidden flex flex-col">
        <TaskSessionHost />
        <AreaRoute><Routes><Route path="/sessions" element={<div data-testid="sessions-page">sessions</div>} /><Route path="/tasks/:id" element={null} /></Routes></AreaRoute>
      </main>
    </MemoryRouter>,
  );
  const main = document.querySelector<HTMLElement>("main.kin-main");
  if (!main) throw new Error("no main.kin-main column");
  return Array.from(main.children) as HTMLElement[];
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("matchMedia", (media: string) => ({
    matches: false, media, onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
  }));
  setLocale("en");
  localStorage.clear();
  live.reset([makeTask("task-1")]);
});

describe("main.kin-main's two slots", () => {
  it("gives the live chat the column on /tasks/:id", () => {
    const taskView = renderAt("/tasks/task-1");
    expect(taskView).toHaveLength(2);
    const [host1, route1] = taskView;
    expect(within(host1).getByTestId("local-detail").textContent).toBe("task-1");
    expect(host1.classList.contains("hidden")).toBe(false);
    expect(host1.classList.contains("flex-1")).toBe(true);
    expect(route1).toBe(document.querySelector(".kin-route"));
    expect(route1.childNodes).toHaveLength(0);
    expect(route1.matches(":empty")).toBe(true);
    expect(route1.classList.contains("empty:hidden")).toBe(true);
    expect(taskView.map(contributes)).toEqual([true, false]);
  });

  it("hides the session host on /sessions when no conversation is open", () => {
    const listView = renderAt("/sessions");
    expect(listView).toHaveLength(2);
    const [host2, route2] = listView;
    expect(host2.classList.contains("hidden")).toBe(true);
    expect(within(route2).getByTestId("sessions-page")).toBeTruthy();
    expect(route2.matches(":empty")).toBe(false);
    expect(route2.classList.contains("empty:hidden")).toBe(true);
    expect(listView.map(contributes)).toEqual([false, true]);
  });

  it("collapses an empty route wrapper from CSS, not only from its class list", () => {
    const base = [process.cwd(), join(process.cwd(), "ui")].find((b) => existsSync(join(b, "src/index.css")));
    if (!base) throw new Error("cannot find src/index.css");
    expect(readFileSync(join(base, "src/index.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, ""))
      .toMatch(/\.kin-route:empty\s*\{\s*display:\s*none\s*;?\s*\}/);
  });
});
