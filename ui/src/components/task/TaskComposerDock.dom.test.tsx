// @vitest-environment jsdom
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Task, TaskUsage } from "../../api/client";
import { t } from "../../i18n";
import TaskComposerDock, { type TaskComposerDockProps } from "./TaskComposerDock";

vi.mock("../../api/client", async () => {
  const actual = await vi.importActual<typeof import("../../api/client")>("../../api/client");
  return { ...actual, recentCwds: () => Promise.resolve([]), listGitBranches: () => Promise.resolve({ cwd: "/tmp/example", is_git: false, branches: [] }) };
});

const task: Task = {
  id: "task-1", title: "Fix the dock", agent: "kin", cwd: "/tmp/example", prompt: "Fix the dock", status: "running",
  tokens_in: 0, tokens_out: 0, created_at: 1_700_000_000_000, event_epoch: 0,
};
const usage: TaskUsage = {
  task_id: "task-1", tokens_in: 1_200_000, tokens_out: 680_000, cost_usd: 1.25, request_count: 12,
  reasoning_output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, cache_eligible_input_tokens: 0,
  cache_hit_rate: null, cache_coverage: null, cache_status: "unknown", model_subtotals: [], cost_source_subtotals: [],
};
const setWideScreen = (wide: boolean) =>
  vi.stubGlobal("matchMedia", (q: string) => ({
    matches: wide && q.includes("min-width: 768px"), media: q, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  }));

function setup(overrides: Partial<TaskComposerDockProps> = {}) {
  const props: TaskComposerDockProps = {
    active: true, task, terminal: false, detailLoaded: true, agents: [], agentRoles: [], hostAgentName: "Kin",
    hostAgentAvatar: { initials: "K", className: "bg-kin-accent" }, sending: false, stopping: false, initialValue: "",
    initialAttachments: [], focusSignal: 0, fileSearch: undefined, onValueChange: vi.fn(), onAttachmentsChange: vi.fn(),
    onSubmit: vi.fn(), onStop: vi.fn(), composerModel: "", onComposerModelChange: vi.fn(), composerPermissionMode: "default",
    onComposerPermissionChange: vi.fn(), taskAgentModels: [], taskAgentModelSource: "none", taskAgentModelStatus: "default_only",
    taskPermissionModes: [], transcriptModel: "claude-sonnet-5-5", usage: null, usageLoading: false, machine: null,
    waitingCount: 0, pendingIsApproval: false, pendingCardOnScreen: false, pendingApprovalBusy: false,
    onRevealFirstPending: vi.fn(), onApproveFirstPending: vi.fn(), ...overrides,
  };
  return { props, ...render(<TaskComposerDock {...props} />) };
}

afterEach(() => vi.unstubAllGlobals());

describe("TaskComposerDock", () => {
  it("handles waiting strip visibility, pending question vs docked approval visibility, and busy gating", () => {
    const zero = setup({ waitingCount: 0 });
    expect(screen.queryByRole("button", { name: t("task.waitingOnYou", { count: "0" }) })).toBeNull();
    zero.unmount();

    const q = setup({ waitingCount: 2, pendingIsApproval: false });
    expect(screen.queryByRole("button", { name: t("chat.approve") })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: t("task.waitingOnYou", { count: "2" }) }));
    expect(q.props.onRevealFirstPending).toHaveBeenCalledTimes(1);
    q.unmount();

    const onScreen = setup({ waitingCount: 2, pendingIsApproval: true, pendingCardOnScreen: true });
    expect(screen.getByText(`${t("approval.cardTitle")} · +1`)).toBeTruthy();
    expect(screen.getByRole("button", { name: t("task.viewPending") })).toBeTruthy();
    expect(screen.queryByRole("button", { name: t("chat.approve") })).toBeNull();
    onScreen.unmount();

    const docked = setup({ waitingCount: 2, pendingIsApproval: true, pendingApprovalBusy: true });
    fireEvent.click(screen.getByRole("button", { name: t("task.viewPending") }));
    expect(docked.props.onRevealFirstPending).toHaveBeenCalledTimes(1);
    const approve = screen.getByRole("button", { name: t("chat.approve") }) as HTMLButtonElement;
    expect(approve.disabled).toBe(true);
    fireEvent.click(approve);
    expect(docked.props.onApproveFirstPending).not.toHaveBeenCalled();
    docked.rerender(<TaskComposerDock {...docked.props} pendingApprovalBusy={false} />);
    fireEvent.click(screen.getByRole("button", { name: t("chat.approve") }));
    expect(docked.props.onApproveFirstPending).toHaveBeenCalledTimes(1);
  });

  it("shows queued vs followUp placeholder, exposes metadata in run settings with optional machine row, and sets active chrome/usage chip", async () => {
    const user = userEvent.setup();
    const { props, container, rerender } = setup({ task: { ...task, workspace_repo: "owner/repo" }, machine: { text: "node-1", known: true }, usage });
    expect(screen.getByPlaceholderText(t("composer.queuedWhileRunning"))).toBeTruthy();
    expect(container.querySelector("[data-kin-bottom-chrome]")).not.toBeNull();
    const form = container.querySelector("form")!;
    const runPrefix = `${t("runConfig.open")}${t("common.labelSeparator")}`;
    const usagePrefix = `${t("usage.taskSummary")}${t("common.labelSeparator")}`;
    expect(Array.from(form.querySelectorAll("[aria-label]")).filter((e) => (e.getAttribute("aria-label") ?? "").startsWith(runPrefix))).toHaveLength(1);
    expect(Array.from(form.querySelectorAll("div")).filter((e) => e.classList.contains("hidden") && e.classList.contains("md:flex"))).toHaveLength(0);
    expect(Array.from(form.querySelectorAll("[aria-label]")).filter((e) => (e.getAttribute("aria-label") ?? "").startsWith(usagePrefix))).toHaveLength(0);

    await user.click(screen.getByRole("button", { name: new RegExp(`^${runPrefix}`) }));
    const panel = await screen.findByRole("dialog", { name: t("runConfig.title") });
    for (const label of [t("runConfig.agent"), t("newChat.rowCwd"), t("pr.repoLabel"), t("newChat.rowBranch"), t("newChat.rowMachine")]) {
      expect(within(panel).getAllByText(label).length).toBeGreaterThan(0);
    }
    expect(within(panel).getByText(t("machine.runsOn", { name: "node-1" }))).toBeTruthy();
    expect(within(panel).getByText(t("runConfig.sessionNote"))).toBeTruthy();
    await user.keyboard("{Escape}");

    rerender(<TaskComposerDock {...props} terminal machine={null} />);
    expect(screen.getByPlaceholderText(t("composer.followUpPlaceholder", { name: "Kin" }))).toBeTruthy();
    await user.click(screen.getByRole("button", { name: new RegExp(`^${runPrefix}`) }));
    const localPanel = await screen.findByRole("dialog", { name: t("runConfig.title") });
    expect(within(localPanel).queryByText(t("newChat.rowMachine"))).toBeNull();

    rerender(<TaskComposerDock {...props} active={false} />);
    expect(container.querySelector("[data-kin-bottom-chrome]")).toBeNull();
    expect(Array.from(form.querySelectorAll("[aria-label]")).filter((e) => (e.getAttribute("aria-label") ?? "").startsWith(runPrefix))).toHaveLength(0);
  });

  it("names what interrupt and stop cost while the round waits on the person", async () => {
    const user = userEvent.setup();
    const waiting = setup({ waitingCount: 2, queuedCount: 3 });
    const box = screen.getByPlaceholderText(t("composer.queuedWhileWaiting"));
    expect(screen.getByRole("button", { name: t("composer.stop") }).getAttribute("title")).toBe(t("composer.stopCostQueued", { count: "3" }));
    await user.type(box, "go on");
    expect(screen.getByRole("button", { name: t("composer.interruptSend") }).getAttribute("title")).toBe(
      t("composer.interruptCostWaiting", { count: "2" }),
    );
    waiting.unmount();

    setup();
    expect(screen.getByRole("button", { name: t("composer.stop") }).getAttribute("title")).toBe(t("composer.stop"));
    await user.type(screen.getByPlaceholderText(t("composer.queuedWhileRunning")), "go on");
    expect(screen.getByRole("button", { name: t("composer.interruptSend") }).getAttribute("title")).toBe(t("composer.interruptCost"));
  });

  it("renders the phone usage chip below the desktop breakpoint", () => {
    setWideScreen(false);
    const { container } = setup({ usage });
    const trigger = screen.getByRole("button", { name: new RegExp(`^${t("usage.taskSummary")}${t("common.labelSeparator")}`) });
    expect(trigger.getAttribute("aria-haspopup")).toBe("dialog");
    expect(trigger.className).toContain("h-11");
    expect(container.querySelector("form")!.contains(trigger)).toBe(true);
  });
});
