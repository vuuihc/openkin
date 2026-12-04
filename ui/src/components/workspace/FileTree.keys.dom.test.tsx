// @vitest-environment jsdom
import { act } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { WorkspaceTreeResponse } from "../../api/client";
import FileTree from "./FileTree";
import type { WorkspaceView } from "./workspaceView";

const { listWorkspaceViewTree } = vi.hoisted(() => ({ listWorkspaceViewTree: vi.fn() }));

vi.mock("./workspaceView", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./workspaceView")>();
  return { ...actual, listWorkspaceViewTree: (...args: unknown[]) => listWorkspaceViewTree(...args) };
});

const VIEW: WorkspaceView = { kind: "source", workspaceId: null, editable: false };
const answer = (path: string, entries: Array<{ name: string; type: "tree" | "blob" }>): Promise<WorkspaceTreeResponse> =>
  Promise.resolve({ view: "source", path, entries, truncated: false });
const rows = () => Array.from(document.querySelectorAll<HTMLButtonElement>("[data-workspace-row]"));
const focusRow = (row: HTMLElement) => act(async () => { row.focus(); });

beforeEach(() => {
  listWorkspaceViewTree.mockReset().mockImplementation((_v: WorkspaceView, _id: string, path?: string) => {
    if (!path) return answer(".", [{ name: "src", type: "tree" }, { name: "README.md", type: "blob" }]);
    if (path === "src") return answer("src", [{ name: "a.ts", type: "blob" }, { name: "z.ts", type: "blob" }]);
    return answer(path, []);
  });
});

describe("FileTree keyboard navigation", () => {
  it("exposes a single tab stop, toggles dirs / selects files with Enter, and navigates visible rows", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<FileTree taskId="task-1" selectedPath={null} onSelect={onSelect} view={VIEW} />);

    const src = await screen.findByTitle("src");
    const readme = await screen.findByTitle("README.md");
    await waitFor(() => expect(rows().map((r) => r.tabIndex)).toEqual([0, -1]));

    await focusRow(src);
    await user.keyboard("{Enter}");
    expect(listWorkspaceViewTree).toHaveBeenCalledWith(VIEW, "task-1", "src");
    const a = await screen.findByTitle("src/a.ts");
    const z = await screen.findByTitle("src/z.ts");
    expect(document.activeElement).toBe(src);

    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(a);
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(z);
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(readme);
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(readme);

    await user.keyboard("{Home}");
    expect(document.activeElement).toBe(src);
    await user.keyboard("{End}");
    expect(document.activeElement).toBe(readme);
    await user.keyboard("{Enter}");
    expect(onSelect).toHaveBeenCalledWith("README.md");

    await focusRow(src);
    await user.keyboard("{Enter}");
    await waitFor(() => expect(screen.queryByTitle("src/a.ts")).toBeNull());
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(readme);
  });
});
