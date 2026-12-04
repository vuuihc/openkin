
export type Rect = { x: number; y: number; width: number; height: number };
export type SavedBounds = {
  x?: number;
  y?: number;
  width: number;
  height: number;
  maximized?: boolean;
  fullScreen?: boolean;
};

/** How a window should be shown after it is created. */
export type WindowState = "normal" | "maximized" | "fullscreen";

export function restoreWindowState(saved: SavedBounds): WindowState {
  if (saved.fullScreen === true) return "fullscreen";
  if (saved.maximized === true) return "maximized";
  return "normal";
}

/** What a saved file asks for: where to open, and how to show the window. */
export type RestoredWindow = { rect: Rect; state: WindowState };

export function restoreWindow(
  saved: SavedBounds,
  workAreas: Rect[],
  primary: Rect,
): RestoredWindow {
  return {
    rect: restoreWindowBounds(saved, workAreas, primary),
    state: restoreWindowState(saved),
  };
}

/** Below this the console has no room for its two panes. */
export const MIN_WIDTH = 720;
export const MIN_HEIGHT = 480;

const VISIBLE_TITLE_WIDTH = 120;
const TITLE_BAR_HEIGHT = 40;
const VISIBLE_TITLE_HEIGHT = 20;

export function restoreWindowBounds(
  saved: SavedBounds,
  workAreas: Rect[],
  primary: Rect,
): Rect {
  const width = Math.max(MIN_WIDTH, rounded(saved.width) ?? 0);
  const height = Math.max(MIN_HEIGHT, rounded(saved.height) ?? 0);

  const x =
    typeof saved.x === "number" && Number.isFinite(saved.x) ? saved.x : null;
  const y =
    typeof saved.y === "number" && Number.isFinite(saved.y) ? saved.y : null;
  if (
    x !== null &&
    y !== null &&
    workAreas.some(
      (area) =>
        overlap(x, area.x, width, area.width) >= VISIBLE_TITLE_WIDTH &&
        overlap(y, area.y, TITLE_BAR_HEIGHT, area.height) >= VISIBLE_TITLE_HEIGHT,
    )
  ) {
    return { x: Math.round(x), y: Math.round(y), width, height };
  }

  const fitWidth = Math.min(width, primary.width);
  const fitHeight = Math.min(height, primary.height);
  return {
    x: Math.round(primary.x + (primary.width - fitWidth) / 2),
    y: Math.round(primary.y + (primary.height - fitHeight) / 2),
    width: fitWidth,
    height: fitHeight,
  };
}

export function savedBoundsFrom(value: unknown): SavedBounds | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const width = finite(raw.width);
  const height = finite(raw.height);
  if (width === null || height === null || width <= 0 || height <= 0) {
    return null;
  }
  return {
    width,
    height,
    x: finite(raw.x) ?? undefined,
    y: finite(raw.y) ?? undefined,
    maximized: raw.maximized === true,
    fullScreen: raw.fullScreen === true,
  };
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function rounded(value: number): number | null {
  return Number.isFinite(value) && value > 0 ? Math.round(value) : null;
}

function overlap(start: number, areaStart: number, length: number, areaLength: number): number {
  return Math.max(0, Math.min(start + length, areaStart + areaLength) - Math.max(start, areaStart));
}
