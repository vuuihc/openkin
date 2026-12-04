
/** px: below this a pointer is still a tap, not a drag. */
export const SWIPE_TOLERANCE_PX = 8;

/** px/ms: a release this fast commits before the displacement threshold. */
export const SWIPE_FLING_VELOCITY = 0.4;

export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function insideHorizontalScroller(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  let node: Element | null = target;
  while (node && node !== document.body) {
    if (node instanceof HTMLElement) {
      const overflowX = window.getComputedStyle(node).overflowX;
      if (
        (overflowX === "auto" || overflowX === "scroll") &&
        node.scrollWidth > node.clientWidth + 1
      ) {
        return true;
      }
    }
    node = node.parentElement;
  }
  return false;
}

/** Instant velocity of the last move, in px/ms. */
export function moveVelocity(previous: { x: number; t: number }, x: number, t: number): number {
  const dt = t - previous.t;
  return dt >= 4 ? (x - previous.x) / dt : 0;
}
