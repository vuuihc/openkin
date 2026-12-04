// @vitest-environment jsdom
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { setLocale } from "../i18n";
import { forgetPendingSend } from "../lib/pendingSend";
import NewChatPage from "./NewChatPage";
import TaskSessionHost from "./TaskSessionHost";

const api = vi.hoisted(() => {
  let resolveCreate: ((task: unknown) => void) | null = null;
  let rejectCreate: ((error: unknown) => void) | null = null;
  // The conversation's own reads stay unanswered until a test answers them.
  let answer: { task: unknown; events: unknown[] } | null = null;
  const waiting: Array<() => void> = [];
  const answered = (pick: (a: { task: unknown; events: unknown[] }) => unknown) =>
    new Promise<unknown>((resolve) => {
      const settle = () => {
        if (answer) resolve(pick(answer));
      };
      if (answer) settle();
      else waiting.push(settle);
    });
  return {
    createTask: vi.fn(
      () =>
        new Promise((resolve, reject) => {
          resolveCreate = resolve;
          rejectCreate = reject;
        }),
    ),
    getTask: vi.fn(() => answered((a) => a.task)),
    listEvents: vi.fn(() => answered((a) => a.events)),
    resolveCreate: (task: unknown) => resolveCreate?.(task),
    rejectCreate: (error: unknown) => rejectCreate?.(error),
    answerConversation: (task: unknown, events: unknown[]) => {
      answer = { task, events };
      for (const settle of waiting.splice(0)) settle();
    },
    forgetAnswer: () => {
      answer = null;
      waiting.length = 0;
    },
  };
});

vi.mock("../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../api/client")>();
  const pending = () => new Promise<never>(() => {});
  return {
    ...actual,
    isAuthenticated: () => true,
    createTask: api.createTask,
    getTask: api.getTask,
    listEvents: api.listEvents,
    listTasks: pending,
    recentCwds: pending,
    getRoutingOptions: pending,
    findProjectByRoot: pending,
    listApprovals: pending,
    listUserQuestions: pending,
    listAgents: pending,
    getTaskUsage: pending,
    getTaskLimitWait: pending,
    listQueuedPrompts: pending,
    listWorkerSteps: pending,
  };
});
vi.mock("../hooks/useMachines", () => ({
  useMachines: () => ({
    machines: [{ id: "self", name: "This Mac", isSelf: true, online: true, roots: ["/work"], agents: [] }],
    agents: [
      {
        id: "kin",
        name: "Kin",
        installed: true,
        available: true,
        default: true,
        model_list_source: "none",
        model_list_status: "default_only",
      },
    ],
    loading: false,
    failed: false,
    refresh: () => {},
  }),
}));
vi.mock("../hooks/useAgentRoles", () => ({ useAgentRoles: () => [] }));
vi.mock("../components/mobile/MobileHeader", () => ({
  default: ({ title }: { title?: string }) => <div data-testid="mobile-header">{title}</div>,
  MobileHeaderButton: ({ children, label }: { children?: ReactNode; label?: string }) => (
    <button type="button" aria-label={label}>{children}</button>
  ),
}));

const composer = vi.hoisted(() => ({ text: "hello" }));
vi.mock("../components/chat/Composer", () => ({
  default: ({ onSubmit, disabled }: { onSubmit: (text: string) => Promise<void> | void; disabled?: boolean }) => (
    <button
      type="button"
      data-testid="send"
      disabled={disabled}
      onClick={() => void Promise.resolve(onSubmit(composer.text)).catch(() => {})}
    >
      Start
    </button>
  ),
}));

type MockImage = { name: string; src: string };
// What each committed render of the stream was handed. A frame that carries the
// server's copy of a message and its pending twin is a doubled bubble on screen.
const chat = vi.hoisted(() => ({ renders: [] as Array<{ events: number; pending: number }> }));
vi.mock("../components/chat/ChatStream", () => ({
  default: ({
    events,
    loading,
    fallbackUserPrompt,
    fallbackUserPromptImages,
    pendingUserMessages,
  }: {
    events?: readonly unknown[];
    loading?: boolean;
    fallbackUserPrompt?: string;
    fallbackUserPromptImages?: readonly MockImage[];
    pendingUserMessages?: readonly { key: string; text: string }[];
  }) => {
    chat.renders.push({ events: events?.length ?? 0, pending: pendingUserMessages?.length ?? 0 });
    return (
      <div data-testid="chat">
        <span data-testid="loading">{String(Boolean(loading))}</span>
        <span data-testid="pending-user">
          {fallbackUserPrompt ?? ""}
          {(fallbackUserPromptImages ?? []).map((img) => (
            <span key={img.src} data-testid="pending-image" data-src={img.src} />
          ))}
        </span>
        {(pendingUserMessages ?? []).map((msg) => (
          <span key={msg.key} data-testid="pending-handoff">{msg.text}</span>
        ))}
      </div>
    );
  },
}));

// `App.tsx` draws the conversation beside <Routes> and leaves /tasks/:id empty.
const open = (withConversation = false) =>
  render(
    <MemoryRouter initialEntries={["/new"]}>
      {withConversation ? <TaskSessionHost /> : null}
      <Routes>
        <Route path="/new" element={<NewChatPage />} />
        <Route path="/tasks/:id" element={withConversation ? null : <div>conversation page</div>} />
      </Routes>
    </MemoryRouter>,
  );

const created = {
  id: "task-9",
  title: "hello",
  status: "queued",
  agent: "kin",
  cwd: "/work",
  prompt: "hello",
  tokens_in: 0,
  tokens_out: 0,
  event_epoch: 0,
  created_at: 1,
};

/** The user message the server stores once the task starts. */
const serverCopy = (taskId: string, seq: number, text: string) => ({
  task_id: taskId,
  event_epoch: 0,
  seq,
  ts: seq,
  type: "message",
  payload: { role: "user", speaker: "user", content: [{ type: "text", text }] },
});

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  setLocale("en");
  localStorage.clear();
  localStorage.setItem("kin_draft_cwd", "/work");
  composer.text = "hello";
  forgetPendingSend("task-9");
  forgetPendingSend("task-10");
  api.forgetAnswer();
  chat.renders.length = 0;
  api.createTask.mockClear();
  api.getTask.mockClear();
});

describe("starting a conversation", () => {
  it("shows pending message, keeps composer mounted in flight, and hands over on resolve", async () => {
    open();
    await act(async () => screen.getByTestId("send").click());
    expect(api.createTask).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("pending-user").textContent).toBe("hello");
    expect(screen.getByTestId("loading").textContent).toBe("true");
    expect(screen.getByTestId("send").textContent).toBe("Start");
    expect(screen.queryByRole("status", { name: "Loading" })).toBeNull();

    await act(async () => api.resolveCreate(created));
    expect(screen.getByText("conversation page")).toBeTruthy();
  });

  it("keeps the pending bubble and waiting row across the create-route handoff", async () => {
    open(true);
    await act(async () => screen.getByTestId("send").click());
    expect(screen.getByTestId("pending-user").textContent).toBe("hello");

    await act(async () => api.resolveCreate(created));
    expect(document.querySelector('[data-task-header="desktop"]')?.textContent).toContain("hello");
    expect(screen.getByTestId("send")).toBeTruthy();
    expect(screen.getByTestId("pending-handoff").textContent).toBe("hello");
    expect(screen.getByTestId("loading").textContent).toBe("true");
    expect(screen.queryByRole("status", { name: "Loading" })).toBeNull();
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("swaps the pending bubble for the server's copy in one frame, with no loading frame on the way", async () => {
    const started = { ...created, id: "task-10" };
    const loadingFrames: string[] = [];
    const watch = new MutationObserver(() => {
      const spinner = document.querySelector('[role="status"][aria-label="Loading"], [role="progressbar"]');
      if (spinner) loadingFrames.push(spinner.getAttribute("role") ?? "");
    });
    watch.observe(document.body, { childList: true, subtree: true, attributes: true });
    try {
      open(true);
      await act(async () => screen.getByTestId("send").click());
      await act(async () => api.resolveCreate(started));
      expect(screen.getByTestId("pending-handoff").textContent).toBe("hello");
      expect(screen.getByTestId("send").hasAttribute("disabled")).toBe(true);

      await act(async () => api.answerConversation(started, [serverCopy("task-10", 1, "hello")]));
      expect(screen.queryByTestId("pending-handoff")).toBeNull();
      expect(screen.getByTestId("send").hasAttribute("disabled")).toBe(false);
      expect(chat.renders[chat.renders.length - 1]).toEqual({ events: 1, pending: 0 });
      expect(chat.renders.filter((frame) => frame.events > 0 && frame.pending > 0)).toEqual([]);
      expect(loadingFrames).toEqual([]);
    } finally {
      watch.disconnect();
    }
  });

  it("goes back to the draft when the create request is refused", async () => {
    open();
    await act(async () => screen.getByTestId("send").click());
    expect(screen.getByTestId("pending-user").textContent).toBe("hello");
    await act(async () => api.rejectCreate(new Error("refused")));
    expect(screen.queryByTestId("pending-user")).toBeNull();
    expect(screen.getByTestId("send")).toBeTruthy();
  });

  it("draws the images the composer sent before the create answers", async () => {
    composer.text = "look\n\nAttached image:\n- shot.png: /Users/me/.kin/uploads/abc.png";
    open();
    await act(async () => screen.getByTestId("send").click());
    expect(screen.getByTestId("pending-user").textContent).toBe("look\n\nAttached image: shot.png");
    expect(screen.getByTestId("pending-image").getAttribute("data-src")).toBe("/api/uploads/abc.png");
    expect(screen.getByTestId("pending-user").textContent).not.toContain("/Users/");
  });
});
