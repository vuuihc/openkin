// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listRoutines, type Routine } from "../api/client";
import { setLocale } from "../i18n";
import { canLeaveScreen, resetLeaveGuard } from "../lib/leaveGuard";
import RoutinesPage from "./RoutinesPage";

const mocks = vi.hoisted(() => ({
  machines: [] as Array<{
    id: string;
    label: string;
    isSelf: boolean;
    online: boolean;
    roots: string[];
    agents: Array<{ id: string; name: string; installed: boolean; available: boolean }>;
  }>,
  agents: [] as Array<{ id: string; name: string; installed: boolean; available: boolean }>,
}));

const routine = {
  id: "routine-1",
  cwd: "/work/alpha",
  agent: "kin",
  permission_mode: "ask",
  prompt: "Review new PRs",
  interval_secs: 86400,
  enabled: true,
  next_due_at: 4,
  consec_failures: 0,
  created_at: 1,
  updated_at: 2,
  title: "Morning review",
  missed_run_policy: "coalesce",
  lane: "main",
} as unknown as Routine;

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client")>();
  return {
    ...actual,
    isAuthenticated: vi.fn(() => true),
    listRoutines: vi.fn(),
    getRoutine: vi.fn(async () => routine),
    listRoutineRuns: vi.fn(async () => ({ routines: [], runs: [], has_more: false })),
    listTasks: vi.fn(async () => []),
    previewRoutine: vi.fn(async () => ({ next_due_at: 0 })),
    markAllRoutineRunsRead: vi.fn(async () => ({ marked: 0 })),
  };
});

vi.mock("../hooks/useMachines", () => ({
  useMachines: () => ({
    machines: mocks.machines,
    agents: mocks.agents,
    loading: false,
    failed: false,
    refresh: vi.fn(),
  }),
}));
vi.mock("../hooks/useSlowHint", () => ({ useSlowHint: () => false }));
vi.mock("../hooks/useRoutinePreview", () => ({ useRoutinePreview: () => null }));
vi.mock("../components/ui/SheetSelect", () => ({
  default: (props: { options: Array<{ id: string; label: string }>; onChange: (id: string) => void }) => (
    <div data-testid="machine-picker">
      {props.options.map((option) => (
        <button
          key={option.id}
          type="button"
          data-testid={`machine-option-${option.id}`}
          onClick={() => props.onChange(option.id)}
        >
          {option.label}
        </button>
      ))}
    </div>
  ),
}));

function viewport(wide: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(min-width: 768px)" ? wide : false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
}

function browserAt(entries: string[], wide = true) {
  viewport(wide);
  window.history.replaceState({ idx: 0 }, "", entries[0]);
  entries.slice(1).forEach((url, index) => window.history.pushState({ idx: index + 1 }, "", url));
  return render(
    <BrowserRouter>
      <Routes>
        <Route path="/" element={<RoutinesPage />} />
        <Route path="/sessions" element={<div>list page</div>} />
        <Route path="/routines" element={<RoutinesPage />} />
      </Routes>
    </BrowserRouter>,
  );
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  resetLeaveGuard();
  setLocale("en");
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState({ idx: 0 }, "", "/");
  mocks.machines = [
    {
      id: "desktop-hub",
      label: "hub",
      isSelf: true,
      online: true,
      roots: ["/work/alpha"],
      agents: [{ id: "kin", name: "Kin", installed: true, available: true }],
    },
  ];
  mocks.agents = [{ id: "kin", name: "Kin", installed: true, available: true }];
  vi.mocked(listRoutines).mockReset().mockResolvedValue({ routines: [routine], has_more: false });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the routines form's leave guard", () => {
  it.each(["create", "edit"] as const)(
    "asks before closing a dirty %s form and lets Back trigger it",
    async (mode) => {
      const user = userEvent.setup();
      browserAt(["/"]);
      if (mode === "create") {
        await user.click(await screen.findByRole("button", { name: "New routine" }));
        await user.type(screen.getByPlaceholderText(/Review new PRs since yesterday/), "Check the queue");
      } else {
        await user.click(await screen.findByRole("button", { name: /^Edit Morning review/ }));
        const title = screen.getByDisplayValue("Morning review");
        await user.clear(title);
        await user.type(title, "Changed title");
      }

      const value = mode === "create" ? "Check the queue" : "Changed title";
      const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
      await user.click(within(document.getElementById("routine-form")!).getByRole("button", { name: "Cancel" }));
      expect(confirm).toHaveBeenCalledWith("Discard the unsaved routine?");
      expect(screen.getByDisplayValue(value)).toBeTruthy();
      expect(canLeaveScreen()).toBe(false);

      if (mode === "create") {
        await waitFor(() => expect(window.history.state?.kinLeaveGuard).toEqual(expect.any(String)));
        act(() => window.history.back());
        await waitFor(() => expect(confirm).toHaveBeenCalledTimes(2));
        expect(window.location.pathname).toBe("/");
        expect(screen.getByDisplayValue(value)).toBeTruthy();
      }

      confirm.mockReturnValue(true);
      expect(canLeaveScreen()).toBe(true);
      await user.click(within(document.getElementById("routine-form")!).getByRole("button", { name: "Cancel" }));
      await waitFor(() => expect(screen.queryByDisplayValue(value)).toBeNull());
    },
  );

  it("does not let deferred autofocus steal a prompt the reader has already chosen", async () => {
    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => {
      frames.push(cb);
      return frames.length;
    });
    const user = userEvent.setup();
    browserAt(["/"]);
    await user.click(await screen.findByRole("button", { name: "New routine" }));
    const prompt = screen.getByPlaceholderText(/Review new PRs since yesterday/) as HTMLTextAreaElement;
    await user.click(prompt);
    await user.type(prompt, "Keep me");
    act(() => {
      for (const frame of frames.splice(0)) frame(0);
    });
    expect(document.activeElement).toBe(prompt);
    expect(prompt.value).toBe("Keep me");
  });
});

describe("a routine machine switch on real browser history", () => {
  beforeEach(() => {
    mocks.machines = [
      { id: "hub", label: "Hub", isSelf: true, online: true, roots: [], agents: [] },
      { id: "dev-a", label: "Machine A", isSelf: false, online: true, roots: [], agents: [] },
      { id: "dev-b", label: "Machine B", isSelf: false, online: true, roots: [], agents: [] },
    ];
    mocks.agents = [];
    vi.mocked(listRoutines).mockImplementation(async (_params?: unknown, device?: string) => ({
      routines: [
        {
          ...routine,
          id: device === "dev-b" ? "routine-b" : "routine-a",
          title: device === "dev-b" ? "Machine B routine" : "Machine A routine",
          cwd: device === "dev-b" ? "/work/b" : "/work/a",
        },
      ],
      next_cursor: "",
      has_more: false,
    }));
  });

  it.each([
    { wide: false, expectedIdxAfterSwitch: 1, backPath: "/sessions", backSearch: "", backTitle: null },
    {
      wide: true,
      expectedIdxAfterSwitch: 2,
      backPath: "/routines",
      backSearch: "?device=dev-a",
      backTitle: "Machine A routine",
    },
  ])(
    "machine switch history on wide=$wide",
    async ({ wide, expectedIdxAfterSwitch, backPath, backSearch, backTitle }) => {
      const user = userEvent.setup();
      browserAt(["/sessions", "/routines?device=dev-a"], wide);
      await screen.findByText("Machine A routine");
      expect(window.history.state.idx).toBe(1);

      await user.click(screen.getByTestId("machine-option-dev-b"));
      await waitFor(() => expect(window.location.search).toBe("?device=dev-b"));
      expect(await screen.findByText("Machine B routine")).toBeTruthy();
      expect(window.history.state.idx).toBe(expectedIdxAfterSwitch);

      act(() => window.history.back());
      await waitFor(() => {
        expect(window.location.pathname).toBe(backPath);
        expect(window.location.search).toBe(backSearch);
      });
      if (backTitle) expect(await screen.findByText(backTitle)).toBeTruthy();
    },
  );
});
