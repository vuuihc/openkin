
import { availablePanels, type PanelContext, type PanelId } from "./panels";
import { PLACES, type PlaceId } from "./places";

export type PaletteEntry =
  | {
      kind: "place";
      id: PlaceId;
      path: string;
      labelKey: string;
      hint?: string;
    }
  | {
      kind: "panel";
      id: PanelId;
      labelKey: string;
      hint?: string;
    };

export function paletteEntries(ctx: PanelContext): PaletteEntry[] {
  const places: PaletteEntry[] = PLACES.map((p) => ({
    kind: "place",
    id: p.id,
    path: p.path,
    labelKey: p.labelKey,
    hint: p.hint,
  }));
  const panels: PaletteEntry[] = availablePanels(ctx).map((p) => ({
    kind: "panel",
    id: p.id,
    labelKey: p.titleKey,
    hint: p.hint,
  }));
  return [...places, ...panels];
}
