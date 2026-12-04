import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fileTreeSource from "./FileTree.tsx?raw";
import generationPickerSource from "./WorkspaceGenerationPicker.tsx?raw";
import workspacePanelSource from "./WorkspacePanel.tsx?raw";
import {
  effectiveCurrentWorkspaceID,
  listWorkspaceViewTree,
  preferredWorkspaceID,
  readWorkspaceViewFile,
  resolveWorkspaceView,
  workspaceLifecycleRefreshKey,
  workspaceTreeEntries,
  workspaceViewFileBytesURL,
  workspaceViewKey,
} from "./workspaceView";

const fetchMock = vi.fn<typeof fetch>();
const genBase = { task_id: "task-1", source_root: "/repo", scope: ".", created_at: 1, updated_at: 1 };
const gen = (state: string, id = "g1", generation = 1) => ({ ...genBase, id, generation, state });

beforeEach(() => {
  fetchMock.mockImplementation(
    async () =>
      new Response(JSON.stringify({ view: "source", path: ".", entries: [], size: 0, content: "" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
  );
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

describe("workspaceView", () => {
  it.each([
    [null, "source", ["/api/tasks/task%2F1/source/tree?path=src+dir", "/api/tasks/task%2F1/source/file?path=README.md"]],
    ["generation/1", "generation", ["/api/tasks/task%2F1/workspaces/generation%2F1/tree?path=src+dir", "/api/tasks/task%2F1/workspaces/generation%2F1/file?path=README.md"]],
  ] as const)("routes %s to %s endpoints", async (selected, kind, expectedUrls) => {
    const view = resolveWorkspaceView(selected);
    await listWorkspaceViewTree(view, "task/1", "src dir");
    await readWorkspaceViewFile(view, "task/1", "README.md");
    expect(view).toMatchObject({ kind, workspaceId: selected, editable: false });
    expect(fetchMock.mock.calls.map(([u]) => String(u))).toEqual(expectedUrls);
  });

  it("allows edits only for current writable generations and resolves automatic vs explicit selection", () => {
    for (const s of ["active", "merge_blocked", "finalize_blocked"]) {
      expect(resolveWorkspaceView("g1", "g1", [gen(s)]).editable).toBe(true);
    }
    for (const s of ["provisioning", "ready", "finalizing", "integrated", "released", "orphaned", "legacy_pending"]) {
      expect(resolveWorkspaceView("g1", "g1", [gen(s)]).editable).toBe(false);
    }
    expect(resolveWorkspaceView("g1", "g2", [gen("active")]).editable).toBe(false);

    const gens = [gen("released", "g1", 1), gen("active", "g2", 2)];
    expect(effectiveCurrentWorkspaceID(null, [gen("released")])).toBeNull();
    expect(effectiveCurrentWorkspaceID("g1", gens)).toBe("g2");
    expect(resolveWorkspaceView(undefined, effectiveCurrentWorkspaceID(null, gens), gens)).toEqual({
      kind: "generation",
      workspaceId: "g2",
      generationState: "active",
      editable: true,
    });
    expect(resolveWorkspaceView(null, "g2", gens)).toEqual({ kind: "source", workspaceId: null, editable: false });
    expect(preferredWorkspaceID([gen("released", "g1", 1), gen("orphaned", "g2", 2), gen("active", "g3", 3)])).toBe("g3");
  });

  it("maps tree entries, refresh keys, view keys, byte URLs, and panel/tree ownership", () => {
    expect(workspaceTreeEntries({ view: "source", path: "ui/src", entries: [{ name: "App.tsx", type: "blob", size: 10 }] })).toEqual([
      { name: "App.tsx", path: "ui/src/App.tsx", type: "file", size: 10 },
    ]);

    const ev = (seq: number, type: string) => ({ task_id: "task-1", event_epoch: 1, seq, ts: seq, type, payload: {} });
    const base = workspaceLifecycleRefreshKey([ev(1, "message")], "g1");
    expect(workspaceLifecycleRefreshKey([ev(1, "message")], "g2")).not.toBe(base);
    expect(workspaceLifecycleRefreshKey([ev(1, "message"), ev(2, "workspace_ready")], "g1")).not.toBe(base);
    expect(workspaceLifecycleRefreshKey([ev(1, "message"), ev(2, "tool_result")], "g1")).toBe(base);

    expect(workspaceViewKey(resolveWorkspaceView(null, null))).toBe("source");
    expect(workspaceViewKey(resolveWorkspaceView("g3", null))).toBe("generation:g3");
    expect(workspaceViewKey(resolveWorkspaceView("source", null))).not.toBe("source");

    expect(workspaceViewFileBytesURL(resolveWorkspaceView(null), "task/1", "shot one.png", "preview")).toBe("/api/tasks/task%2F1/source/file?path=shot+one.png&raw=1");
    expect(workspaceViewFileBytesURL(resolveWorkspaceView("generation/1"), "task/1", "shot.png", "preview")).toBe("/api/tasks/task%2F1/workspaces/generation%2F1/file?path=shot.png&raw=1");
    expect(workspaceViewFileBytesURL(resolveWorkspaceView("g1"), "t", "a.pdf", "download")).toBe("/api/tasks/t/workspaces/g1/file?path=a.pdf&download=1");

    expect(fileTreeSource).toContain("listWorkspaceViewTree");
    expect(fileTreeSource).not.toContain("listTaskWorkspace");
    expect(workspacePanelSource).toContain("readWorkspaceViewFile");
    expect(workspacePanelSource).not.toContain("readTaskWorkspaceFile");
    expect(workspacePanelSource).toContain("listTaskWorkspaces");
    expect(workspacePanelSource).toContain("workspaceLifecycleRefreshKey");
    expect(generationPickerSource).not.toContain("listTaskWorkspaces");
  });
});
