import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  archiveProject,
  getArchivedProjects,
  getPinnedProjects,
  getProjectSortMode,
  setProjectSortMode,
  toggleProjectPinned,
  unarchiveProject,
} from "./projectSidebar";

const store = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
});
beforeEach(() => store.clear());

describe("projectSidebar", () => {
  it("persists sort mode, archives/unarchives projects, and clears pin on archive", () => {
    expect(getProjectSortMode()).toBe("active");
    setProjectSortMode("created");
    expect(getProjectSortMode()).toBe("created");

    expect(toggleProjectPinned("/alpha")).toBe(true);
    archiveProject("/alpha");
    expect(getArchivedProjects()).toEqual(["/alpha"]);
    expect(getPinnedProjects()).toEqual([]);

    unarchiveProject("/alpha");
    expect(getArchivedProjects()).toEqual([]);
  });
});
