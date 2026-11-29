// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import type { Approval, Task, TaskEvent, TaskUsage } from "../../api/client";
import type { ChangedFile } from "../../lib/changedFiles";
import { panelOpenCount } from "../../lib/panelPresence";
import type { PanelContext } from "../../lib/panels";
import type { PublishDraft } from "../../lib/publishDraft";
import { t } from "../../i18n";
import FloatingApproval from "../cards/FloatingApproval";
import TaskPanels, { type TaskPanelsProps } from "./TaskPanels";

// The viewer is the only thing that loads monaco, which jsdom cannot resolve.
// This suite is about which surface renders and where its handlers point, not
// about what draws a file.
vi.mock("../workspace/CodeViewer", () => ({
  default: () => null,
}));

// The publish pane is the workspace panel's fourth tab. The wrapper records the
// `embedded` it was handed — the pane must bring no surface of its own and no
// second close — and the real component underneath is what would draw them if
// it were not embedded. Its form is PublishPanel's own suite's subject.
vi.mock("../pr/PublishPanel", async () => {
  const actual = await vi.importActual<typeof import("../pr/PublishPanel")>("../pr/PublishPanel");
  return {
    default: (props: Parameters<typeof actual.default>[0]) => (
      <div
        data-testid="publish-pane"
        data-embedded={String(props.embedded === true)}
        // The row refresh is how a publish's answer reaches the page; a pane
        // wired without it would look embedded and never update the Hub row.
        data-row-changed={String(typeof props.onRowChanged === "function")}
      >
        <actual.default {...props} />
      </div>
    ),
  };
});

// WorkspacePanel reads its generations, tree and diff on mount. None of that is
// the subject here; the panel's own suite covers it. Answering with empty
// results keeps the surfaces rendered without a network.
vi.mock("../../api/client", async () => {
  const actual = await vi.importActual<typeof import("../../api/client")>("../../api/client");
  return {
    ...actual,
    listTaskWorkspaces: () => Promise.resolve([]),
    listTaskSourceTree: () => Promise.resolve({ path: ".", entries: [] }),
    listWorkspaceTree: () => Promise.resolve({ path: ".", entries: [] }),
    getTaskSourceChanges: () => Promise.resolve({ changes: [] }),
    getWorkspaceDiff: () => Promise.resolve({ files: [] }),
    // The pull-request panel reads its branch on mount. Nothing has been
    // observed here; a failed read is not the subject of this suite, so it
    // resolves an empty snapshot without asking GitHub.
    getTaskPullRequest: () => Promise.resolve({ gh: { available: true }, observations: [] }),
    refreshTaskPullRequest: () => Promise.resolve({ gh: { available: true }, observations: [] }),
    // KIN-RESULT-004: opening a media row reads its bytes through this route;
    // the player's own suite owns the read's failure modes.
    fetchFileBytes: () => Promise.resolve(new Blob([new Uint8Array(4)])),
  };
});

Element.prototype.scrollIntoView = vi.fn();

const createObjectURL = vi.fn(() => "blob:panel-media");
const revokeObjectURL = vi.fn();
Object.assign(URL, { createObjectURL, revokeObjectURL });
const pauseMedia = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
const loadMedia = vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});

/**
 * The session's floating surfaces, extracted from `TaskDetailPage`. The pull
 * request is the workspace panel's third tab now, not a surface beside it.
 *
 * What is pinned here is the contract the extraction must not blur: the page
 * owns state and handlers, this component only decides which surface is open
 * and passes the page's callbacks straight through. The rail is always there
 * (CSS hides it below 1600px); the workspace panel is one container whose tabs
 * are the lenses, the pull request and publish, and publish additionally needs
 * a machine to publish to.
 */

const task: Task = {
  id: "task-1",
  title: "Fix the panels",
  agent: "kin",
  cwd: "/tmp/example",
  prompt: "Fix the panels",
  status: "running",
  tokens_in: 0,
  tokens_out: 0,
  created_at: 1_700_000_000_000,
  event_epoch: 0,
};

function approval(id: string, taskId: string, createdAt: number): Approval {
  return {
    id,
    task_id: taskId,
    kind: "tool",
    payload: { tool: "write_file", input: { path: "/tmp/a.txt" } },
    decision: "pending",
    created_at: createdAt,
  };
}

const remoteMachine = { text: "node-1", known: true };

const draft: PublishDraft = { title: "Fix the panels", body: "Body" };

const localCtx: PanelContext = { taskId: task.id, remote: false, desktop: false };
const remoteCtx: PanelContext = { taskId: task.id, remote: true, desktop: false };

function setup(overrides: Partial<TaskPanelsProps> = {}) {
  const props: TaskPanelsProps = {
    task,
    machine: null,
    panel: null,
    panelCtx: localCtx,
    usage: null as TaskUsage | null,
    usageLoading: false,
    events: [] as TaskEvent[],
    changedFiles: [] as ChangedFile[],
    reviewBusy: false,
    terminal: false,
    workspaceOpenPath: null,
    workspaceOpenNonce: 0,
    selectedWorkspaceId: null,
    onSelectWorkspace: vi.fn(),
    onOpenPath: vi.fn(),
    onOpenFilesPanel: vi.fn(),
    onOpenPr: vi.fn(),
    onShowFiles: vi.fn(),
    onKeepAll: vi.fn(),
    onDiscardAll: vi.fn(),
    onPublish: vi.fn(),
    onFindFile: vi.fn(),
    onClosePanel: vi.fn(),
    publishDraft: draft,
    onPublishRowChanged: vi.fn(),
    ...overrides,
  };
  const element = (next: Partial<TaskPanelsProps> = {}) => (
    <MemoryRouter>
      <TaskPanels {...props} {...next} />
    </MemoryRouter>
  );
  const utils = render(element());
  return {
    props,
    utils,
    // The host hides a visited conversation by re-rendering it with `active`
    // off, not by unmounting it.
    rerender: (next: Partial<TaskPanelsProps> = {}) => utils.rerender(element(next)),
  };
}

describe("TaskPanels", () => {
  it("renders the session rail when no panel is open", () => {
    setup();
    // The rail is the only landmark: no panel surface draws over the chat.
    const regions = screen.getAllByRole("complementary");
    expect(regions).toHaveLength(1);
    expect(regions[0].getAttribute("aria-label")).toBe(t("task.sessionRail"));
  });

  it("renders the workspace surface under its translated title", () => {
    setup({ panel: "files" });
    expect(screen.getByRole("complementary", { name: t("workspace.title") })).toBeTruthy();
  });

  it("a panel remembered in a hidden pane does not take the screen", () => {
    // The host keeps visited conversations mounted and hides the ones off
    // screen, so a panel left open in one of them is mounted too — but it is
    // not painted and can cover nothing. Registering it would make the
    // floating approval keep only its strip on an unrelated screen, and the
    // decision card would never mount there.
    setup({ panel: "files", active: false });
    expect(panelOpenCount()).toBe(0);

    render(
      <FloatingApproval
        approvals={[approval("approval-1", task.id, 100)]}
        titleFor={() => task.title}
        busy={{}}
        onDecide={vi.fn()}
        onOpenTask={vi.fn()}
        raised={false}
        screenKey={`/tasks/${task.id}`}
        expectsBottomChrome={false}
      />,
    );

    // The card, not just the strip: with nothing visible owning the screen,
    // this approval has nothing to be kept off.
    expect(screen.getByRole("button", { name: new RegExp(t("chat.approve")) })).toBeTruthy();
    expect(screen.getByRole("button", { name: new RegExp(t("chat.deny")) })).toBeTruthy();
  });

  it("the pane on screen registers its open panel", () => {
    // The other half of the contract: the `hidden` wiring above must not stop
    // the pane the reader is actually looking at from registering.
    setup({ panel: "files", active: true });
    expect(panelOpenCount()).toBe(1);
  });

  it("KIN-RESULT-004: a player stops when its conversation leaves the screen", async () => {
    // The host hides a visited conversation rather than unmounting it, so
    // `active` must reach the panel: a player left mounted keeps playing with
    // nothing on screen to pause it.
    const media: ChangedFile = {
      path: `${task.cwd}/clip.mp4`,
      action: "write",
      tool: "claude-code",
      seq: 1,
    };
    const { utils, rerender } = setup({
      panel: "files",
      active: true,
      changedFiles: [media],
    });
    fireEvent.click(screen.getByTitle(`${task.cwd}/clip.mp4`));
    const video = await waitFor(() => {
      const el = document.querySelector("video");
      expect(el).toBeTruthy();
      return el as HTMLVideoElement;
    });
    const url = video.getAttribute("src");

    rerender({ active: false });

    await waitFor(() => expect(document.querySelector("video")).toBeNull());
    expect(pauseMedia).toHaveBeenCalled();
    expect(loadMedia).toHaveBeenCalled();
    expect(revokeObjectURL).toHaveBeenCalledWith(url);
    utils.unmount();
  });

  it("renders no publish surface without a machine", () => {
    // The registry allows it, but there is no machine to publish to: no
    // surface opens rather than an empty one.
    setup({ panel: "publish", machine: null, panelCtx: remoteCtx });
    expect(screen.queryByText(t("publish.title"))).toBeNull();
    // Only the rail's landmark remains: no surface opened in its place.
    expect(screen.queryByRole("complementary", { name: t("publish.title") })).toBeNull();
    expect(screen.queryByRole("complementary", { name: t("workspace.title") })).toBeNull();
  });

  it("publish renders inside the one panel surface", () => {
    setup({ panel: "publish", panelCtx: remoteCtx, machine: remoteMachine });

    // One container, named for the surface in front: publish is a tab of the
    // workspace panel, not a sheet drawn over it.
    const regions = screen.getAllByRole("complementary");
    expect(regions).toHaveLength(1);
    expect(regions[0]!.getAttribute("aria-label")).toBe(t("publish.title"));

    // …and the panel's one strip is inside it, with publish selected.
    const strip = within(regions[0]!).getByRole("tablist");
    expect(within(strip).getAllByRole("tab")).toHaveLength(4);
    expect(
      within(strip)
        .getByRole("tab", { name: t("publish.title") })
        .getAttribute("aria-selected"),
    ).toBe("true");

    // The pane is drawn embedded: it brings no second landmark and no second
    // close, so the container's close is the only one on screen.
    expect(screen.getByTestId("publish-pane").getAttribute("data-embedded")).toBe("true");
    expect(screen.getByTestId("publish-pane").getAttribute("data-row-changed")).toBe("true");
    expect(screen.getAllByRole("button", { name: t("publish.close") })).toHaveLength(1);
  });

  it("publish is offered only for a remote checkout", () => {
    const local = setup({ panel: "files", panelCtx: localCtx });
    // The tab strip is the offer: a checkout this Hub holds has nothing to
    // publish from here, so the tab is absent rather than disabled.
    expect(screen.queryByRole("tab", { name: t("publish.title") })).toBeNull();
    expect(screen.getAllByRole("tab")).toHaveLength(3);
    local.utils.unmount();

    const { props } = setup({ panel: "files", panelCtx: remoteCtx, machine: remoteMachine });
    fireEvent.click(screen.getByRole("tab", { name: t("publish.title") }));
    // The page owns the address, so the tab asks for the surface.
    expect(props.onPublish).toHaveBeenCalledTimes(1);
  });

  it("renders the pull request surface under its translated title", async () => {
    const { utils } = setup({ panel: "pr" });
    expect(await screen.findByRole("complementary", { name: t("pr.title") })).toBeTruthy();
    utils.unmount();

    // It is the same one-surface rule as the other panels: nothing open means
    // no PR surface anywhere.
    setup({ panel: null });
    expect(screen.queryByRole("complementary", { name: t("pr.title") })).toBeNull();
    expect(screen.queryByText(t("pr.title"))).toBeNull();
  });

  it("renders the pull request body inside the workspace container, not a second surface", () => {
    setup({ panel: "pr" });

    // One container, named for the surface in front: the PR is a tab of the
    // workspace panel, not a sheet of its own.
    const regions = screen.getAllByRole("complementary");
    expect(regions).toHaveLength(1);
    expect(regions[0]!.getAttribute("aria-label")).toBe(t("pr.title"));

    // …and the panel's one tab strip lives inside it, with PR selected.
    const strip = within(regions[0]!).getByRole("tablist");
    expect(within(strip).getAllByRole("tab")).toHaveLength(3);
    expect(
      within(strip)
        .getByRole("tab", { name: t("pr.title") })
        .getAttribute("aria-selected"),
    ).toBe("true");
  });

  it("names the container by the surface in front", () => {
    const pr = setup({ panel: "pr" });
    expect(screen.getByRole("complementary", { name: t("pr.title") })).toBeTruthy();
    expect(screen.queryByRole("complementary", { name: t("workspace.title") })).toBeNull();
    pr.utils.unmount();

    setup({ panel: "files" });
    expect(screen.getByRole("complementary", { name: t("workspace.title") })).toBeTruthy();
    expect(screen.queryByRole("complementary", { name: t("pr.title") })).toBeNull();
  });

  it("closes the PR surface through the container's one close button", () => {
    const { props } = setup({ panel: "pr" });

    // The container owns the close. The PR body draws no second one, so the
    // label the reader gets is the PR's own.
    const closes = screen.getAllByRole("button", { name: t("pr.close") });
    expect(closes).toHaveLength(1);
    fireEvent.click(closes[0]!);
    expect(props.onClosePanel).toHaveBeenCalledTimes(1);
  });

  it("forwards the page's close to the open surface", () => {
    const { props } = setup({ panel: "files" });
    fireEvent.click(screen.getByRole("button", { name: t("workspace.close") }));
    expect(props.onClosePanel).toHaveBeenCalledTimes(1);
  });
});
