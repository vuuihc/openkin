// @vitest-environment jsdom
import { useState, useSyncExternalStore, type ReactNode } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Task, TaskEvent } from "../api/client";
import { setLocale, t } from "../i18n";
import { getFollowUpDraft } from "../lib/followUpDraft";
import { forgetPendingSend, handOffPendingSend } from "../lib/pendingSend";
import { getSessionScroll } from "../lib/sessionScroll";
import { useAppStore } from "../store/appStore";
import TaskDetailPage from "./TaskDetailPage";

const baseTask = {
  id: "task-1", title: "Fix the login bug", status: "running", agent: "kin",
  cwd: "/work/alpha", prompt: "fix it", tokens_in: 0, tokens_out: 0, event_epoch: 0, created_at: 1,
} as unknown as Task;

const store = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  const state = { version: 0, loaded: true, task: null as unknown, events: [] as unknown[], error: null as unknown };
  const notify = () => { state.version += 1; for (const l of listeners) l(); };
  return {
    state,
    subscribe: (l: () => void) => { listeners.add(l); return () => listeners.delete(l); },
    version: () => state.version,
    setEvents(events: unknown[]) { state.events = events; notify(); },
    append(event: unknown) { state.events = [...state.events, event]; notify(); },
    setDetail(next: { loaded?: boolean; task?: unknown; events?: unknown[]; error?: unknown }) {
      if (next.loaded !== undefined) state.loaded = next.loaded;
      if ("task" in next) state.task = next.task;
      if (next.events !== undefined) state.events = next.events;
      if ("error" in next) state.error = next.error;
      notify();
    },
    reset(events: unknown[] = [], loaded = true) { state.loaded = loaded; state.task = null; state.events = events; state.error = null; notify(); },
  };
});

const api = vi.hoisted(() => ({
  followUpPrompt: vi.fn(), queueMode: "never" as "never" | "resolve", queue: [] as unknown[], slow: false, wide: false,
}));
const pendingSnapshot = { loaded: true, error: null, loading: false, data: { approvals: [], questions: [] } };

vi.mock("../api/useLiveResources", () => ({
  useTaskResource: (id: string) => {
    useSyncExternalStore(store.subscribe, store.version, store.version);
    return {
      loaded: store.state.loaded,
      error: store.state.error,
      data: {
        task: store.state.task ?? (store.state.loaded ? { ...baseTask, id } : null),
        events: store.state.loaded ? (store.state.events as TaskEvent[]) : [],
        deleted: false,
      },
      id,
    };
  },
  usePendingResources: () => pendingSnapshot,
}));

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client")>();
  const never = () => new Promise<never>(() => {});
  return {
    ...actual,
    isAuthenticated: () => true, listAgents: never, getTaskUsage: never, getTaskLimitWait: never,
    listQueuedPrompts: () => (api.queueMode === "resolve" ? Promise.resolve(api.queue as never[]) : never()),
    listWorkerSteps: never, followUpPrompt: api.followUpPrompt,
  };
});
vi.mock("../hooks/useMachines", () => ({ useMachines: () => ({ machines: [], loading: false, failed: false }) }));
vi.mock("../hooks/useMinWidth", () => ({ useMinWidth: () => api.wide }));
vi.mock("../hooks/useSlowHint", () => ({ useSlowHint: () => api.slow }));
vi.mock("../components/mobile/MobileHeader", () => ({
  default: ({ title, trailing }: { title?: string; trailing?: ReactNode }) => <div data-testid="mobile-header">{title}{trailing}</div>,
  MobileHeaderButton: ({ label, children }: { label?: string; children?: ReactNode }) => <button type="button" aria-label={label}>{children}</button>,
}));
vi.mock("../components/chat/Composer", () => ({
  default: function ComposerStub({ initialValue = "", placeholder, disabled, focusSignal, onSubmit, onValueChange }: {
    initialValue?: string; placeholder?: string; disabled?: boolean; focusSignal?: number;
    onSubmit: (text: string) => unknown; onValueChange?: (value: string) => void;
  }) {
    const [value, setValue] = useState(initialValue);
    return (
      <form data-testid="composer" data-disabled={String(Boolean(disabled))} onSubmit={(e) => { e.preventDefault(); void Promise.resolve(onSubmit("hello")).catch(() => {}); }}>
        <textarea data-testid="composer-input" placeholder={placeholder} disabled={disabled} value={value}
          onChange={(e) => { setValue(e.target.value); onValueChange?.(e.target.value); }} />
        <button type="button" data-testid="send" data-focus-signal={String(focusSignal ?? 0)} disabled={disabled}
          onClick={() => void Promise.resolve(onSubmit("hello")).catch(() => {})}>send</button>
      </form>
    );
  },
}));
type MockImage = { name: string; src: string };
vi.mock("../components/chat/ChatStream", () => ({
  default: ({ loading, events, pendingUserMessages, fallbackUserPromptImages }: {
    loading?: boolean;
    events?: readonly { seq: number; type: string; payload?: { speaker?: string; content?: readonly { text?: string }[] } }[];
    pendingUserMessages?: readonly { key: string; text: string; images?: readonly MockImage[] }[];
    fallbackUserPromptImages?: readonly MockImage[];
  }) => (
    <div data-testid="chat-stream" data-loading={String(Boolean(loading))}>
      {(events ?? []).filter((e) => e.type === "message" && e.payload?.speaker === "user").map((e) => (
        <span key={e.seq} data-testid="server-user">{(e.payload?.content ?? []).map((p) => p.text ?? "").join("")}</span>
      ))}
      {(pendingUserMessages ?? []).map((m) => (
        <span key={m.key} data-testid="pending-user">{m.text}
          {(m.images ?? []).map((img) => <span key={img.src} data-testid="pending-image" data-src={img.src} />)}
        </span>
      ))}
      {(fallbackUserPromptImages ?? []).map((img) => <span key={img.src} data-testid="fallback-image" data-src={img.src} />)}
    </div>
  ),
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const msgEvent = (seq: number, role = "assistant", text = `reply ${seq}`) => ({
  task_id: "task-1", event_epoch: 0, seq, ts: seq, type: "message",
  payload: role === "user"
    ? { role: "user", speaker: "user", content: [{ type: "text", text }] }
    : { role: "assistant", speaker: "kin", text, content: [{ type: "text", text }], model: "m" },
}) as unknown as TaskEvent;

const openPage = (props: { fallbackTask?: Task; active?: boolean } = {}) =>
  render(<MemoryRouter initialEntries={["/tasks/task-1"]}><TaskDetailPage taskId="task-1" {...props} /></MemoryRouter>);

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Element.prototype.scrollIntoView = vi.fn();
  setLocale("en");
  localStorage.clear();
  forgetPendingSend("task-1");
  forgetPendingSend("task-2");
  api.followUpPrompt.mockReset().mockResolvedValue({ ...baseTask });
  api.queueMode = "never";
  api.queue = [];
  api.slow = false;
  api.wide = false;
  store.reset();
  useAppStore.setState({ toasts: [] });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("cold load & entry wait surface", () => {
  const cached = { ...baseTask, title: "Cached title", prompt: "hello" };
  beforeEach(() => store.reset([], false));

  it("shows cached header, disabled composer, and iOS wait spinner while loading, then swaps transcript or alert", () => {
    openPage({ fallbackTask: cached });
    expect(screen.getByTestId("mobile-header").textContent).toContain("Cached title");
    expect(screen.getByRole("button", { name: "Session actions" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Switch session/ })).toBeNull();
    expect(screen.getByTestId("composer").getAttribute("data-disabled")).toBe("true");
    expect(screen.queryByTestId("chat-stream")).toBeNull();

    const region = screen.getByRole("region", { name: "Conversation" });
    expect(region.className).toContain("kin-wait-enter");
    const status = within(region).getByRole("status", { name: t("common.loading") });
    expect(status.closest(".invisible")).toBeNull();
    const wheel = status.querySelector(".kin-ios-spinner");
    expect(wheel?.getAttribute("aria-hidden")).toBe("true");
    expect(wheel?.querySelectorAll("span")).toHaveLength(12);
    expect(status.querySelector("svg, .kin-brand-mark")).toBeNull();
    expect(status.innerHTML).not.toContain("bg-kin-blue");

    act(() => store.setDetail({ loaded: true, task: { ...cached, title: "Fresh title", status: "succeeded" }, events: [msgEvent(1)] }));
    expect(screen.queryByRole("status", { name: /Loading/ })).toBeNull();
    expect(document.querySelector(".kin-ios-spinner")).toBeNull();
    expect(screen.getByTestId("mobile-header").textContent).toContain("Fresh title");
    expect(screen.getByTestId("composer").getAttribute("data-disabled")).toBe("false");
    expect(screen.getByTestId("chat-stream").getAttribute("data-loading")).toBe("false");
    cleanup();

    store.reset([], false);
    openPage({ fallbackTask: cached });
    act(() => store.setDetail({ loaded: true, error: new Error("detail failed") }));
    expect(screen.queryByRole("status", { name: /Loading/ })).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("detail failed");
  });

  it("shows iOS wheel with slow-connect hint on uncached cold entry and replaces both on resolve", () => {
    api.slow = true;
    openPage();
    expect(document.querySelectorAll(".animate-pulse")).toHaveLength(0);
    expect(screen.queryByTestId("mobile-header")).toBeNull();
    expect(screen.queryByTestId("composer")).toBeNull();
    const status = screen.getByRole("status", { name: /Loading/ });
    expect(status.className).toContain("kin-wait-enter");
    expect(status.querySelectorAll(".kin-ios-spinner span")).toHaveLength(12);
    expect(screen.getByText(/Still connecting/)).toBeTruthy();

    act(() => store.setDetail({ loaded: true, task: { ...cached, title: "Fresh title", status: "succeeded" } }));
    expect(screen.queryByRole("status", { name: /Loading/ })).toBeNull();
    expect(screen.queryByText(/Still connecting/)).toBeNull();
    expect(screen.getByTestId("mobile-header").textContent).toContain("Fresh title");
  });
});

describe("transcript scroll preservation, follow, and new-activity pin", () => {
  let layout = { viewport: 400, contentHeight: 1000, scrollTop: 0, hidden: false, transcriptWrites: 0, transcriptEl: null as HTMLElement | null, emitScroll: false };
  const bottom = () => Math.max(0, layout.contentHeight - layout.viewport);
  const newActivity = () => screen.queryByRole("button", { name: t("task.newActivity") });
  const scrollAway = (scroller: HTMLElement, top = 100) => { layout.scrollTop = top; fireEvent.scroll(scroller); };
  const openTranscript = (active?: boolean, fallbackTask?: Task) => {
    const view = openPage({ active, fallbackTask });
    const scroller = screen.getByRole("region", { name: t("task.transcript") });
    layout.transcriptEl = scroller;
    return { view, scroller };
  };
  const showActive = (view: ReturnType<typeof openPage>, active: boolean, fallbackTask?: Task) =>
    view.rerender(<MemoryRouter initialEntries={["/tasks/task-1"]}><TaskDetailPage taskId="task-1" active={active} fallbackTask={fallbackTask} /></MemoryRouter>);

  beforeEach(() => {
    layout = { viewport: 400, contentHeight: 1000, scrollTop: 0, hidden: false, transcriptWrites: 0, transcriptEl: null, emitScroll: false };
    Object.defineProperties(HTMLElement.prototype, {
      scrollHeight: { configurable: true, get: () => (layout.hidden ? 0 : layout.contentHeight) },
      clientHeight: { configurable: true, get: () => (layout.hidden ? 0 : layout.viewport) },
      scrollTop: {
        configurable: true,
        get: () => (layout.hidden ? 0 : layout.scrollTop),
        set(this: HTMLElement, value: number) {
          if (this === layout.transcriptEl) layout.transcriptWrites += 1;
          if (layout.hidden) return;
          const next = Math.max(0, Math.min(value, Math.max(0, layout.contentHeight - layout.viewport)));
          if (layout.emitScroll && next !== layout.scrollTop) {
            const node = this;
            queueMicrotask(() => node.dispatchEvent(new Event("scroll")));
          }
          layout.scrollTop = next;
        },
      },
    });
  });

  afterEach(() => {
    for (const key of ["scrollHeight", "clientHeight", "scrollTop"]) Reflect.deleteProperty(HTMLElement.prototype, key);
  });

  it("pins at bottom when following, offers pill when scrolled away, and resumes on pill click or send", async () => {
    const { scroller } = openTranscript(true, baseTask);
    expect(scroller.scrollTop).toBe(bottom());
    layout.contentHeight = 1400;
    act(() => store.append(msgEvent(1)));
    expect(scroller.scrollTop).toBe(bottom());
    expect(newActivity()).toBeNull();

    scrollAway(scroller, 100);
    expect(newActivity()).toBeNull();
    layout.contentHeight = 1800;
    act(() => store.append(msgEvent(2)));
    expect(scroller.scrollTop).toBe(100);

    const pill = newActivity()!;
    expect(pill.closest(".absolute")).toBeNull();
    expect(pill.closest('[role="region"]')).toBeNull();
    expect(pill.closest("[data-kin-bottom-chrome]")).not.toBeNull();
    const live = pill.closest('[aria-live="polite"]')!;
    expect(live.className.split(/\s+/)).toContain("flex-none");
    expect(live.compareDocumentPosition(screen.getByTestId("composer")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const row = pill.querySelector("span.inline-flex")!;
    expect(row.className).toContain("whitespace-nowrap");
    expect(row.querySelector("svg")).not.toBeNull();
    expect(row.textContent).toBe(t("task.newActivity"));

    fireEvent.click(pill);
    expect(scroller.scrollTop).toBe(bottom());
    expect(newActivity()).toBeNull();
    layout.contentHeight = 2200;
    act(() => store.append(msgEvent(3)));
    expect(scroller.scrollTop).toBe(bottom());

    scrollAway(scroller, 100);
    layout.contentHeight = 2600;
    act(() => store.append(msgEvent(4)));
    expect(newActivity()).toBeTruthy();
    fireEvent.click(screen.getByTestId("send"));
    await waitFor(() => expect(api.followUpPrompt).toHaveBeenCalledTimes(1));
    expect(newActivity()).toBeNull();
    expect(scroller.scrollTop).toBe(bottom());
  });

  it("handles in-flight follow-up replies without dragging a scrolled reader, while pinning echo once", async () => {
    api.followUpPrompt.mockReturnValue(new Promise<never>(() => {}));
    store.reset([msgEvent(1)]);
    const { view, scroller } = openTranscript(undefined, baseTask);
    await act(async () => { fireEvent.submit(screen.getByTestId("composer")); });
    expect(screen.getByTestId("pending-user").textContent).toBe("hello");
    scrollAway(scroller, 100);
    layout.contentHeight = 1400;
    act(() => store.append(msgEvent(2)));
    expect(scroller.scrollTop).toBe(100);
    expect(newActivity()?.hasAttribute("disabled")).toBe(false);
    view.unmount();

    localStorage.clear();
    layout.contentHeight = 1000;
    layout.scrollTop = 0;
    store.reset([msgEvent(1)]);
    const second = openTranscript(undefined, baseTask);
    scrollAway(second.scroller, 100);
    await act(async () => { fireEvent.submit(screen.getByTestId("composer")); });
    expect(second.scroller.scrollTop).toBe(bottom());
    layout.contentHeight = 1400;
    act(() => store.append(msgEvent(2, "user", "hello")));
    expect(second.scroller.scrollTop).toBe(bottom());
    expect(newActivity()).toBeNull();

    scrollAway(second.scroller, 500);
    layout.viewport = 440;
    layout.contentHeight = 1430;
    act(() => store.append(msgEvent(3)));
    expect(second.scroller.scrollTop).toBe(500);
    expect(newActivity()).not.toBeNull();
  });

  it("keeps restored place across pending restore + send (and when reader scrolls during POST)", async () => {
    api.followUpPrompt.mockReturnValue(new Promise<never>(() => {}));
    store.reset([msgEvent(1)]);
    const { view, scroller } = openTranscript(true, baseTask);
    layout.contentHeight = 1400;
    scrollAway(scroller, 700);
    layout.contentHeight = 800;
    showActive(view, false, baseTask);
    showActive(view, true, baseTask);
    expect(scroller.scrollTop).toBe(bottom());

    await act(async () => { fireEvent.submit(screen.getByTestId("composer")); });
    layout.contentHeight = 1400;
    act(() => store.append(msgEvent(2)));
    expect(scroller.scrollTop).toBe(700);
    expect(newActivity()).not.toBeNull();

    layout.contentHeight = 800;
    showActive(view, false, baseTask);
    showActive(view, true, baseTask);
    await act(async () => { fireEvent.submit(screen.getByTestId("composer")); });
    scrollAway(scroller, 100);
    layout.contentHeight = 1400;
    act(() => store.append(msgEvent(3)));
    expect(scroller.scrollTop).toBe(100);
    expect(newActivity()).not.toBeNull();
  });

  it("keeps reader's place across hide/show, remount, and clamped intermediate layout frames", async () => {
    layout.contentHeight = 1400;
    store.reset(Array.from({ length: 12 }, (_, i) => msgEvent(i + 1)));
    const first = openTranscript(true);
    expect(first.scroller.scrollTop).toBe(bottom());
    scrollAway(first.scroller, 320);
    expect(getSessionScroll("task-1")).toBe(320);

    showActive(first.view, false);
    layout.hidden = true;
    fireEvent.scroll(first.scroller);
    layout.hidden = false;
    layout.scrollTop = 0;
    layout.contentHeight = 1800;
    act(() => store.append(msgEvent(13)));
    showActive(first.view, true);
    expect(first.scroller.scrollTop).toBe(320);
    first.view.unmount();

    layout.scrollTop = 0;
    const reopened = openTranscript(true);
    expect(reopened.scroller.scrollTop).toBe(320);
    layout.contentHeight = 2200;
    act(() => store.append(msgEvent(14)));
    expect(reopened.scroller.scrollTop).toBe(320);
    reopened.view.unmount();

    localStorage.clear();
    layout.emitScroll = true;
    layout.contentHeight = 3644;
    layout.scrollTop = 0;
    store.reset([], false);
    const clamped = openTranscript(true, { ...baseTask, status: "succeeded" });
    await act(async () => store.setDetail({ loaded: true, task: { ...baseTask, status: "succeeded" }, events: [msgEvent(1)] }));
    scrollAway(clamped.scroller, 320);
    layout.viewport = 0;
    layout.scrollTop = 0;
    showActive(clamped.view, false, baseTask);
    layout.contentHeight = 200;
    layout.viewport = 400;
    showActive(clamped.view, true, baseTask);
    expect(getSessionScroll("task-1")).toBe(320);
    layout.contentHeight = 500;
    await act(async () => store.append(msgEvent(2)));
    expect(clamped.scroller.scrollTop).toBe(100);
    expect(getSessionScroll("task-1")).toBe(320);
  });

  it("typing into the composer does not touch transcript scrollTop and saves draft", async () => {
    const user = userEvent.setup();
    layout.contentHeight = 1400;
    store.reset(Array.from({ length: 12 }, (_, i) => msgEvent(i + 1)));
    const { scroller } = openTranscript(true);
    scrollAway(scroller, 320);
    const input = screen.getByTestId("composer-input") as HTMLTextAreaElement;
    await user.click(input);
    layout.transcriptWrites = 0;
    await user.type(input, "x");
    expect(layout.transcriptWrites).toBe(0);
    expect(scroller.scrollTop).toBe(320);
    expect(input.value).toBe("x");
    expect(document.activeElement).toBe(input);
    expect(getFollowUpDraft("task-1").prompt).toBe("x");
  });
});

describe("pending send handoff, follow-up settlement, queue guide, and images", () => {
  const succeeded = { ...baseTask, status: "succeeded" };

  it("carries handed-off send across missing/failed detail, ignores other tasks, and never replays", () => {
    api.wide = true;
    handOffPendingSend("task-2", { id: "other", text: "elsewhere", images: [], startSeq: 0 });
    store.reset([], false);
    const other = openPage();
    expect(screen.queryByTestId("pending-user")).toBeNull();
    other.unmount();

    store.reset([], true);
    const loadedPlain = openPage();
    expect(screen.getByTestId("send").getAttribute("data-focus-signal")).toBe("0");
    loadedPlain.unmount();

    handOffPendingSend("task-1", { id: "handoff-1", text: "hello", images: [{ name: "shot.png", src: "/api/uploads/abc.png" }], startSeq: 0 });
    store.setDetail({ loaded: false, task: baseTask, events: [] });
    const first = openPage();
    expect(screen.getByTestId("pending-user").textContent).toBe("hello");
    expect(screen.getByTestId("pending-image").getAttribute("data-src")).toBe("/api/uploads/abc.png");
    expect(screen.getByTestId("send").getAttribute("data-focus-signal")).toBe("1");

    act(() => store.setDetail({ loaded: true, task: succeeded, events: [msgEvent(1, "assistant", "hi")] }));
    expect(screen.getByTestId("pending-user").textContent).toBe("hello");
    act(() => store.setEvents([msgEvent(1, "assistant", "hi"), msgEvent(2, "user", "hello")]));
    expect(screen.queryByTestId("pending-user")).toBeNull();
    expect(screen.getByTestId("server-user").textContent).toBe("hello");
    first.unmount();

    openPage();
    expect(screen.queryByTestId("pending-user")).toBeNull();
    cleanup();

    handOffPendingSend("task-1", { id: "handoff-err", text: "hello", images: [], startSeq: 0 });
    store.setDetail({ loaded: false, task: baseTask, events: [], error: new Error("detail failed") });
    openPage();
    expect(screen.getByTestId("pending-user").textContent).toBe("hello");
    expect(screen.getByRole("alert").textContent).toContain("detail failed");
  });

  it("shows optimistic follow-up, hands off to server echo or rolls back on rejection", async () => {
    const send = deferred<unknown>();
    api.followUpPrompt.mockReturnValueOnce(send.promise);
    store.setDetail({ loaded: true, task: succeeded });
    openPage();
    await act(async () => screen.getByTestId("send").click());
    expect(screen.getByTestId("pending-user").textContent).toBe("hello");
    expect(screen.getByTestId("chat-stream").getAttribute("data-loading")).toBe("true");
    await act(async () => send.resolve({ id: "task-1", status: "running" }));
    expect(screen.getByTestId("pending-user").textContent).toBe("hello");
    act(() => store.setEvents([msgEvent(1, "user", "hello")]));
    expect(screen.queryByTestId("pending-user")).toBeNull();
    cleanup();

    const fail = deferred<unknown>();
    api.followUpPrompt.mockReturnValueOnce(fail.promise);
    store.reset();
    openPage();
    await act(async () => screen.getByTestId("send").click());
    expect(screen.getByTestId("pending-user").textContent).toBe("hello");
    await act(async () => fail.reject(new Error("refused")));
    expect(screen.queryByTestId("pending-user")).toBeNull();
  });

  it("announces queued follow-up in the dock, clears when queue drains, and derives fallback images", async () => {
    api.queueMode = "resolve";
    api.queue = [{ id: 7, task_id: "task-1", prompt: "hello", user_seq: 4, position: 1, created_at: 1 }];
    api.followUpPrompt.mockResolvedValueOnce(baseTask);
    const pushToast = vi.spyOn(useAppStore.getState(), "pushToast");
    openPage();
    await act(async () => screen.getByTestId("send").click());
    const dock = document.querySelector("[data-kin-bottom-chrome]")!;
    expect(dock.querySelector("[data-kin-queued-guide]")).not.toBeNull();
    expect(dock.textContent).toContain(t("task.queuedGuide"));
    expect(pushToast).not.toHaveBeenCalledWith(t("task.queuedGuide"), "info");

    await act(async () => { await new Promise((r) => setTimeout(r, 320)); });
    expect(screen.getByTestId("queued-guide")).toBeTruthy();

    api.queue = [];
    act(() => store.setEvents([msgEvent(9, "assistant", "done")]));
    await act(async () => { await new Promise((r) => setTimeout(r, 320)); });
    expect(screen.queryByTestId("queued-guide")).toBeNull();
    cleanup();

    store.setDetail({ loaded: true, task: { ...succeeded, prompt: "look\n\nAttached image:\n- shot.png: /Users/me/.kin/uploads/abc.png" } });
    openPage();
    expect(screen.getByTestId("fallback-image").getAttribute("data-src")).toBe("/api/uploads/abc.png");
  });
});
