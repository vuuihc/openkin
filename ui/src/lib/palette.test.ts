import { describe, expect, it } from "vitest";
import { availablePanels, PANEL_IDS, panelById, PANELS, type PanelContext } from "./panels";
import { paletteEntries } from "./palette";
import { PLACE_IDS, placePath, PLACES } from "./places";

const ctx = (over: Partial<PanelContext> = {}): PanelContext => ({
  taskId: "task-1",
  remote: true,
  desktop: true,
  ...over,
});
const idsOf = (entries: ReturnType<typeof paletteEntries>, kind: "place" | "panel") =>
  entries.filter((e) => e.kind === kind).map((e) => e.id);

describe("paletteEntries", () => {
  it("lists places + available panels in table order with shortcuts and valid paths/ids", () => {
    const all = paletteEntries(ctx());
    expect(all.map((e) => `${e.kind}:${e.id}`)).toEqual([
      ...PLACES.map((p) => `place:${p.id}`),
      ...PANELS.map((p) => `panel:${p.id}`),
    ]);
    expect(idsOf(all, "place")).toEqual([...PLACE_IDS]);
    expect(idsOf(all, "panel")).toEqual([...PANEL_IDS]);

    const byKey = new Map(all.map((e) => [`${e.kind}:${e.id}`, e]));
    expect([byKey.get("place:new")?.hint, byKey.get("panel:terminal")?.hint, byKey.get("place:sessions")?.hint]).toEqual([
      "⌘N", "Ctrl+`", undefined,
    ]);
    for (const e of all) {
      if (e.kind === "place") expect(placePath(e.id)).toBe(e.path);
      else expect(panelById(e.id).id).toBe(e.id);
    }

    for (const c of [ctx({ desktop: false }), ctx({ taskId: null }), ctx({ taskId: null, remote: false, desktop: false })]) {
      expect(idsOf(paletteEntries(c), "panel")).toEqual(availablePanels(c).map((p) => p.id));
      expect(idsOf(paletteEntries(c), "place")).toEqual([...PLACE_IDS]);
    }
  });
});
