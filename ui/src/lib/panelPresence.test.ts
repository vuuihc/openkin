import { afterEach, describe, expect, it, vi } from "vitest";
import { addPanel, panelColumnCount, panelOpenCount, removePanel, subscribePanels } from "./panelPresence";

afterEach(() => {
  while (panelOpenCount() > 0) removePanel(panelColumnCount() > 0 ? "column" : "overlay");
});

describe("panelPresence", () => {
  it("tracks overlapping overlay/column counts and notifies subscribers", () => {
    const notify = vi.fn();
    const unsubscribe = subscribePanels(notify);
    try {
      expect(panelOpenCount()).toBe(0);
      addPanel("overlay");
      addPanel("column");
      expect([panelOpenCount(), panelColumnCount()]).toEqual([2, 1]);
      expect(notify).toHaveBeenCalledTimes(2);

      removePanel("overlay");
      expect([panelOpenCount(), panelColumnCount()]).toEqual([1, 1]);
      removePanel("column");
      expect([panelOpenCount(), panelColumnCount()]).toEqual([0, 0]);
      expect(notify).toHaveBeenCalledTimes(4);
    } finally {
      unsubscribe();
    }
  });
});
