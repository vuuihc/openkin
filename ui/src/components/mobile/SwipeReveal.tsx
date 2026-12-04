import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

export type SwipeReorder = {
  onStart(): void;
  onMove(clientY: number): void;
  onEnd(cancelled: boolean): void;
};

/** px: two 76px action chips, the default reveal. */
const REVEAL_WIDTH = 152;
const LONG_PRESS_MS = 500;
const MOVE_TOLERANCE_PX = 8;
/** ms: the row's own slide back to rest; actions stay mounted until it ends. */
const SETTLE_MS = 180;

export default function SwipeReveal({
  open,
  onOpenChange,
  onLongPress,
  reorder,
  actions,
  /** How far the row slides to uncover its actions, in px. */
  width = REVEAL_WIDTH,
  children,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onLongPress?: () => void;
  reorder?: SwipeReorder;
  /** Rendered behind the row, on the right, revealed by the swipe. */
  actions: ReactNode;
  width?: number;
  children: ReactNode;
}) {
  const startX = useRef<number | null>(null);
  const pressOrigin = useRef<{ x: number; y: number } | null>(null);
  const longPressTimer = useRef<number | null>(null);
  const lastDrag = useRef(0);
  const [drag, setDrag] = useState<number | null>(null);
  const translate = open ? -width : 0;
  const suppressClick = useRef(false);
  const captured = useRef(false);
  const [settling, setSettling] = useState(false);
  const settleTimer = useRef<number | null>(null);
  const previousOpen = useRef(open);
  const actionsLayer = useRef<HTMLDivElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const reordering = useRef(false);
  const [reorderActive, setReorderActive] = useState(false);
  const pointerId = useRef<number | null>(null);
  const actionsInteractive = open && drag === null;

  useEffect(() => {
    const node = rootRef.current;
    if (!node || !reorderActive) return;
    const prevent = (event: TouchEvent) => event.preventDefault();
    node.addEventListener("touchmove", prevent, { passive: false });
    return () => node.removeEventListener("touchmove", prevent);
  }, [reorderActive]);

  const holdActionsWhileSettling = useCallback(() => {
    if (settleTimer.current !== null) window.clearTimeout(settleTimer.current);
    setSettling(true);
    settleTimer.current = window.setTimeout(() => {
      settleTimer.current = null;
      setSettling(false);
    }, SETTLE_MS);
  }, []);

  useEffect(() => {
    const wasOpen = previousOpen.current;
    previousOpen.current = open;
    if (open) {
      if (settleTimer.current !== null) {
        window.clearTimeout(settleTimer.current);
        settleTimer.current = null;
      }
      setSettling(false);
      return;
    }
    if (wasOpen) holdActionsWhileSettling();
  }, [open, holdActionsWhileSettling]);

  useEffect(
    () => () => {
      if (settleTimer.current !== null) window.clearTimeout(settleTimer.current);
    },
    [],
  );

  useEffect(() => {
    const layer = actionsLayer.current;
    if (!layer) return;
    if (actionsInteractive) layer.removeAttribute("inert");
    else layer.setAttribute("inert", "");
  }, [actionsInteractive, open, drag, settling]);

  function finishReorder(cancelled: boolean) {
    if (!reordering.current) return;
    reordering.current = false;
    setReorderActive(false);
    startX.current = null;
    captured.current = false;
    const id = pointerId.current;
    pointerId.current = null;
    if (!cancelled) suppressClick.current = true;
    if (id !== null) {
      try {
        rootRef.current?.releasePointerCapture?.(id);
      } catch {
        // the pointer already ended
      }
    }
    reorder?.onEnd(cancelled);
  }
  const finishReorderRef = useRef(finishReorder);
  finishReorderRef.current = finishReorder;
  const reorderRef = useRef(reorder);
  reorderRef.current = reorder;

  useEffect(() => {
    if (!reorderActive) return;
    const mine = (event: PointerEvent) =>
      pointerId.current === null || event.pointerId === pointerId.current;
    const finish = (event: PointerEvent) => {
      if (mine(event)) finishReorderRef.current(event.type === "pointercancel");
    };
    const move = (event: PointerEvent) => {
      if (mine(event)) reorderRef.current?.onMove(event.clientY);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      finishReorderRef.current(true);
    };
  }, [reorderActive]);

  const cancelLongPress = () => {
    if (longPressTimer.current !== null) {
      window.clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
    pressOrigin.current = null;
  };

  function onPointerDown(event: React.PointerEvent) {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    suppressClick.current = false;
    captured.current = false;
    startX.current = event.clientX;
    pointerId.current = event.pointerId;
    const canHold = reorder ? !open : Boolean(onLongPress);
    if (canHold) {
      pressOrigin.current = { x: event.clientX, y: event.clientY };
      longPressTimer.current = window.setTimeout(() => {
        longPressTimer.current = null;
        pressOrigin.current = null;
        // The tap that ends this press is not a tap on the row.
        suppressClick.current = true;
        if (reorder) {
          reordering.current = true;
          setReorderActive(true);
          const id = pointerId.current;
          if (id !== null) {
            try {
              rootRef.current?.setPointerCapture?.(id);
            } catch {
              // no active pointer — the drag still works within this element
            }
          }
          reorder.onStart();
          return;
        }
        onLongPress?.();
      }, LONG_PRESS_MS);
    }
  }

  function onPointerMove(event: React.PointerEvent) {
    if (reordering.current) {
      if (!reorderActive) reorder?.onMove(event.clientY);
      return;
    }
    const origin = pressOrigin.current;
    if (
      origin &&
      Math.hypot(event.clientX - origin.x, event.clientY - origin.y) > MOVE_TOLERANCE_PX
    ) {
      cancelLongPress();
    }
    if (startX.current === null) return;
    const dx = event.clientX - startX.current;
    if (!captured.current && Math.abs(dx) > MOVE_TOLERANCE_PX) {
      captured.current = true;
      try {
        event.currentTarget.setPointerCapture?.(event.pointerId);
      } catch {
        // no active pointer — the drag still works within this element
      }
    }
    const next = Math.min(0, Math.max(-width * 2, translate + dx));
    if (next !== lastDrag.current) {
      lastDrag.current = next;
      setDrag(next);
    }
  }

  function endDrag(event: React.PointerEvent) {
    cancelLongPress();
    if (reordering.current) {
      finishReorder(event.type === "pointercancel");
      return;
    }
    if (startX.current === null) return;
    const dx = event.clientX - startX.current;
    startX.current = null;
    captured.current = false;
    lastDrag.current = 0;
    setDrag(null);
    if (Math.abs(dx) < MOVE_TOLERANCE_PX) return; // a tap — the row's own handler owns it
    if (event.type === "pointerup") suppressClick.current = true;
    const next = translate + dx < -width / 2;
    if (next !== open) onOpenChange(next);
    if (!next && !open) holdActionsWhileSettling();
  }

  return (
    <div
      ref={rootRef}
      className="relative overflow-hidden"
      data-phone-swipe
      data-reordering={reorderActive ? "" : undefined}
      style={{ touchAction: "pan-y" }}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onClickCapture={(event) => {
        if (!suppressClick.current) return;
        suppressClick.current = false;
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      {/* Mounted from the first pixel of a drag through the end of the slide
          back. Until the parent commits the row open it is inert and takes no
          pointer: a hidden-but-focusable action is worse than none, and a
          second finger must not press a chip the row still covers. */}
      {open || drag !== null || settling ? (
        <div
          ref={actionsLayer}
          className="absolute inset-y-0 right-0 flex items-stretch"
          style={{ width, pointerEvents: actionsInteractive ? undefined : "none" }}
          aria-hidden={actionsInteractive ? undefined : true}
        >
          {actions}
        </div>
      ) : null}
      <div
        className="relative"
        style={{
          background: "var(--kin-page)",
          transform: `translateX(${drag ?? translate}px)`,
          transition: drag === null ? "transform 180ms ease" : "none",
        }}
      >
        {children}
      </div>
    </div>
  );
}
