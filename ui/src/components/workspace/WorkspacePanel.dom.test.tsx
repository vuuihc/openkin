// @vitest-environment jsdom
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createJiti } from "jiti";
import { useRef, useState, type ComponentProps, type ReactNode } from "react";
import { compile, type Config } from "tailwindcss";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ApiError, type TaskEvent } from "../../api/client";
import { setLocale, t } from "../../i18n";
import type { ChangedFile } from "../../lib/changedFiles";
import type { ExternalApp } from "../../lib/desktop";
import { toWorkspaceRelativePath } from "../../lib/paths";
import { useAppStore } from "../../store/appStore";
import { AstryxProvider } from "../../design/AstryxProvider";
import Button from "../ui/Button";
import type { DiffComment } from "./diffCommentAnchor";
import WorkspacePanel from "./WorkspacePanel";
import panelSource from "./WorkspacePanel.tsx?raw";

vi.mock("./CodeViewer", () => ({
  default: ({ path, error }: { path?: string; error?: string | null }) =>
    error ? <div role="alert">{error}</div> : <div data-testid="code-viewer">{path}</div>,
}));

const api = vi.hoisted(() => ({
  readTaskSourceFile: vi.fn(),
  readWorkspaceFile: vi.fn(),
  fetchFileBytes: vi.fn(),
  getWorkspaceDiff: vi.fn(),
}));
const desktop = vi.hoisted(() => ({
  isKinDesktop: vi.fn(() => false),
  listExternalApps: vi.fn(),
  openInExternalApp: vi.fn(),
}));

vi.mock("../../api/client", async () => {
  const actual = await vi.importActual<typeof import("../../api/client")>("../../api/client");
  return {
    ...actual,
    fetchFileBytes: (...args: unknown[]) => api.fetchFileBytes(...args),
    readTaskSourceFile: (...args: unknown[]) => api.readTaskSourceFile(...args),
    readWorkspaceFile: (...args: unknown[]) => api.readWorkspaceFile(...args),
    listTaskSourceTree: () => Promise.resolve({ path: ".", entries: [{ name: "a.ts", type: "file", size: 1 }] }),
    listWorkspaceTree: () => Promise.resolve({ path: ".", entries: [{ name: "a.ts", type: "file", size: 1 }] }),
    listTaskWorkspaces: () => Promise.resolve([]),
    getTaskSourceChanges: () => Promise.resolve({ changes: [] }),
    getWorkspaceDiff: (...args: unknown[]) => api.getWorkspaceDiff(...args),
  };
});

vi.mock("../../lib/desktop", async () => {
  const actual = await vi.importActual<typeof import("../../lib/desktop")>("../../lib/desktop");
  return { ...actual, isKinDesktop: desktop.isKinDesktop, listExternalApps: desktop.listExternalApps, openInExternalApp: desktop.openInExternalApp };
});

const CWD = "/Users/owner/project";
const TASK = "task-1";
const STORAGE_KEY = `kin.diffComments.${TASK}`;
Element.prototype.scrollIntoView = vi.fn();

const createObjectURL = vi.fn();
const revokeObjectURL = vi.fn();
const savedDownloads: Array<{ download: string; href: string }> = [];
const anchorClick = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
  savedDownloads.push({ download: this.download, href: this.href });
});
const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
const loadSpy = vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});

const changedFile = (name: string, additions = 3, deletions = 1): ChangedFile =>
  ({ path: name.startsWith("/") ? name : `${CWD}/${name}`, action: "write", tool: "claude-code", seq: 1, additions, deletions });
const SEVEN: ChangedFile[] = [20, 20, 20, 20, 20, 20, 8].map((additions, i) => ({ ...changedFile(`src/f${i + 1}.ts`, additions, 8), seq: i + 1 }));
const COMMENTS: DiffComment[] = [
  { id: "comment-1", path: "src/f1.ts", hunkHeader: "@@ -10,3 +10,3 @@", quote: "const answer = 42;", line: 12, text: "why 42?", createdAt: 1 },
  { id: "comment-2", path: "src/f1.ts", hunkHeader: "@@ -40,2 +41,3 @@", quote: "return answer;", line: 43, text: "return the named constant instead.", createdAt: 2 },
  { id: "comment-3", path: "src/f2.ts", hunkHeader: "@@ -1,2 +1,2 @@", quote: "export const x = 1;", line: 2, text: "give this a name that says what it is.", createdAt: 3 },
];
const currentRound = (paths: string[]): TaskEvent[] => [
  { task_id: TASK, event_epoch: 1, seq: 10, ts: 10, type: "message", payload: { role: "user", speaker: "user", content: [{ type: "text", text: "go" }] } },
  ...paths.map((path, i) => ({ task_id: TASK, event_epoch: 1, seq: 11 + i, ts: 11 + i, type: "tool_use", payload: { name: "write_file", input: { path, content: "x\n" } } }) as TaskEvent),
];

const stubWidth = (width: number) => Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => width });
const restoreWidth = () => delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth;
const stubPointer = (coarse: boolean) => vi.stubGlobal("matchMedia", (q: string) => ({ matches: coarse && q.includes("pointer: coarse"), addEventListener: () => {}, removeEventListener: () => {} }));

function renderPanel(over: Partial<ComponentProps<typeof WorkspacePanel>> & { surface?: "files" | "pr" | "publish"; prPane?: ReactNode; publishPane?: ReactNode } = {}) {
  const onOpenPr = vi.fn(over.onOpenPr ?? (() => {}));
  const onShowFiles = vi.fn(over.onShowFiles ?? (() => {}));
  const view = render(<AstryxProvider><WorkspacePanel taskId={TASK} cwd={CWD} changedFiles={SEVEN} events={[]} {...over} onOpenPr={onOpenPr} onShowFiles={onShowFiles} /></AstryxProvider>);
  return { ...view, onOpenPr, onShowFiles };
}

function openNamedFile(name: string, content = "", opts: { truncated?: boolean; fail?: string; selectedWorkspaceId?: string } = {}) {
  if (opts.fail) api.readTaskSourceFile.mockRejectedValue(new ApiError(400, opts.fail));
  else api.readTaskSourceFile.mockResolvedValue({ path: name, content, binary: false, size: content.length, truncated: opts.truncated ?? false });
  const view = renderPanel({ changedFiles: [changedFile(name)], selectedWorkspaceId: opts.selectedWorkspaceId });
  fireEvent.click(screen.getByTitle(`${CWD}/${name}`));
  return view;
}

const tabs = () => screen.getAllByRole("tab");
const summary = () => screen.queryByTestId("workspace-turn-summary");
const panes = (container: HTMLElement) => container.querySelector("[data-panes]");
const hasToken = (el: Element | null | undefined, token: string) => (el?.className ?? "").split(/\s+/).includes(token);
const backBtn = () => screen.queryByRole("button", { name: t("workspace.backToFiles") });
const queryFrame = (name: string) => (screen.queryAllByTitle(`${CWD}/${name}`).find((e) => e.tagName === "IFRAME") as HTMLIFrameElement) ?? null;

beforeEach(() => {
  setLocale("en");
  useAppStore.setState({ lensPick: null });
  localStorage.clear();
  api.readTaskSourceFile.mockReset().mockResolvedValue({ path: "src/a.ts", content: "hi", binary: false });
  api.readWorkspaceFile.mockReset().mockResolvedValue({ path: "src/a.ts", content: "hi", binary: false });
  api.fetchFileBytes.mockReset().mockResolvedValue(new Blob([new Uint8Array(4)]));
  api.getWorkspaceDiff.mockReset().mockResolvedValue({ changes: [] });
  desktop.isKinDesktop.mockReset().mockReturnValue(false);
  desktop.listExternalApps.mockReset().mockResolvedValue([]);
  desktop.openInExternalApp.mockReset().mockResolvedValue({ ok: true });
  anchorClick.mockClear();
  savedDownloads.length = 0;
  let made = 0;
  createObjectURL.mockReset().mockImplementation(() => `blob:preview-${(made += 1)}`);
  revokeObjectURL.mockReset();
  Object.assign(URL, { createObjectURL, revokeObjectURL });
  pauseSpy.mockClear();
  loadSpy.mockClear();
});

afterEach(() => { restoreWidth(); vi.unstubAllGlobals(); });

describe("WorkspacePanel tabs, surfaces & turn scopes", () => {
  it("renders shared Tabs, switches lenses, disables empty Changes, and coordinates PR/Publish surfaces with keyboard", async () => {
    expect(panelSource).toContain("<Tabs");
    expect(panelSource).not.toContain("TabButton");
    expect(panelSource).not.toMatch(/<button[^>]*role="tab"/);

    const empty = renderPanel({ changedFiles: [] });
    expect(tabs()[0]?.getAttribute("aria-disabled")).toBe("true");
    expect(tabs()[1]?.getAttribute("aria-selected")).toBe("true");
    fireEvent.click(tabs()[0]!);
    expect(useAppStore.getState().lensPick).toBeNull();
    fireEvent.click(tabs()[2]!);
    expect(empty.onOpenPr).toHaveBeenCalledTimes(1);
    empty.unmount();

    const onOpenPublish = vi.fn();
    const normal = renderPanel({ onOpenPublish });
    expect(screen.getAllByRole("tablist")).toHaveLength(1);
    expect(tabs()).toHaveLength(4);
    expect(tabs()[0]?.textContent).toContain("7");
    expect(summary()?.textContent).toMatch(/128.*56/);
    fireEvent.click(tabs()[1]!);
    await waitFor(() => expect(tabs()[1]?.getAttribute("aria-selected")).toBe("true"));
    expect(useAppStore.getState().lensPick).toEqual({ taskId: TASK, view: "source", lens: "files" });
    await waitFor(() => expect(summary()).toBeNull());
    fireEvent.click(tabs()[3]!);
    expect(onOpenPublish).toHaveBeenCalledTimes(1);
    normal.unmount();

    function SurfaceSwitch() {
      const [surface, setSurface] = useState<"files" | "pr" | "publish">("files");
      return (
        <AstryxProvider>
          <WorkspacePanel
            taskId={TASK} cwd={CWD} changedFiles={SEVEN} events={[]} surface={surface}
            prPane={<div data-testid="pr-pane" />} publishPane={<div data-testid="publish-pane" />}
            onOpenPr={() => setSurface("pr")} onOpenPublish={() => setSurface("publish")} onShowFiles={() => setSurface("files")} onClose={vi.fn()}
          />
        </AstryxProvider>
      );
    }
    render(<SurfaceSwitch />);
    tabs()[1]!.focus();
    fireEvent.keyDown(tabs()[1]!, { key: "ArrowRight" });
    await waitFor(() => expect(screen.getByTestId("pr-pane")).toBeTruthy());
    expect(tabs()[2]?.getAttribute("aria-selected")).toBe("true");
    await waitFor(() => expect(document.activeElement).toBe(tabs()[2]));
    fireEvent.click(tabs()[3]!);
    await waitFor(() => expect(screen.getByTestId("publish-pane")).toBeTruthy());
    expect(screen.getAllByRole("button", { name: t("publish.close") })).toHaveLength(1);
    fireEvent.click(tabs()[0]!);
    await waitFor(() => expect(screen.queryByTestId("publish-pane")).toBeNull());
    expect(screen.getAllByRole("button", { name: t("workspace.close") })).toHaveLength(1);
  });

  it("narrows to current round, closes excluded open file, and omits scope on full/empty/snapshot", async () => {
    const noBoundary = renderPanel();
    expect(screen.queryByRole("button", { name: t("chat.evidence.title") })).toBeNull();
    noBoundary.unmount();

    const decoy = changedFile("docs/README.md", 1, 0);
    const scoped = renderPanel({ changedFiles: [...SEVEN, decoy], events: currentRound(["src/f1.ts", "src/f2.ts", "src/f3.ts"]) });
    fireEvent.click(screen.getByTitle(SEVEN[6]!.path));
    await waitFor(() => expect(screen.getByTestId("code-viewer").textContent).toBe(SEVEN[6]!.path));

    fireEvent.click(screen.getByRole("button", { name: t("chat.evidence.title") }));
    await waitFor(() => expect(screen.queryByTestId("code-viewer")).toBeNull());
    expect(screen.queryByTitle(SEVEN[6]!.path)).toBeNull();
    expect(tabs()[0]?.textContent).toContain("3");
    expect(summary()?.textContent).toMatch(/60.*24/);
    await waitFor(() => expect(document.activeElement).toBe(tabs()[0]));

    fireEvent.click(screen.getByRole("button", { name: t("workspace.tabChanges") }));
    await waitFor(() => expect(screen.getByTitle(SEVEN[6]!.path)).toBeTruthy());
    scoped.unmount();

    api.getWorkspaceDiff.mockResolvedValue({ changes: [{ path: "src/f1.ts", status: "modified", additions: 20, deletions: 8 }] });
    const snap = renderPanel({ changedFiles: [], selectedWorkspaceId: "gen-1", events: currentRound(["src/f1.ts"]) });
    await waitFor(() => expect(summary()).toBeTruthy());
    expect(screen.queryByRole("button", { name: t("chat.evidence.title") })).toBeNull();
    snap.unmount();

    renderPanel({ changedFiles: [{ path: `${CWD}/src/gone.ts`, action: "delete", tool: "claude-code", seq: 1 }] });
    expect(summary()?.textContent).toContain(t("workspace.changed.noLineDelta"));
  });
});

describe("WorkspacePanel media, HTML, CSV, binary & open-in previews", () => {
  it("plays audio/video lazily, pauses & revokes URLs on switch/inactive/unmount, and restores focus on back", async () => {
    stubWidth(620);
    function PageHarness({ dropOnBack }: { dropOnBack: boolean }) {
      const [showListNonce, setShowListNonce] = useState(0);
      return (
        <WorkspacePanel
          taskId={TASK} cwd={CWD} events={[]} showListNonce={showListNonce}
          changedFiles={dropOnBack && showListNonce ? [] : [changedFile("clip.mp4"), changedFile("track.mp3")]}
          onSelectPath={(path) => { if (path === CWD) setShowListNonce((n) => n + 1); }}
        />
      );
    }
    const v1 = render(<PageHarness dropOnBack={false} />);
    const row = v1.container.querySelector<HTMLElement>("aside [data-workspace-row]")!;
    fireEvent.click(row);
    const video = await waitFor(() => { const el = v1.container.querySelector("video"); expect(el).toBeTruthy(); return el!; });
    expect(video.paused).toBe(true);
    const firstUrl = video.getAttribute("src");
    expect(api.fetchFileBytes).toHaveBeenCalledWith("/api/tasks/task-1/source/file?path=clip.mp4&raw=1", { timeoutMs: 15000 });
    expect(api.readTaskSourceFile).not.toHaveBeenCalled();

    fireEvent.click(backBtn()!);
    await waitFor(() => expect(document.activeElement).toBe(row));
    expect(panes(v1.container)?.getAttribute("data-phone-view")).toBe("list");

    fireEvent.click(screen.getByTitle(`${CWD}/track.mp3`));
    await waitFor(() => expect(v1.container.querySelector("audio")?.paused).toBe(true));
    expect(pauseSpy).toHaveBeenCalled();
    expect(revokeObjectURL).toHaveBeenCalledWith(firstUrl);
    v1.unmount();

    const v2 = render(<PageHarness dropOnBack />);
    fireEvent.click(v2.container.querySelector<HTMLElement>("aside [data-workspace-row]")!);
    await waitFor(() => expect(v2.container.querySelector("video")).toBeTruthy());
    fireEvent.click(backBtn()!);
    await waitFor(() => expect(document.activeElement).toBe(v2.container.querySelector('aside [role="tab"][aria-selected="true"]')));
    v2.unmount();

    const active = render(<WorkspacePanel taskId={TASK} cwd={CWD} changedFiles={[changedFile("clip.mp4")]} events={[]} active openPath="clip.mp4" openNonce={1} />);
    await waitFor(() => expect(active.container.querySelector("video")).toBeTruthy());
    active.rerender(<WorkspacePanel taskId={TASK} cwd={CWD} changedFiles={[changedFile("clip.mp4")]} events={[]} active={false} openPath="clip.mp4" openNonce={1} />);
    await waitFor(() => expect(active.container.querySelector("video")).toBeNull());
    expect(loadSpy).toHaveBeenCalled();
  });

  it("renders sandboxed HTML preview, toggles code/preview, and enforces CSP/notices", async () => {
    const view = openNamedFile("design.html", '<style>h1{font-size:21px}</style><script>alert(1)</script><p onclick="x()">Hello</p>');
    await waitFor(() => expect(queryFrame("design.html")).not.toBeNull());
    const frame = queryFrame("design.html")!;
    expect(frame.getAttribute("sandbox")).toBe("");
    const srcdoc = frame.getAttribute("srcdoc") ?? "";
    expect(srcdoc.toLowerCase()).not.toContain("<script");
    expect(srcdoc).not.toContain("onclick");
    expect(within(screen.getByTestId("html-preview-header")).getByText(`${CWD}/design.html`)).toBeTruthy();

    for (const name of [t("workspace.viewer.preview"), t("workspace.viewer.code")]) expect(screen.getByRole("button", { name }).className).toContain("min-h-11!");
    fireEvent.click(screen.getByRole("button", { name: t("workspace.viewer.code") }));
    expect(await screen.findByTestId("code-viewer")).toBeTruthy();
    view.unmount();

    openNamedFile("design.html", "<h1>Half</h1>", { truncated: true });
    expect(await screen.findByText(t("workspace.viewer.htmlIncomplete"))).toBeTruthy();
    openNamedFile("empty.html", "");
    expect(await screen.findByText(t("workspace.viewer.htmlEmpty"))).toBeTruthy();
  });

  it("previews images, binaries, CSV tables, SVG source, failed reads with retry, and desktop open-in", async () => {
    api.fetchFileBytes.mockResolvedValue(new Blob([new Uint8Array([0x89, 0x50])], { type: "image/png" }));
    const imgView = openNamedFile("shot.png");
    expect((await screen.findByRole("img", { name: `${CWD}/shot.png` })).getAttribute("src")).toBe("blob:preview-1");
    imgView.unmount();
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:preview-1");

    const csv = openNamedFile("inventory.csv", "name,qty\napple,3\n");
    await waitFor(() => expect(screen.getByRole("table")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: t("workspace.viewer.code") }));
    await waitFor(() => expect(screen.getByTestId("code-viewer")).toBeTruthy());
    csv.unmount();

    const emptyCsv = openNamedFile("empty.csv", "");
    await waitFor(() => expect(screen.getByText(t("workspace.viewer.tableEmpty"))).toBeTruthy());
    emptyCsv.unmount();

    const svg = openNamedFile("logo.svg", "<svg/>");
    await waitFor(() => expect(screen.getByTestId("code-viewer")).toBeTruthy());
    expect(screen.queryByRole("img")).toBeNull();
    svg.unmount();

    api.readTaskSourceFile.mockRejectedValueOnce(new ApiError(400, "file is not valid UTF-8")).mockResolvedValueOnce({ path: "notes.md", content: "ok", binary: false });
    const retryView = renderPanel({ changedFiles: [changedFile("notes.md")] });
    fireEvent.click(screen.getByTitle(`${CWD}/notes.md`));
    expect((await screen.findByRole("alert")).textContent).toContain("not valid UTF-8");
    fireEvent.click(screen.getByRole("button", { name: t("workspace.viewer.retry") }));
    await waitFor(() => expect(screen.getByTestId("code-viewer").textContent).toBe(`${CWD}/notes.md`));
    retryView.unmount();

    const outsideView = renderPanel({ changedFiles: [changedFile("/Users/owner/elsewhere/a.ts")] });
    fireEvent.click(screen.getByTitle("/Users/owner/elsewhere/a.ts"));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByRole("button", { name: t("workspace.viewer.retry") })).toBeNull();
    outsideView.unmount();

    desktop.isKinDesktop.mockReturnValue(true);
    desktop.listExternalApps.mockResolvedValue([{ id: "finder", label: "Finder", labelKey: "finder" } satisfies ExternalApp]);
    api.fetchFileBytes.mockRejectedValueOnce(new ApiError(500, "daemon refused")).mockResolvedValueOnce(new Blob(["%PDF-"]));
    const bin = openNamedFile("report.pdf");
    expect(screen.getByText(t("workspace.viewer.binaryHintDesktop"))).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: t("workspace.openWith.button") }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Finder" }));
    expect(desktop.openInExternalApp).toHaveBeenCalledWith(`${CWD}/report.pdf`, "finder");
    fireEvent.click(screen.getByRole("button", { name: t("workspace.viewer.download") }));
    expect((await screen.findByRole("alert")).textContent).toContain("daemon refused");
    fireEvent.click(screen.getByRole("button", { name: t("workspace.viewer.download") }));
    await waitFor(() => expect(savedDownloads[0]?.download).toBe("report.pdf"));
    bin.unmount();

    desktop.isKinDesktop.mockReturnValue(false);
    openNamedFile("report.pdf");
    expect(screen.queryByRole("button", { name: t("workspace.openWith.button") })).toBeNull();
    expect(screen.getByText(t("workspace.viewer.binaryHint"))).toBeTruthy();
  });
});

describe("WorkspacePanel layout width, selection links, comments & Escape", () => {
  it.each([[380, "stacked", true], [900, "split", false]])("adapts split/stacked layout to panel container width (%ipx)", (width, expectedMode, expectHiddenViewer) => {
    stubWidth(width);
    const { container } = renderPanel({ changedFiles: [changedFile("src/a.ts")] });
    expect(panes(container)?.getAttribute("data-panes")).toBe(expectedMode);
    expect(hasToken(container.querySelector('[data-pane="viewer"]'), "hidden")).toBe(expectHiddenViewer);
  });

  it("handles phone pane navigation, focus movement, task reset, and finder button", async () => {
    stubWidth(390);
    const onFindFile = vi.fn();
    const { container, rerender } = renderPanel({ changedFiles: [changedFile("src/a.ts")], onFindFile, onClose: vi.fn() });
    expect(screen.getByRole("button", { name: t("workspace.close") }).className).toContain("h-11");
    const finder = screen.getByRole("button", { name: t("workspace.find.action") });
    expect(finder.closest('[role="tablist"]')).toBeNull();
    fireEvent.click(finder);
    expect(onFindFile).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTitle(`${CWD}/src/a.ts`));
    await waitFor(() => expect(panes(container)?.getAttribute("data-phone-view")).toBe("file"));
    await waitFor(() => expect(document.activeElement).toBe(backBtn()));
    expect(backBtn()!.className).toContain("h-11");

    fireEvent.click(backBtn()!);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTitle(`${CWD}/src/a.ts`)));

    rerender(<AstryxProvider><WorkspacePanel taskId="task-2" cwd={CWD} changedFiles={[changedFile("src/a.ts")]} events={[]} /></AstryxProvider>);
    expect(panes(container)?.getAttribute("data-phone-view")).toBe("list");
    expect(backBtn()).toBeNull();
  });

  it("routes selection picks to onSelectPath without feedback loops and respects link pulses", async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify([COMMENTS[0]!]));
    const onSelectPath = vi.fn();
    function Loop() {
      const [openPath, setOpenPath] = useState<string | null>(null);
      return (
        <AstryxProvider>
          <WorkspacePanel
            taskId={TASK} cwd={CWD} changedFiles={SEVEN} events={[]} openPath={openPath} openNonce={0} showListNonce={0}
            onSelectPath={(p) => { onSelectPath(p); setOpenPath(toWorkspaceRelativePath(CWD, p)); }}
          />
        </AstryxProvider>
      );
    }
    const loop = render(<Loop />);
    fireEvent.click(screen.getByTitle(SEVEN[0]!.path));
    await waitFor(() => expect(screen.getByTestId("code-viewer")).toBeTruthy());
    expect(onSelectPath).toHaveBeenCalledTimes(1);
    expect(api.readTaskSourceFile).toHaveBeenCalledTimes(1);
    loop.unmount();

    api.readTaskSourceFile.mockClear();
    onSelectPath.mockClear();
    const pulsed = renderPanel({ openPath: "src/a.ts", openNonce: 1, showListNonce: 0, onSelectPath });
    await waitFor(() => expect(screen.getByTestId("code-viewer").textContent).toBe("src/a.ts"));
    expect(onSelectPath).not.toHaveBeenCalled();

    pulsed.rerender(<AstryxProvider><WorkspacePanel taskId={TASK} cwd={CWD} changedFiles={SEVEN} events={[]} openPath={null} showListNonce={1} /></AstryxProvider>);
    await waitFor(() => expect(screen.queryByTestId("code-viewer")).toBeNull());
    expect(api.readTaskSourceFile).toHaveBeenCalledTimes(1);
  });

  it("sends queued diff comments, preserves on failure for retry, and isolates per-task storage", async () => {
    const empty = renderPanel({ onSendFollowUp: vi.fn(async () => {}) });
    expect(screen.queryByLabelText(t("workspace.comments.trayTitle"))).toBeNull();
    empty.unmount();

    localStorage.setItem(STORAGE_KEY, JSON.stringify(COMMENTS));
    const otherTask = renderPanel({ taskId: "task-2" });
    expect(screen.queryByLabelText(t("workspace.comments.trayTitle"))).toBeNull();
    otherTask.unmount();

    const onSend = vi.fn(async (_msg: string) => {}).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(undefined);
    renderPanel({ onSendFollowUp: onSend });
    const send = screen.getByRole("button", { name: t("workspace.comments.send", { count: 3 }) });
    fireEvent.click(send);
    expect(await screen.findByText(t("workspace.comments.sendFailed"))).toBeTruthy();
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual(COMMENTS);

    fireEvent.click(send);
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(2));
    expect(onSend.mock.calls[1]![0]).toContain("src/f1.ts:12\n@@ -10,3 +10,3 @@\n> const answer = 42;\n\nwhy 42?");
    expect(await screen.findByText(t("workspace.comments.sent"))).toBeTruthy();
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]")).toHaveLength(0);
  });

  it("unwinds one layer per Escape, restores trigger focus, and ignores external/menu/IME Escapes", async () => {
    stubWidth(380);
    const onClose = vi.fn();
    function Harness() {
      const [open, setOpen] = useState(false);
      const triggerRef = useRef<HTMLButtonElement>(null);
      return (
        <div>
          <Button ref={triggerRef} onClick={() => setOpen(true)}>open files</Button>
          <button type="button" data-testid="outside">outside</button>
          {open && <WorkspacePanel taskId={TASK} cwd={CWD} changedFiles={[changedFile("src/a.ts")]} events={[]} onClose={() => { setOpen(false); onClose(); }} />}
        </div>
      );
    }
    render(<Harness />);
    const trigger = screen.getByRole("button", { name: "open files" });
    trigger.focus();
    fireEvent.click(trigger);

    const row = () => screen.getByTitle(`${CWD}/src/a.ts`);
    fireEvent.keyDown(row(), { key: "Escape", isComposing: true });
    expect(onClose).not.toHaveBeenCalled();

    const claimed = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    claimed.preventDefault();
    act(() => { row().dispatchEvent(claimed); });
    expect(onClose).not.toHaveBeenCalled();

    const outside = screen.getByTestId("outside");
    outside.focus();
    fireEvent.keyDown(outside, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();

    const menu = document.createElement("div");
    menu.setAttribute("role", "menu");
    document.body.appendChild(menu);
    fireEvent.keyDown(row(), { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    menu.remove();

    fireEvent.click(row());
    await waitFor(() => expect(backBtn()).not.toBeNull());
    fireEvent.keyDown(backBtn()!, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    await waitFor(() => expect(document.activeElement).toBe(row()));

    fireEvent.keyDown(row(), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(trigger);
  });
});

function loadChromium(): {
  launch: (o: { channel: string; headless: boolean }) => Promise<{
    newPage: (o: { viewport: { width: number; height: number }; hasTouch: boolean }) => Promise<{
      setContent: (html: string, o?: { waitUntil?: string }) => Promise<void>;
      getByRole: (role: string, o: { name: string }) => { first: () => { boundingBox: () => Promise<{ width: number; height: number } | null> } };
      locator: (selector: string) => { count: () => Promise<number> };
    }>;
    close: () => Promise<void>;
  }>;
} | null {
  const require = createRequire(import.meta.url);
  for (const p of [process.env.PW_CORE, join(homedir(), ".kin/ux-proto-tools/node_modules/playwright-core")]) {
    if (!p) continue;
    try { return require(p).chromium; } catch { /* optional */ }
  }
  return null;
}

const chromium = loadChromium();
(chromium ? it : it.skip)("820 coarse media controls measure >= 44px in built CSS", async () => {
  if (!chromium) return;
  stubWidth(756);
  stubPointer(true);
  const { container } = openNamedFile("clip.mp4");
  await waitFor(() => expect(container.querySelector("video")).toBeTruthy());
  expect(hasToken(screen.getByRole("button", { name: t("workspace.viewer.download") }), "min-h-11!")).toBe(true);

  const candidates = new Set<string>();
  for (const el of container.querySelectorAll<HTMLElement>("*")) for (const t of (el.getAttribute("class") ?? "").split(/\s+/)) if (t) candidates.add(t);
  const uiRoot = existsSync(join(process.cwd(), "src/index.css")) ? process.cwd() : join(process.cwd(), "ui");
  const req = createRequire(join(uiRoot, "package.json"));
  const jiti = createJiti(join(uiRoot, "tailwind.config.ts"));
  const compiler = await compile(readFileSync(join(uiRoot, "src/index.css"), "utf8"), {
    base: join(uiRoot, "src"),
    loadStylesheet: async (id, base) => { const f = id === "tailwindcss" ? req.resolve("tailwindcss/index.css") : id.startsWith(".") ? resolve(base, id) : req.resolve(id); return { path: f, base: dirname(f), content: readFileSync(f, "utf8") }; },
    loadModule: async (id, base) => { const f = id.startsWith(".") ? resolve(base, id) : req.resolve(id); const m = (await jiti.import(f)) as Config | { default: Config }; return { path: f, base: dirname(f), module: "default" in m ? m.default : m }; },
  });
  const css = compiler.build([...candidates]);
  const browser = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 820, height: 1180 }, hasTouch: true });
    await page.setContent(`<!doctype html><html><head><style>${css}</style></head><body>${container.innerHTML}</body></html>`, { waitUntil: "domcontentloaded" });
    expect(await page.locator("video").count()).toBe(1);
    const box = await page.getByRole("button", { name: t("workspace.viewer.download") }).first().boundingBox();
    expect(box!.width).toBeGreaterThanOrEqual(44);
    expect(box!.height).toBeGreaterThanOrEqual(44);
  } finally {
    await browser.close();
  }
}, 120_000);
