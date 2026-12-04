// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, waitFor } from "@testing-library/react";
import { BrowserRouter, useLocation, useNavigate, type Location, type NavigateFunction } from "react-router-dom";
import { useEffect } from "react";
import { lastListUrl, listUrlFor, notePhoneLocation, phonePush, phoneTabUrl, resetPhoneNavigation, returnListUrl } from "./phoneNavigation";
import { synthesizePhoneParent } from "./phoneDeepLinkParent";

let current: { navigate: NavigateFunction; location: Location } | null = null;
function Probe() {
  const navigate = useNavigate();
  const location = useLocation();
  current = { navigate, location };
  useEffect(() => notePhoneLocation(location), [location]);
  return null;
}

async function mountAt(url?: string) {
  if (url !== undefined) window.history.replaceState({ idx: 0 }, "", url);
  current = null;
  const mounted = render(<BrowserRouter><Probe /></BrowserRouter>);
  await waitFor(() => expect(current).not.toBeNull());
  return mounted;
}
const pushPhone = (to: string, opts: { replace?: boolean; phone?: boolean; state?: unknown } = {}) =>
  act(() => phonePush(current!.navigate, current!.location, to, { phone: true, ...opts }));
const waitPath = (pathname: string) => waitFor(() => expect(window.location.pathname).toBe(pathname));
const backTo = async (pathname: string) => { act(() => window.history.back()); await waitPath(pathname); };
const marker = () => (window.history.state as { usr?: Record<string, unknown> } | null)?.usr?.kinListParent as { token: string; parentIdx: number | null };

function viewport(wide = false) {
  vi.stubGlobal("matchMedia", (q: string) => ({
    matches: q === "(min-width: 768px)" && wide, media: q, onchange: null,
    addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: vi.fn(),
  }));
}

beforeEach(() => {
  resetPhoneNavigation();
  window.history.replaceState({ idx: 0 }, "", "/");
  sessionStorage.clear();
  current = null;
  vi.unstubAllGlobals();
  viewport(false);
});

describe("phone list parent navigation", () => {
  it("stamps list parent, replaces child-to-child, and pops back to list with query intact", async () => {
    const mounted = await mountAt("/sessions?search=alpha");
    pushPhone("/projects/p1");
    await waitPath("/projects/p1");
    expect(window.history.state.idx).toBe(1);
    expect(marker()).toMatchObject({ token: expect.any(String), parentIdx: 0 });
    pushPhone("/tasks/t1");
    await waitPath("/tasks/t1");
    expect(window.history.state.idx).toBe(1);
    await backTo("/sessions");
    expect([window.location.search, window.history.state.idx]).toEqual(["?search=alpha", 0]);
    mounted.unmount();
  });

  it("pops back to existing list or replaces same-view list pushes instead of stacking", async () => {
    const mounted = await mountAt("/sessions");
    pushPhone("/sessions?search=beta");
    await waitFor(() => expect(window.location.search).toBe("?search=beta"));
    expect(window.history.state.idx).toBe(0);
    pushPhone("/projects/p1");
    await waitPath("/projects/p1");
    pushPhone("/sessions");
    await waitPath("/sessions");
    expect(window.history.state.idx).toBe(0);
    mounted.unmount();
  });

  it("keeps ordinary history on desktop and ignores positive index root peers", async () => {
    const mounted = await mountAt("/sessions");
    pushPhone("/projects/p1", { phone: false });
    await waitPath("/projects/p1");
    pushPhone("/tasks/t1", { phone: false });
    await waitPath("/tasks/t1");
    expect(window.history.state.idx).toBe(2);
    mounted.unmount();

    const rMounted = await mountAt("/routines");
    act(() => current!.navigate("/tasks/t0"));
    await waitPath("/tasks/t0");
    pushPhone("/sessions");
    await waitPath("/sessions");
    expect(window.history.state.idx).toBe(1);
    rMounted.unmount();
  });

  it("synthesizes one list parent on cold detail and recognizes pre-router synthesized parent", async () => {
    const cold = await mountAt("/projects/p1");
    pushPhone("/tasks/t1");
    await waitPath("/tasks/t1");
    expect(window.history.state.idx).toBe(1);
    await backTo("/sessions");
    expect(window.history.state.idx).toBe(0);
    cold.unmount();

    window.history.replaceState({ idx: 0 }, "", "/projects/p1");
    expect(synthesizePhoneParent()).toBe(true);
    expect(marker().parentIdx).toBe(0);
    const mounted = await mountAt();
    pushPhone("/tasks/t1");
    await waitPath("/tasks/t1");
    expect(window.history.state.idx).toBe(1);
    await backTo("/sessions");
    mounted.unmount();
  });
});

describe("marker durability & phone tab URLs", () => {
  it("preserves parent marker across reload (with or without storage) and Back/Forward", async () => {
    const mounted = await mountAt("/sessions");
    pushPhone("/projects/p1");
    await waitPath("/projects/p1");
    const before = marker();
    mounted.unmount();

    resetPhoneNavigation({ keepStorage: true });
    const reloaded = await mountAt();
    expect(marker().token).toBe(before.token);
    reloaded.unmount();

    resetPhoneNavigation();
    sessionStorage.clear();
    const noStorage = await mountAt();
    expect(marker().token).toBe(before.token);
    await backTo("/sessions");
    act(() => current!.navigate("/sessions?search=beta", { replace: true }));
    await waitFor(() => expect(window.location.search).toBe("?search=beta"));
    act(() => window.history.forward());
    await waitPath("/projects/p1");
    pushPhone("/tasks/t1");
    await waitPath("/tasks/t1");
    await backTo("/sessions");
    expect(window.location.search).toBe("?search=beta");
    noStorage.unmount();
  });

  it("keeps archived root filters across Back and Forward", async () => {
    window.history.replaceState({ idx: 0 }, "", "/sessions?scope=archived");
    expect(synthesizePhoneParent()).toBe(false);
    const mounted = await mountAt();
    pushPhone("/tasks/t1");
    await waitPath("/tasks/t1");
    await backTo("/sessions");
    expect(window.location.search).toBe("?scope=archived");
    act(() => window.history.forward());
    await waitPath("/tasks/t1");
    await backTo("/sessions");
    expect(window.location.search).toBe("?scope=archived");
    mounted.unmount();
  });

  it("rejects copied markers on deeper entries and forgets replaced list records", async () => {
    const mounted = await mountAt("/sessions");
    pushPhone("/projects/p1");
    await waitPath("/projects/p1");
    const copied = (window.history.state as { usr?: unknown }).usr;
    act(() => current!.navigate("/projects/p2", { state: copied }));
    await waitPath("/projects/p2");
    pushPhone("/tasks/t1");
    await waitPath("/tasks/t1");
    expect(window.history.state.idx).toBe(3);
    await backTo("/sessions");
    expect(window.history.state.idx).toBe(2);
    mounted.unmount();

    resetPhoneNavigation();
    const m2 = await mountAt("/sessions");
    pushPhone("/projects/p1");
    await waitPath("/projects/p1");
    await backTo("/sessions");
    act(() => current!.navigate("/settings", { replace: true }));
    await waitPath("/settings");
    pushPhone("/tasks/t1");
    await waitPath("/tasks/t1");
    expect(window.history.state.idx).toBe(1);
    m2.unmount();
  });

  it("remembers phone tab URLs, refuses wrong-root URLs, and strips transient agent query", () => {
    notePhoneLocation({ pathname: "/routines", search: "?device=m2" });
    notePhoneLocation({ pathname: "/settings", search: "?tab=providers" });
    notePhoneLocation({ pathname: "/settings", search: "?tab=operations" });
    expect([phoneTabUrl("routines"), phoneTabUrl("agents"), phoneTabUrl("settings"), phoneTabUrl("sessions")]).toEqual([
      "/routines?device=m2", "/settings?tab=operations", "/settings?tab=providers", "/sessions",
    ]);

    sessionStorage.setItem("kin.phoneTabUrls", JSON.stringify({ settings: "/settings?tab=operations", agents: "/settings#x", routines: "/routines/today?device=m2" }));
    expect([phoneTabUrl("settings"), phoneTabUrl("agents"), phoneTabUrl("routines")]).toEqual(["/settings", "/agents", "/routines"]);

    const search = "?q=prefill&project=p-alpha&routine=r1&scope=archived&status=running&search=note";
    const narrowed = "/sessions?search=note&status=running&scope=archived&routine=r1&project=p-alpha";
    expect([listUrlFor(search), returnListUrl({ pathname: "/sessions", search })]).toEqual([narrowed, narrowed]);
    notePhoneLocation({ pathname: "/sessions", search: "?agent=s1" });
    expect(lastListUrl()).toBe("/sessions");
    notePhoneLocation({ pathname: "/sessions", search: "?agent=s1&attention=needs-you" });
    expect(lastListUrl()).toBe("/sessions?attention=needs-you");
  });
});
