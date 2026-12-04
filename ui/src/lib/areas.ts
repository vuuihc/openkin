
type AreaRow = {
  readonly id: string;
  /** Locale key for the area's name, shared by every surface that lists it. */
  readonly labelKey: string;
  /** DOM-free icon id; the shell maps it to its own component. */
  readonly icon: string;
  /** The URL a cold start in this area lands on. */
  readonly root: string;
  readonly phoneParent: string | null;
  /** Whether the Mac's persistent area navigation lists this area. */
  readonly macNav: boolean;
};

export const AREAS = [
  {
    id: "conversations",
    labelKey: "nav.sessions",
    icon: "sessions",
    root: "/sessions",
    phoneParent: null,
    macNav: true,
  },
  {
    id: "routines",
    labelKey: "nav.routines",
    icon: "routines",
    root: "/routines",
    phoneParent: null,
    macNav: true,
  },
  {
    id: "settings",
    labelKey: "nav.settings",
    icon: "settings",
    root: "/settings",
    phoneParent: null,
    macNav: true,
  },
] as const satisfies readonly AreaRow[];

export type AreaId = (typeof AREAS)[number]["id"];
export type Area = (typeof AREAS)[number];

/** The ids, in display order, for code that needs to walk the three areas. */
export const AREA_IDS: readonly AreaId[] = AREAS.map((area) => area.id);

export const MAC_NAV_AREA_IDS: readonly AreaId[] = AREAS.filter((area) => area.macNav).map(
  (area) => area.id,
);

/** The row for an id. Returns the table's object, never a copy. */
export function areaById(id: AreaId): Area {
  const found = AREAS.find((area) => area.id === id);
  if (!found) {
    throw new Error(`unknown area: ${id}`);
  }
  return found;
}
