
export const PLACE_IDS = ["new", "sessions", "routines", "agents", "settings"] as const;

export type PlaceId = (typeof PLACE_IDS)[number];

export type PlaceSectionId = "work" | "library" | "operations";

export type Place = {
  id: PlaceId;
  path: string;
  /** Locale key for its name, shared by every surface that lists it. */
  labelKey: string;
  section: PlaceSectionId;
  /** The keyboard shortcut, where one exists, for a palette row's hint column. */
  hint?: string;
};

export const PLACES: Place[] = [
  { id: "new", path: "/new", labelKey: "nav.newChat", section: "work", hint: "⌘N" },
  { id: "sessions", path: "/sessions", labelKey: "nav.sessions", section: "work" },
  { id: "routines", path: "/routines", labelKey: "nav.routines", section: "library" },
  {
    id: "agents",
    path: "/settings?tab=operations",
    labelKey: "nav.agentOperations",
    section: "operations",
  },
  { id: "settings", path: "/settings", labelKey: "nav.settings", section: "operations" },
];

export function placeById(id: PlaceId): Place {
  const found = PLACES.find((p) => p.id === id);
  if (!found) {
    throw new Error(`unknown place: ${id}`);
  }
  return found;
}

/** Where a place goes. The one way to ask, so a path literal lives in the table only. */
export function placePath(id: PlaceId): string {
  return placeById(id).path;
}

/** The sidebar's groups, in the order it renders them. */
const SIDEBAR_SECTIONS: { id: Exclude<PlaceSectionId, "work">; labelKey: string }[] = [
  { id: "library", labelKey: "nav.sectionLibrary" },
  { id: "operations", labelKey: "nav.sectionOperations" },
];

export type SidebarNavSection = {
  id: (typeof SIDEBAR_SECTIONS)[number]["id"];
  labelKey: string;
  items: Place[];
};

export function sidebarNavSections(): SidebarNavSection[] {
  return SIDEBAR_SECTIONS.map((section) => ({
    ...section,
    items: PLACES.filter((p) => p.section === section.id),
  }));
}
