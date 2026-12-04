import { useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import {
  moveVelocity,
  prefersReducedMotion,
  SWIPE_FLING_VELOCITY,
  SWIPE_TOLERANCE_PX,
} from "../lib/swipeGesture";

const EDGE_START_PX = 20;
/** How far right the finger must travel to pop without a fling. */
const EDGE_COMMIT_PX = 64;

function followOffset(dx: number, max: number): number {
  return Math.max(0, Math.min(dx, max));
}

type Gesture = {
  pointerId: number;
  startX: number;
  startY: number;
  lastX: number;
  lastT: number;
  dx: number;
  velocity: number;
  active: boolean;
  /** Sampled once when the finger lands, like the sheet's pull-down. */
  reduced: boolean;
  maxOffset: number;
};

export type EdgeSwipeBackHandlers = {
  onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
  onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
};

export type EdgeSwipeBack = {
  /** Spread onto the edge strip; these are the only DOM handlers. */
  handlers: EdgeSwipeBackHandlers;
  /** px the page should travel right. 0 when idle, cancelled or reduced. */
  offset: number;
  /** True while a drag is active, so the caller can skip the settle transition. */
  dragging: boolean;
};

export function useEdgeSwipeBack(enabled: boolean, onBack: () => void): EdgeSwipeBack {
  const gesture = useRef<Gesture | null>(null);
  const [offset, setOffset] = useState(0);
  const [dragging, setDragging] = useState(false);
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  function begin(event: ReactPointerEvent<HTMLElement>) {
    if (!enabledRef.current || gesture.current) return;
    if (event.pointerType === "mouse" || event.button !== 0) return;
    if (event.clientX > EDGE_START_PX) return;
    const now = event.timeStamp || performance.now();
    gesture.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastT: now,
      dx: 0,
      velocity: 0,
      active: false,
      reduced: prefersReducedMotion(),
      maxOffset: (window.innerWidth || 390) / 3,
    };
  }

  function move(event: ReactPointerEvent<HTMLElement>) {
    const g = gesture.current;
    if (!g || g.pointerId !== event.pointerId) return;
    const dx = event.clientX - g.startX;
    const dy = event.clientY - g.startY;
    const now = event.timeStamp || performance.now();
    g.dx = dx;
    g.velocity = moveVelocity({ x: g.lastX, t: g.lastT }, event.clientX, now);
    g.lastX = event.clientX;
    g.lastT = now;
    if (!g.active) {
      if (Math.abs(dy) > SWIPE_TOLERANCE_PX && Math.abs(dy) > Math.abs(dx)) {
        gesture.current = null;
        return;
      }
      if (dx <= SWIPE_TOLERANCE_PX) {
        if (dx < -SWIPE_TOLERANCE_PX) gesture.current = null;
        return;
      }
      g.active = true;
      setDragging(true);
      try {
        event.currentTarget.setPointerCapture?.(event.pointerId);
      } catch {
      }
    }
    if (!g.reduced) setOffset(followOffset(dx, g.maxOffset));
  }

  function clearGesture() {
    gesture.current = null;
    setDragging(false);
    setOffset(0);
  }

  function end(event: ReactPointerEvent<HTMLElement>) {
    const g = gesture.current;
    if (!g || g.pointerId !== event.pointerId) return;
    clearGesture();
    if (g.active && (g.dx > EDGE_COMMIT_PX || g.velocity > SWIPE_FLING_VELOCITY)) {
      onBackRef.current();
    }
  }

  function cancel(event: ReactPointerEvent<HTMLElement>) {
    const g = gesture.current;
    if (!g || g.pointerId !== event.pointerId) return;
    clearGesture();
  }

  useEffect(() => {
    if (!enabled) clearGesture();
  }, [enabled]);

  useEffect(() => {
    return () => {
      gesture.current = null;
    };
  }, []);

  return {
    handlers: {
      onPointerDown: begin,
      onPointerMove: move,
      onPointerUp: end,
      onPointerCancel: cancel,
    },
    offset,
    dragging,
  };
}
