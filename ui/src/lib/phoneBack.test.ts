// @vitest-environment jsdom
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { goBackToList } from "./phoneBack";

afterEach(() => window.history.replaceState({ idx: 0 }, "", "/"));

describe("goBackToList", () => {
  it("pops when history exists, replaces on cold deep link, and is wired in TaskDetailPage", () => {
    const nav1 = vi.fn();
    window.history.replaceState({ idx: 1, key: "list-then-destination" }, "", "/routines");
    goBackToList(nav1);
    expect(nav1).toHaveBeenCalledWith(-1);

    const nav2 = vi.fn();
    window.history.replaceState({ idx: 0 }, "", "/routines");
    goBackToList(nav2);
    expect(nav2).toHaveBeenCalledWith("/sessions", { replace: true });

    const ui = existsSync(join(process.cwd(), "src/pages")) ? process.cwd() : join(process.cwd(), "ui");
    const source = readFileSync(join(ui, "src/pages/TaskDetailPage.tsx"), "utf8");
    expect(source).toContain("goBackToList(navigate)");
    expect(source).not.toContain("window.history.state?.idx");
    expect(existsSync(join(ui, "src/pages/AgentSessionDetailPage.tsx"))).toBe(false);
  });
});
