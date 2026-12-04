// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type {
  AgentSession,
  AgentSessionBinding,
  AgentSessionHistoryItem,
  AgentSessionHistoryPage,
  Task,
} from "../../api/client";
import { setLocale } from "../../i18n";

const session: AgentSession = {
  id: "s1",
  agent_id: "claude-code",
  external_ref: "ref-1",
  title: "a long session",
  cwd: "/work/project",
  status: "idle",
  first_seen_at: 1,
  last_seen_at: 2,
  updated_at: 2,
  linked: false,
  capabilities: ["session_attach"],
};

vi.mock("../../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/client")>()),
  isAuthenticated: () => true,
  getAgentSession: vi.fn(async () => session),
  getAgentSessionHistory: vi.fn(),
  attachAgentSession: vi.fn(),
}));

vi.mock("../../hooks/useAgentRoles", () => ({ useAgentRoles: vi.fn(() => []) }));

import { attachAgentSession, getAgentSession, getAgentSessionHistory } from "../../api/client";
import { useAgentRoles } from "../../hooks/useAgentRoles";
import AgentSessionSheet from "./AgentSessionSheet";

type HistoryCall = { tail?: boolean; before?: string; limit?: number };

const item = (
  messageID: string,
  role: AgentSessionHistoryItem["role"],
  text: string,
  kind: AgentSessionHistoryItem["kind"] = "message",
  toolName?: string,
): AgentSessionHistoryItem => ({
  agent_id: "claude-code",
  external_ref: "ref-1",
  message_id: messageID,
  kind,
  role,
  tool_name: toolName,
  text,
  occurred_at: 1,
  source_rev: "rev-1",
});

function pagedHistory(all: AgentSessionHistoryItem[]) {
  const calls: HistoryCall[] = [];
  const impl = vi.fn(async (_id: string, params?: HistoryCall): Promise<AgentSessionHistoryPage> => {
    calls.push(params ?? {});
    const limit = params?.limit ?? 30;
    const end = params?.tail ? all.length : Number(params?.before ?? all.length);
    const start = Math.max(0, end - limit);
    return { items: all.slice(start, end), prev_cursor: start > 0 ? String(start) : "" };
  });
  return { impl, calls };
}

const fiftyTurns = () =>
  Array.from({ length: 50 }, (_, i) => [
    item(`u${i + 1}`, "user", `question ${i + 1}`),
    item(`a${i + 1}`, "assistant", `answer ${i + 1}`),
  ]).flat();

function renderSheet(offline = false) {
  function Host() {
    const [open, setOpen] = useState(true);
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>open the session</button>
        <AgentSessionSheet open={open} session={session} offline={offline} onClose={() => setOpen(false)} />
      </>
    );
  }
  return render(
    <MemoryRouter initialEntries={["/sessions"]}>
      <Routes>
        <Route path="/sessions" element={<Host />} />
        <Route path="/tasks/:id" element={<div>task screen</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

function pointer(kind: "fine" | "coarse") {
  vi.stubGlobal("matchMedia", (q: string) => ({
    matches: q === "(pointer: coarse)" ? kind === "coarse" : false,
    media: q,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
}

beforeEach(() => {
  setLocale("en");
  window.history.replaceState({}, "", "/sessions");
  vi.mocked(getAgentSession).mockReset().mockResolvedValue(session);
  vi.mocked(getAgentSessionHistory).mockReset();
  vi.mocked(attachAgentSession).mockReset();
});

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("AgentSessionSheet", () => {
  it("loads recent turns in one page, shows short sessions whole, and stops at byte ceiling", async () => {
    const long = pagedHistory(fiftyTurns());
    vi.mocked(getAgentSessionHistory).mockImplementation(long.impl);
    const first = renderSheet();
    expect(await screen.findByRole("dialog", { name: /a long session/ })).toBeTruthy();
    expect(screen.getAllByText("Claude Code").length).toBeGreaterThan(0);
    await screen.findByText(/question 50/);
    expect(screen.getByText(/question 48/)).toBeTruthy();
    expect(screen.queryByText(/question 47/)).toBeNull();
    expect(long.calls).toHaveLength(1);
    expect(screen.getAllByRole("textbox")).toHaveLength(1);
    first.unmount();

    const short = pagedHistory([item("u1", "user", "question 1"), item("a1", "assistant", "answer 1")]);
    vi.mocked(getAgentSessionHistory).mockImplementation(short.impl);
    const second = renderSheet();
    await screen.findByText(/question 1/);
    expect(short.calls).toHaveLength(1);
    second.unmount();

    const bigTools = Array.from({ length: 90 }, (_, i) =>
      item(`t${i + 1}`, "tool", `tool ${i + 1}\n${"x".repeat(5000)}`, "tool_result", "Bash"),
    );
    const capped = pagedHistory([item("u1", "user", "run it"), ...bigTools]);
    vi.mocked(getAgentSessionHistory).mockImplementation(capped.impl);
    renderSheet();
    await screen.findByText(/Bash × 30/);
    expect(capped.calls).toHaveLength(2);
    expect(screen.queryByText(/Bash × 60/)).toBeNull();
  });

  it("attaches and opens task on send, keeps draft when offline, and handles empty/failed reads", async () => {
    vi.mocked(getAgentSessionHistory).mockResolvedValue({ items: [], prev_cursor: "" });
    const empty = renderSheet();
    await screen.findByText("No readable messages were found in this source session.");
    empty.unmount();

    vi.mocked(getAgentSessionHistory).mockResolvedValue({
      items: [item("u1", "user", "question 1"), item("a1", "assistant", "answer 1")],
      prev_cursor: "",
    });
    const offlineView = renderSheet(true);
    const offlineBox = await screen.findByRole("textbox");
    await userEvent.type(offlineBox, "a draft for later");
    expect((offlineBox as HTMLTextAreaElement).value).toBe("a draft for later");
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/You are offline/)).toBeTruthy();
    offlineView.unmount();

    const { impl } = pagedHistory(fiftyTurns());
    vi.mocked(getAgentSessionHistory).mockImplementation(impl);
    const retryView = renderSheet();
    await screen.findByText(/question 50/);
    vi.mocked(getAgentSessionHistory).mockRejectedValueOnce(new Error("read failed"));
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await userEvent.click(screen.getByRole("button", { name: "open the session" }));
    await screen.findByText("read failed");
    expect(screen.getByText(/question 48/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    retryView.unmount();

    vi.mocked(getAgentSessionHistory).mockResolvedValue({
      items: [item("u1", "user", "question 1"), item("a1", "assistant", "answer 1")],
      prev_cursor: "",
    });
    vi.mocked(attachAgentSession).mockResolvedValue({
      task: { id: "task-42", title: "carried on" } as Task,
      binding: { id: "b1" } as AgentSessionBinding,
    });
    renderSheet();
    await userEvent.type(await screen.findByRole("textbox"), "carry on");
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(attachAgentSession).toHaveBeenCalledWith("s1", { prompt: "carry on" }));
    await screen.findByText("task screen");
  });

  it("keeps header out of scrolling body, names assistant-first turn once, reads roles only when open, and uses Button facade", async () => {
    const src = readFileSync(join(process.cwd(), "src/components/sessions/AgentSessionSheet.tsx"), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .split("\n")
      .filter((l) => !/^\s*\/\//.test(l))
      .join("\n");
    expect(src).toMatch(/import Button from "\.\.\/ui\/Button";/);
    expect(src).toMatch(/<Button\s+variant="quiet"[\s\S]*?aria-label=\{tr\("common\.close"\)\}/);
    expect(src).toMatch(/<Button variant="secondary" onClick=\{\(\) => setReloadKey/);
    expect(src).not.toMatch(/<button[\s>]/);

    vi.mocked(getAgentSessionHistory).mockResolvedValue({
      items: [item("a1", "assistant", "answer 1")],
      prev_cursor: "",
    });
    const first = renderSheet();
    const dialog = await screen.findByRole("dialog", { name: /a long session/ });
    expect(screen.getAllByText("Claude Code")).toHaveLength(1);
    const header = dialog.querySelector("[data-sheet-header]")!;
    const body = dialog.querySelector("[data-sheet-body]")!;
    const close = screen.getByRole("button", { name: "Close" });
    expect(header.contains(close)).toBe(true);
    expect(body.contains(close)).toBe(false);
    expect(header.textContent).toContain("native resume available");
    expect(body.textContent).not.toContain("native resume available");
    first.unmount();

    const roles = vi.mocked(useAgentRoles);
    roles.mockClear();
    const { rerender } = render(
      <MemoryRouter initialEntries={["/sessions"]}>
        <AgentSessionSheet open={false} session={session} onClose={() => {}} />
      </MemoryRouter>,
    );
    expect(roles).not.toHaveBeenCalled();
    rerender(
      <MemoryRouter initialEntries={["/sessions"]}>
        <AgentSessionSheet open session={session} onClose={() => {}} />
      </MemoryRouter>,
    );
    expect(roles).toHaveBeenCalled();
  });

  it.each([
    ["fine", false],
    ["coarse", true],
  ] as const)("grabber visibility on %s pointer", async (kind, visible) => {
    pointer(kind);
    vi.mocked(getAgentSessionHistory).mockResolvedValue({ items: [], prev_cursor: "" });
    renderSheet();
    await screen.findByRole("dialog", { name: /a long session/ });
    expect(Boolean(document.querySelector("[data-sheet-grip]"))).toBe(visible);
  });
});
