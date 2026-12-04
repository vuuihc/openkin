import { useLayoutEffect, useRef, useState, type RefObject } from "react";

/** Viewport coordinates for a panel that floats above the page. */
export type PanelAnchor = {
  left: number;
  width: number;
  maxHeight: number;
  top?: number;
  bottom?: number;
};

type Options = {
  placement?: "above" | "below";
  /** Which edge of the anchor the panel lines up with. */
  align?: "left" | "right";
  /** Fixed width; defaults to the anchor's own width. */
  width?: number;
  /** Never wider than this, whatever the anchor measures. */
  maxWidth?: number;
  /** Never taller than this, whatever the viewport leaves. */
  maxHeight?: number;
  gap?: number;
  edge?: number;
  panelRef?: RefObject<HTMLElement | null> | null;
};

const FLIP_BELOW = 120;

function opensUp(
  preferAbove: boolean,
  preferredRoom: number,
  otherRoom: number,
  contentHeight: number | null,
): boolean {
  if (contentHeight != null) {
    if (preferredRoom >= contentHeight) return preferAbove;
    if (otherRoom >= contentHeight) return !preferAbove;
    return otherRoom > preferredRoom ? !preferAbove : preferAbove;
  }
  return preferredRoom < FLIP_BELOW && otherRoom > preferredRoom ? !preferAbove : preferAbove;
}

export function useAnchoredPanel(
  open: boolean,
  anchorRef: RefObject<HTMLElement | null> | null,
  {
    placement = "below",
    align = "left",
    width,
    maxWidth,
    maxHeight = 360,
    gap = 6,
    edge = 8,
    panelRef = null,
  }: Options = {},
): PanelAnchor | null {
  const [anchor, setAnchor] = useState<PanelAnchor | null>(null);
  const placeRef = useRef<(() => void) | null>(null);
  const panelObserver = useRef<ResizeObserver | null>(null);
  const observedPanel = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    if (!open) {
      setAnchor(null);
      return;
    }
    const place = () => {
      const element = anchorRef?.current;
      if (!element) return;
      const rect = element.getBoundingClientRect();
      const vw = window.innerWidth;
      const panelWidth = Math.min(
        width ?? rect.width,
        maxWidth ?? Number.POSITIVE_INFINITY,
        Math.max(0, vw - edge * 2),
      );
      const left = Math.min(
        Math.max(edge, align === "right" ? rect.right - panelWidth : rect.left),
        Math.max(edge, vw - panelWidth - edge),
      );
      const above = rect.top - edge - gap;
      const below = window.innerHeight - rect.bottom - edge - gap;
      const preferAbove = placement === "above";
      const preferred = preferAbove ? above : below;
      const other = preferAbove ? below : above;
      const measured = panelRef?.current?.scrollHeight ?? 0;
      const contentHeight = measured > 0 ? Math.min(maxHeight, measured) : null;
      const openUp = opensUp(preferAbove, preferred, other, contentHeight);
      const next: PanelAnchor = {
        left,
        width: panelWidth,
        maxHeight: Math.max(0, Math.min(maxHeight, openUp ? above : below)),
        ...(openUp ? { bottom: window.innerHeight - rect.top + gap } : { top: rect.bottom + gap }),
      };
      setAnchor((prev) =>
        prev &&
        prev.left === next.left &&
        prev.width === next.width &&
        prev.maxHeight === next.maxHeight &&
        prev.top === next.top &&
        prev.bottom === next.bottom
          ? prev
          : next,
      );
    };
    placeRef.current = place;
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    const viewport = typeof window.visualViewport !== "undefined" ? window.visualViewport : null;
    viewport?.addEventListener("resize", place);
    viewport?.addEventListener("scroll", place);
    const observer =
      typeof ResizeObserver !== "undefined" && anchorRef?.current
        ? new ResizeObserver(place)
        : null;
    if (anchorRef?.current) observer?.observe(anchorRef.current);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      viewport?.removeEventListener("resize", place);
      viewport?.removeEventListener("scroll", place);
      observer?.disconnect();
    };
  }, [open, anchorRef, placement, align, width, maxWidth, maxHeight, gap, edge, panelRef]);

  useLayoutEffect(() => {
    if (!open) return;
    const panel = panelRef?.current ?? null;
    if (panel !== observedPanel.current) {
      panelObserver.current?.disconnect();
      panelObserver.current = null;
      observedPanel.current = panel;
      if (panel && typeof ResizeObserver !== "undefined") {
        const observer = new ResizeObserver(() => placeRef.current?.());
        observer.observe(panel);
        panelObserver.current = observer;
      }
    }
    placeRef.current?.();
  });

  useLayoutEffect(
    () => () => {
      panelObserver.current?.disconnect();
      panelObserver.current = null;
    },
    [],
  );

  return anchor;
}
