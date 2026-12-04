import { describe, expect, it } from "vitest";
import { en, zh } from "../i18n";
import {
  availablePanels,
  closeOpenPanel,
  isPanelAvailable,
  nextOpenPanel,
  PANEL_IDS,
  panelById,
  panelForView,
  PANELS,
  resolvePanel,
  SHELL_VIEW,
  type OpenPanel,
  type PanelContext,
} from "./panels";

const ctx = (over: Partial<PanelContext> = {}): PanelContext => ({
  taskId: "task-1",
  remote: false,
  desktop: true,
  ...over,
});

const hasLocaleKey = (catalog: unknown, path: string): boolean => {
  const value = path.split(".").reduce<unknown>((cur, p) => (cur && typeof cur === "object" ? (cur as Record<string, unknown>)[p] : undefined), catalog);
  return typeof value === "string" && value.trim() !== "";
};

describe("PANELS metadata & availability", () => {
  it("defines unique ids matching PANEL_IDS with valid en/zh labels", () => {
    expect(PANELS.map((p) => p.id)).toEqual([...PANEL_IDS]);
    expect(new Set(PANEL_IDS).size).toBe(PANEL_IDS.length);
    for (const id of PANEL_IDS) {
      const row = panelById(id);
      expect(row.id).toBe(id);
      expect(hasLocaleKey(en, row.titleKey)).toBe(true);
      expect(hasLocaleKey(zh, row.titleKey)).toBe(true);
    }
  });

  it.each([
    [ctx(), ["files", "pr", "terminal"]],
    [ctx({ remote: true }), ["files", "pr", "publish", "terminal"]],
    [ctx({ taskId: null }), ["terminal"]],
    [ctx({ taskId: null, remote: true }), ["publish", "terminal"]],
    [ctx({ remote: true, desktop: false }), ["files", "pr", "publish"]],
  ])("availablePanels(%o) -> %j", (c, want) => {
    expect(availablePanels(c).map((p) => p.id)).toEqual(want);
    for (const id of PANEL_IDS) expect(isPanelAvailable(id, c)).toBe(want.includes(id));
  });
});

describe("open panel state helpers", () => {
  it("toggles, replaces across views, queries by view, closes, and resolves against context", () => {
    let open: OpenPanel = nextOpenPanel(null, "task-1", "publish");
    expect(open).toEqual({ view: "task-1", id: "publish" });
    expect(nextOpenPanel(open, "task-1", "publish")).toBeNull();
    expect(nextOpenPanel(open, "task-1", "files")).toEqual({ view: "task-1", id: "files" });
    expect(nextOpenPanel({ view: SHELL_VIEW, id: "terminal" }, "task-1", "files")).toEqual({ view: "task-1", id: "files" });

    for (const [view, id] of [["task-1", "files"], [SHELL_VIEW, "terminal"], ["task-2", "publish"], ["task-1", "publish"]] as const) {
      open = nextOpenPanel(open, view, id);
      expect(panelForView(open, view)).toBe(id);
    }

    const owned: OpenPanel = { view: "task-1", id: "files" };
    expect(panelForView(owned, "task-2")).toBeNull();
    expect(panelForView(owned, SHELL_VIEW)).toBeNull();
    expect(panelForView(null, "task-1")).toBeNull();
    expect(panelForView(owned, "task-1")).toBe("files");

    expect(closeOpenPanel(owned, "task-1")).toBeNull();
    expect(closeOpenPanel(owned, "task-2")).toEqual(owned);
    expect(closeOpenPanel(null, "task-1")).toBeNull();

    expect(resolvePanel(null, ctx({ remote: true }))).toBeNull();
    expect(resolvePanel("files", ctx())).toBe("files");
    expect(resolvePanel("publish", ctx({ remote: true }))).toBe("publish");
    expect(resolvePanel("terminal", ctx())).toBe("terminal");
    expect(resolvePanel("publish", ctx())).toBeNull();
    expect(resolvePanel("files", ctx({ taskId: null, remote: true }))).toBeNull();
  });
});
