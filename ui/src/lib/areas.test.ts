import { describe, expect, it } from "vitest";
import { AREA_IDS, areaById, AREAS, MAC_NAV_AREA_IDS } from "./areas";

describe("AREAS", () => {
  it("defines unique areas in display order matching AREA_IDS and MAC_NAV_AREA_IDS", () => {
    expect(AREA_IDS).toEqual(["conversations", "routines", "settings"]);
    expect(AREAS.map((a) => a.id)).toEqual([...AREA_IDS]);
    expect(AREAS.map((a) => a.root)).toEqual(["/sessions", "/routines", "/settings"]);
    expect(AREAS.map((a) => a.icon)).toEqual(["sessions", "routines", "settings"]);
    expect(AREAS.map((a) => a.labelKey)).toEqual(["nav.sessions", "nav.routines", "nav.settings"]);
    expect(MAC_NAV_AREA_IDS).toEqual([...AREA_IDS]);

    for (const area of AREAS) {
      expect(area.root.startsWith("/")).toBe(true);
      expect(area.icon).toMatch(/^[a-z][a-z0-9-]*$/);
      expect(area.labelKey).toMatch(/^nav\.[a-z]+$/);
      expect(typeof area.macNav).toBe("boolean");
      expect(area.phoneParent).toBeNull();
      expect(areaById(area.id)).toBe(area);
    }
    expect(() => areaById("tray" as never)).toThrow(/unknown area/);
  });
});
