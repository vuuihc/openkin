export type Rect = { x: number; y: number; width: number; height: number };
export type SavedBounds = {
  x?: number; y?: number; width: number; height: number; maximized?: boolean; fullScreen?: boolean;
};
export type WindowState = "normal" | "maximized" | "fullscreen";
export type RestoredWindow = { rect: Rect; state: WindowState };

export const MIN_WIDTH = 720;
export const MIN_HEIGHT = 480;
const VISIBLE_TITLE_WIDTH = 120;
const TITLE_BAR_HEIGHT = 40;
const VISIBLE_TITLE_HEIGHT = 20;

export function restoreWindowState(saved: SavedBounds): WindowState {
  return saved.fullScreen === true ? "fullscreen" : saved.maximized === true ? "maximized" : "normal";
}

export function restoreWindow(saved: SavedBounds, workAreas: Rect[], primary: Rect): RestoredWindow {
  return { rect: restoreWindowBounds(saved, workAreas, primary), state: restoreWindowState(saved) };
}

export function restoreWindowBounds(saved: SavedBounds, workAreas: Rect[], primary: Rect): Rect {
  const width = Math.max(MIN_WIDTH, rounded(saved.width) ?? 0);
  const height = Math.max(MIN_HEIGHT, rounded(saved.height) ?? 0);
  const x = finite(saved.x);
  const y = finite(saved.y);
  if (
    x !== null && y !== null &&
    workAreas.some(
      (a) => overlap(x, a.x, width, a.width) >= VISIBLE_TITLE_WIDTH && overlap(y, a.y, TITLE_BAR_HEIGHT, a.height) >= VISIBLE_TITLE_HEIGHT,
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
  if (width === null || height === null || width <= 0 || height <= 0) return null;
  return {
    width, height,
    x: finite(raw.x) ?? undefined,
    y: finite(raw.y) ?? undefined,
    maximized: raw.maximized === true,
    fullScreen: raw.fullScreen === true,
  };
}

const finite = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const rounded = (v: number): number | null => (Number.isFinite(v) && v > 0 ? Math.round(v) : null);
const overlap = (start: number, areaStart: number, len: number, areaLen: number): number =>
  Math.max(0, Math.min(start + len, areaStart + areaLen) - Math.max(start, areaStart));
