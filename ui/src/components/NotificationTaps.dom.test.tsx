// @vitest-environment jsdom
import { useEffect, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { BrowserRouter, Link, MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { useLeaveGuard } from "../hooks/useLeaveGuard";
import { resetLeaveGuard } from "../lib/leaveGuard";
import {
  forgetNativeDevice,
  forgetPendingNativeDelete,
  rememberedNativeDevice,
  rememberPendingNativeDelete,
  type NativePushApi,
  type NativePushPlugin,
} from "../lib/nativePush";
import { NOTIFICATION_EVENT, type NotificationTapSource } from "../lib/notificationRoute";
import { notePhoneLocation, resetPhoneNavigation } from "../lib/phoneNavigation";
import { resetSheetExits } from "../lib/sheetExit";
import { useAppStore } from "../store/appStore";
import Sheet from "./mobile/Sheet";
import NotificationTaps from "./NotificationTaps";

const h = vi.hoisted(() => ({
  state: { current: { loaded: true, data: { approvals: [] as { id: string }[], questions: [] as { id: string }[] } } },
  refreshPending: vi.fn(),
  clearDelivered: vi.fn(),
  delivered: vi.fn(),
}));

vi.mock("../api/useLiveResources", () => ({ usePendingResources: () => h.state.current }));
vi.mock("../api/liveResources", () => ({ liveResources: { refreshPending: h.refreshPending } }));
vi.mock("../lib/nativePush", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/nativePush")>();
  return { ...actual, clearDeliveredNotification: h.clearDelivered, deliveredNotificationTargets: h.delivered };
});

beforeEach(() => {
  h.state.current = { loaded: true, data: { approvals: [], questions: [] } };
  h.refreshPending.mockReset();
  h.clearDelivered.mockReset();
  h.delivered.mockReset().mockResolvedValue([]);
  forgetNativeDevice();
  forgetPendingNativeDelete();
  useAppStore.setState({ auth: { status: "ok" } });
  resetLeaveGuard();
  resetPhoneNavigation();
  resetSheetExits();
  vi.unstubAllGlobals();
});

const tap = (url: string) => window.dispatchEvent(new CustomEvent(NOTIFICATION_EVENT, { detail: { url } }));
const stubWide = (wide: boolean) =>
  vi.stubGlobal("matchMedia", (q: string) => ({
    matches: wide && q === "(min-width: 768px)", media: q, onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
  }));

function mountMem(source: NotificationTapSource | null, onRender: () => void = () => {}) {
  function Tracked() {
    const loc = useLocation();
    onRender();
    return <div data-testid="location">{loc.pathname + loc.search}</div>;
  }
  const tree = () => (
    <MemoryRouter initialEntries={["/"]}>
      <NotificationTaps source={source} />
      <Link to="/settings">settings</Link>
      <Routes><Route path="*" element={<Tracked />} /></Routes>
    </MemoryRouter>
  );
  const view = render(tree());
  return { ...view, rerenderTree: () => view.rerender(tree()) };
}

describe("NotificationTaps", () => {
  const plugin = (): NativePushPlugin => ({
    permission: vi.fn(async () => ({ status: "granted" as const })),
    requestPermission: vi.fn(async () => ({ status: "granted" as const })),
    register: vi.fn(async () => ({ installId: "i1", token: "t1", environment: "sandbox" as const, name: "iPhone" })),
    unregister: vi.fn(async () => undefined),
    openSettings: vi.fn(async () => undefined),
  });
  const pushApi = (events: string[] = []) => ({
    registerPushDevice: vi.fn(async () => { events.push("register"); return { id: "row-new" }; }),
    deletePushDevice: vi.fn(async (id: string) => { events.push(`delete:${id}`); }),
  } satisfies NativePushApi);

  it("flushes pending delete before registering device token, blocks if delete fails, and refreshes on foreground/reconnect", async () => {
    const failApi = pushApi();
    failApi.deletePushDevice.mockRejectedValue(new Error("offline"));
    rememberPendingNativeDelete("row-old");
    const vFail = render(<MemoryRouter initialEntries={["/"]}><NotificationTaps source={null} pushPlugin={plugin()} pushApi={failApi} /></MemoryRouter>);
    await waitFor(() => expect(failApi.deletePushDevice).toHaveBeenCalledWith("row-old"));
    expect(failApi.registerPushDevice).not.toHaveBeenCalled();
    vFail.unmount();

    const events: string[] = [];
    const okApi = pushApi(events);
    render(<MemoryRouter initialEntries={["/"]}><NotificationTaps source={null} pushPlugin={plugin()} pushApi={okApi} /></MemoryRouter>);
    await waitFor(() => expect(okApi.registerPushDevice).toHaveBeenCalledTimes(1));
    expect(events).toEqual(["delete:row-old", "register"]);
    expect(rememberedNativeDevice()).toBe("row-new");

    document.dispatchEvent(new Event("visibilitychange"));
    await waitFor(() => expect(okApi.registerPushDevice).toHaveBeenCalledTimes(2));
    act(() => useAppStore.setState({ reconnectGen: 1 }));
    await waitFor(() => expect(okApi.registerPushDevice).toHaveBeenCalledTimes(3));
  });

  it("drains cold-start/warm taps, dedupes active target, re-allows after leaving, and works without native plugin", async () => {
    const takePendingURL = vi.fn(async () => ({ url: "/tasks/task-1" }));
    let renders = 0;
    const cold = mountMem({ takePendingURL }, () => { renders += 1; });
    await waitFor(() => expect(cold.getByTestId("location").textContent).toBe("/tasks/task-1"));
    const baseRenders = renders;
    tap("/tasks/task-1");
    await waitFor(() => expect(takePendingURL).toHaveBeenCalledTimes(3));
    expect(renders).toBe(baseRenders);
    cold.unmount();

    const warmSpy = vi.fn(async () => null);
    const warm = mountMem({ takePendingURL: warmSpy });
    await waitFor(() => expect(warmSpy).toHaveBeenCalled());
    tap("/inbox?focus=appr-1");
    await waitFor(() => expect(warm.getByTestId("location").textContent).toBe("/inbox?focus=appr-1"));
    await waitFor(() => expect(warmSpy).toHaveBeenCalledTimes(2));
    warm.unmount();

    let nRenders = 0;
    const web = mountMem(null, () => { nRenders += 1; });
    tap("/tasks/task-1");
    await waitFor(() => expect(web.getByTestId("location").textContent).toBe("/tasks/task-1"));
    const afterFirst = nRenders;
    tap("/tasks/task-1");
    await waitFor(() => expect(web.getByTestId("location").textContent).toBe("/tasks/task-1"));
    expect(nRenders).toBe(afterFirst);
    fireEvent.click(web.getByText("settings"));
    await waitFor(() => expect(web.getByTestId("location").textContent).toBe("/settings"));
    tap("/tasks/task-1");
    await waitFor(() => expect(web.getByTestId("location").textContent).toBe("/tasks/task-1"));
  });

  it("clears resolved/leftover pending banners on foreground without clearing non-pending types and respects auth/source", async () => {
    h.state.current = { loaded: true, data: { approvals: [{ id: "still-pending" }, { id: "appr-2" }], questions: [{ id: "q-1" }] } };
    h.delivered.mockResolvedValue([
      { kind: "approval", id: "still-pending" },
      { kind: "approval", id: "handled-elsewhere" },
      { kind: "question", id: "answered-elsewhere" },
      { kind: "task", id: "finished-task" },
      { kind: "routine", id: "routine-report" },
    ]);
    const { rerenderTree, unmount } = mountMem(null);
    await waitFor(() => expect(h.clearDelivered).toHaveBeenCalledTimes(2));
    expect(h.clearDelivered).toHaveBeenCalledWith("approval", "handled-elsewhere");
    expect(h.clearDelivered).toHaveBeenCalledWith("question", "answered-elsewhere");
    h.clearDelivered.mockClear();

    h.state.current = { loaded: true, data: { approvals: [{ id: "still-pending" }], questions: [] } };
    rerenderTree();
    expect(h.clearDelivered).toHaveBeenCalledWith("approval", "appr-2");
    expect(h.clearDelivered).toHaveBeenCalledWith("question", "q-1");
    document.dispatchEvent(new Event("visibilitychange"));
    expect(h.refreshPending).not.toHaveBeenCalled();
    unmount();

    mountMem({ takePendingURL: async () => null }).unmount();
    const withSource = mountMem({ takePendingURL: async () => null });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(h.refreshPending).toHaveBeenCalledTimes(1);
    withSource.unmount();

    h.refreshPending.mockClear();
    useAppStore.setState({ auth: { status: "need_token", reason: "missing" } });
    mountMem({ takePendingURL: async () => null });
    document.dispatchEvent(new Event("visibilitychange"));
    expect(h.refreshPending).not.toHaveBeenCalled();
  });

  function openBrowserApp(entries: string[], source: NotificationTapSource | null) {
    function RouteProbe() {
      const loc = useLocation();
      useEffect(() => notePhoneLocation(loc), [loc]);
      return null;
    }
    function DirtySettings() {
      const [val, setVal] = useState("");
      useLeaveGuard(() => window.confirm("Discard settings draft?"), val.trim() !== "");
      return <input aria-label="settings draft" value={val} onChange={(e) => setVal(e.target.value)} />;
    }
    function SheetPage({ slow = false }: { slow?: boolean }) {
      const [open, setOpen] = useState(true);
      const [closing, setClosing] = useState(false);
      return (
        <Sheet open={open} onClose={() => (slow ? setClosing(true) : setOpen(false))} title="Agents">
          <p>agent rows</p>
          {slow && closing ? <button type="button" onClick={() => setOpen(false)}>finish close</button> : null}
        </Sheet>
      );
    }
    window.history.replaceState({ idx: 0 }, "", entries[0]);
    entries.slice(1).forEach((u, i) => window.history.pushState({ idx: i + 1 }, "", u));
    return render(
      <BrowserRouter>
        <RouteProbe />
        <NotificationTaps source={source} />
        <Routes>
          <Route path="/sessions" element={<div><Link to="/settings">settings</Link><Link to="/agents">agents</Link><Link to="/slow-agents">slow agents</Link></div>} />
          <Route path="/settings" element={<DirtySettings />} />
          <Route path="/agents" element={<SheetPage />} />
          <Route path="/slow-agents" element={<SheetPage slow />} />
          <Route path="/routines" element={<div data-testid="routines-location">{window.location.pathname + window.location.search}</div>} />
          <Route path="/tasks/:id" element={<div>conversation</div>} />
        </Routes>
      </BrowserRouter>,
    );
  }

  it("coordinates leave guard, closes open sheets cleanly before navigation, resolves slow-close tap races, and pushes Mac query", async () => {
    stubWide(false);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    try {
      const guardView = openBrowserApp(["/sessions"], { takePendingURL: async () => null });
      fireEvent.click(await screen.findByText("settings"));
      fireEvent.change(await screen.findByLabelText("settings draft"), { target: { value: "unsaved" } });
      await waitFor(() => expect((window.history.state as { kinLeaveGuard?: string } | null)?.kinLeaveGuard).toBeTruthy());
      tap("/tasks/task-1");
      await waitFor(() => expect(confirm).toHaveBeenCalledWith("Discard settings draft?"));
      expect(window.location.pathname).toBe("/settings");
      confirm.mockReturnValue(true);
      tap("/tasks/task-1");
      await waitFor(() => expect(window.location.pathname).toBe("/tasks/task-1"));
      await act(async () => window.history.back());
      await waitFor(() => expect(window.location.pathname).toBe("/sessions"));
      guardView.unmount();
    } finally {
      confirm.mockRestore();
    }

    const sheetView = openBrowserApp(["/sessions"], { takePendingURL: async () => null });
    fireEvent.click(await screen.findByText("agents"));
    await screen.findByRole("dialog", { name: "Agents" });
    tap("/tasks/task-1");
    await waitFor(() => expect(window.location.pathname).toBe("/tasks/task-1"));
    expect(screen.queryByRole("dialog", { name: "Agents" })).toBeNull();
    await act(async () => window.history.back());
    await waitFor(() => expect(window.location.pathname).toBe("/sessions"));
    sheetView.unmount();

    const raceView = openBrowserApp(["/sessions"], { takePendingURL: async () => null });
    fireEvent.click(await screen.findByText("slow agents"));
    await screen.findByRole("dialog", { name: "Agents" });
    tap("/tasks/task-1");
    await screen.findByRole("button", { name: "finish close" });
    tap("/tasks/task-2");
    fireEvent.click(screen.getByRole("button", { name: "finish close" }));
    await waitFor(() => expect(window.location.pathname).toBe("/tasks/task-2"));
    raceView.unmount();

    let resolveNative!: (v: { url: string }) => void;
    const coldRace = openBrowserApp(["/sessions"], { takePendingURL: vi.fn(() => new Promise<{ url: string }>((r) => { resolveNative = r; })) });
    fireEvent.click(await screen.findByText("slow agents"));
    await screen.findByRole("dialog", { name: "Agents" });
    resolveNative({ url: "/tasks/task-1" });
    await screen.findByRole("button", { name: "finish close" });
    tap("/tasks/task-2");
    fireEvent.click(screen.getByRole("button", { name: "finish close" }));
    await waitFor(() => expect(window.location.pathname).toBe("/tasks/task-2"));
    coldRace.unmount();

    stubWide(true);
    openBrowserApp(["/routines?device=node-a"], { takePendingURL: async () => null });
    tap("/routines?device=node-b");
    await waitFor(() => expect(window.location.search).toBe("?device=node-b"));
    await act(async () => window.history.back());
    await waitFor(() => expect(window.location.search).toBe("?device=node-a"));
  });
});
