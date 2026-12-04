// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import type { Approval, Task } from "../../api/client";
import { panelOpenCount } from "../../lib/panelPresence";
import type { PanelContext } from "../../lib/panels";
import { t } from "../../i18n";
import FloatingApproval from "../cards/FloatingApproval";
import TaskPanels, { type TaskPanelsProps } from "./TaskPanels";

vi.mock("../workspace/CodeViewer", () => ({ default: () => null }));
vi.mock("../pr/PublishPanel", async () => {
  const actual = await vi.importActual<typeof import("../pr/PublishPanel")>("../pr/PublishPanel");
  return {
    default: (props: Parameters<typeof actual.default>[0]) => (
      <div data-testid="publish-pane" data-embedded={String(props.embedded === true)} data-row-changed={String(typeof props.onRowChanged === "function")}>
        <actual.default {...props} />
      </div>
    ),
  };
});
vi.mock("../../api/client", async () => {
  const actual = await vi.importActual<typeof import("../../api/client")>("../../api/client");
  return {
    ...actual,
    listTaskWorkspaces: () => Promise.resolve([]),
    listTaskSourceTree: () => Promise.resolve({ path: ".", entries: [] }),
    listWorkspaceTree: () => Promise.resolve({ path: ".", entries: [] }),
    getTaskSourceChanges: () => Promise.resolve({ changes: [] }),
    getWorkspaceDiff: () => Promise.resolve({ files: [] }),
    getTaskPullRequest: () => Promise.resolve({ gh: { available: true }, observations: [] }),
    refreshTaskPullRequest: () => Promise.resolve({ gh: { available: true }, observations: [] }),
    fetchFileBytes: () => Promise.resolve(new Blob([new Uint8Array(4)])),
  };
});

Element.prototype.scrollIntoView = vi.fn();
const revokeObjectURL = vi.fn();
Object.assign(URL, { createObjectURL: vi.fn(() => "blob:panel-media"), revokeObjectURL });
const pauseMedia = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
const loadMedia = vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});

const task: Task = {
  id: "task-1", title: "Fix the panels", agent: "kin", cwd: "/tmp/example", prompt: "Fix the panels",
  status: "running", tokens_in: 0, tokens_out: 0, created_at: 1_700_000_000_000, event_epoch: 0,
};
const localCtx: PanelContext = { taskId: task.id, remote: false, desktop: false };
const remoteCtx: PanelContext = { taskId: task.id, remote: true, desktop: false };

function setup(overrides: Partial<TaskPanelsProps> = {}) {
  const props: TaskPanelsProps = {
    task, machine: null, panel: null, panelCtx: localCtx, usage: null, usageLoading: false, events: [],
    changedFiles: [], reviewBusy: false, terminal: false, workspaceOpenPath: null, workspaceOpenNonce: 0,
    selectedWorkspaceId: null, onSelectWorkspace: vi.fn(), onOpenPath: vi.fn(), onOpenFilesPanel: vi.fn(),
    onOpenPr: vi.fn(), onShowFiles: vi.fn(), onKeepAll: vi.fn(), onDiscardAll: vi.fn(), onPublish: vi.fn(),
    onFindFile: vi.fn(), onClosePanel: vi.fn(), publishDraft: { title: "Fix the panels", body: "Body" },
    onPublishRowChanged: vi.fn(), ...overrides,
  };
  const el = (next: Partial<TaskPanelsProps> = {}) => <MemoryRouter><TaskPanels {...props} {...next} /></MemoryRouter>;
  const utils = render(el());
  return { props, utils, rerender: (next: Partial<TaskPanelsProps> = {}) => utils.rerender(el(next)) };
}

describe("TaskPanels", () => {
  it("renders session rail when closed, respects active panel count, and tracks open surface title/tabs/close", async () => {
    const rail = setup();
    expect(screen.getAllByRole("complementary")[0]!.getAttribute("aria-label")).toBe(t("task.sessionRail"));
    rail.utils.unmount();

    const inactive = setup({ panel: "files", active: false });
    expect(panelOpenCount()).toBe(0);
    const app: Approval = { id: "a1", task_id: task.id, kind: "tool", payload: { tool: "write_file", input: { path: "/tmp/a.txt" } }, decision: "pending", created_at: 100 };
    const fl = render(<FloatingApproval approvals={[app]} titleFor={() => task.title} busy={{}} onDecide={vi.fn()} onOpenTask={vi.fn()} raised={false} screenKey={`/tasks/${task.id}`} expectsBottomChrome={false} />);
    expect(screen.getByRole("button", { name: new RegExp(t("chat.approve")) })).toBeTruthy();
    fl.unmount();
    inactive.utils.unmount();

    const files = setup({ panel: "files", active: true });
    expect(panelOpenCount()).toBe(1);
    expect(screen.getByRole("complementary", { name: t("workspace.title") })).toBeTruthy();
    expect(screen.queryByRole("tab", { name: t("publish.title") })).toBeNull();
    expect(screen.getAllByRole("tab")).toHaveLength(3);
    fireEvent.click(screen.getByRole("button", { name: t("workspace.close") }));
    expect(files.props.onClosePanel).toHaveBeenCalledTimes(1);
    files.utils.unmount();

    const pr = setup({ panel: "pr" });
    const regions = screen.getAllByRole("complementary");
    expect(regions).toHaveLength(1);
    expect(regions[0]!.getAttribute("aria-label")).toBe(t("pr.title"));
    expect(within(regions[0]!).getByRole("tab", { name: t("pr.title") }).getAttribute("aria-selected")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: t("pr.close") }));
    expect(pr.props.onClosePanel).toHaveBeenCalledTimes(1);
  });

  it("gates Publish to remote checkouts with a machine and pauses/revokes active media when deactivated", async () => {
    const noMachine = setup({ panel: "publish", machine: null, panelCtx: remoteCtx });
    expect(screen.queryByRole("complementary", { name: t("publish.title") })).toBeNull();
    noMachine.utils.unmount();

    const remoteFiles = setup({ panel: "files", panelCtx: remoteCtx, machine: { text: "node-1", known: true } });
    fireEvent.click(screen.getByRole("tab", { name: t("publish.title") }));
    expect(remoteFiles.props.onPublish).toHaveBeenCalledTimes(1);
    remoteFiles.utils.unmount();

    const pub = setup({ panel: "publish", panelCtx: remoteCtx, machine: { text: "node-1", known: true } });
    const reg = screen.getByRole("complementary", { name: t("publish.title") });
    expect(within(reg).getAllByRole("tab")).toHaveLength(4);
    expect(within(reg).getByRole("tab", { name: t("publish.title") }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("publish-pane").getAttribute("data-embedded")).toBe("true");
    expect(screen.getByTestId("publish-pane").getAttribute("data-row-changed")).toBe("true");
    pub.utils.unmount();

    const { utils, rerender } = setup({
      panel: "files", active: true,
      changedFiles: [{ path: `${task.cwd}/clip.mp4`, action: "write", tool: "claude-code", seq: 1 }],
    });
    fireEvent.click(screen.getByTitle(`${task.cwd}/clip.mp4`));
    const video = await waitFor(() => { const el = document.querySelector("video"); expect(el).toBeTruthy(); return el!; });
    const url = video.getAttribute("src");
    rerender({ active: false });
    await waitFor(() => expect(document.querySelector("video")).toBeNull());
    expect(pauseMedia).toHaveBeenCalled();
    expect(loadMedia).toHaveBeenCalled();
    expect(revokeObjectURL).toHaveBeenCalledWith(url);
    utils.unmount();
  });
});
