import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import {
  dismissTopLayer,
  layerCount,
  pushLayerDismiss,
  subscribeLayers,
} from "../../lib/backStack";
import {
  insideHorizontalScroller,
  moveVelocity,
  prefersReducedMotion,
  SWIPE_TOLERANCE_PX,
} from "../../lib/swipeGesture";
import { registerSheetExit } from "../../lib/sheetExit";
import { focusableWithin, trapTabFocus } from "../../lib/overlayOwnsKeyboard";
import Button from "../ui/Button";

export type SheetProps = {
  open: boolean;
  onClose: () => void;
  /** Accessible name and the visible heading. Omit for a body-only sheet. */
  title?: string;
  subtitle?: ReactNode;
  header?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  /** Extra classes on the panel (a wider max-height, a test hook). */
  className?: string;
  bodyClassName?: string;
  anyWidth?: boolean;
  grip?: boolean;
  dialog?: boolean;
  onCloseComplete?: () => void;
};

let sheetStack: symbol[] = [];
const sheetSubscribers = new Set<() => void>();

function publishSheets(): void {
  for (const notify of sheetSubscribers) notify();
}

function subscribeSheets(notify: () => void): () => void {
  sheetSubscribers.add(notify);
  return () => {
    sheetSubscribers.delete(notify);
  };
}

function topSheetId(): symbol | null {
  return sheetStack[sheetStack.length - 1] ?? null;
}

function sheetHistoryBase(): Record<string, unknown> {
  const base = { ...((window.history.state ?? {}) as Record<string, unknown>) };
  delete base.kinLeaveGuard;
  return base;
}

export function useSheetLayer(open: boolean, dismiss: () => void): void {
  const dismissRef = useRef(dismiss);
  useEffect(() => {
    dismissRef.current = dismiss;
  }, [dismiss]);
  useEffect(() => {
    if (!open) return;
    return pushLayerDismiss(() => dismissRef.current());
  }, [open]);
}

export default function Sheet({
  open,
  onClose,
  title,
  subtitle,
  header,
  children,
  footer,
  className = "",
  bodyClassName = "",
  anyWidth = false,
  grip = true,
  dialog = false,
  onCloseComplete,
}: SheetProps) {
  const id = useRef(Symbol("sheet"));
  const panelRef = useRef<HTMLDivElement>(null);
  const restoreRef = useRef<HTMLElement | null>(null);
  const layers = useSyncExternalStore(subscribeLayers, layerCount, () => 0);
  const sheetOnTop = useSyncExternalStore(
    subscribeSheets,
    () => topSheetId() === id.current,
    () => false,
  );
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);
  const onCloseCompleteRef = useRef(onCloseComplete);
  useEffect(() => {
    onCloseCompleteRef.current = onCloseComplete;
  }, [onCloseComplete]);

  const gripRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef(0);
  const gesture = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    lastX: number;
    lastT: number;
    lastY: number;
    velocity: number;
    dragging: boolean;
    reduced: boolean;
  } | null>(null);
  const closeTimer = useRef<number | null>(null);
  const [dragY, setDragY] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [gestureDriven, setGestureDriven] = useState(false);
  const applyDragY = (next: number) => {
    dragRef.current = next;
    setDragY(next);
  };

  useEffect(() => {
    if (open) return;
    gesture.current = null;
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
    applyDragY(0);
    setDragging(false);
    setGestureDriven(false);
  }, [open]);

  useEffect(() => {
    return () => {
      if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    const body = bodyRef.current;
    if (!body) return;
    let active = false;
    let startX = 0;
    let startY = 0;
    const onTouchStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) {
        active = false;
        return;
      }
      const touch = event.touches[0]!;
      startX = touch.clientX;
      startY = touch.clientY;
      active = body.scrollTop <= 0;
    };
    const onTouchMove = (event: TouchEvent) => {
      if (!active || event.touches.length !== 1) return;
      const touch = event.touches[0]!;
      const dx = touch.clientX - startX;
      const dy = touch.clientY - startY;
      if (dy > SWIPE_TOLERANCE_PX && Math.abs(dy) > Math.abs(dx)) event.preventDefault();
    };
    body.addEventListener("touchstart", onTouchStart, { passive: true });
    body.addEventListener("touchmove", onTouchMove, { passive: false });
    return () => {
      body.removeEventListener("touchstart", onTouchStart);
      body.removeEventListener("touchmove", onTouchMove);
    };
  }, [open]);

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (gesture.current) return;
    if (event.pointerType === "mouse") return;
    if (event.button !== 0) return;
    const target = event.target as Node;
    const fromGrip = gripRef.current?.contains(target) ?? false;
    const body = bodyRef.current;
    if (!fromGrip) {
      if (!body || !body.contains(target)) return;
      if (body.scrollTop > 0) return;
    }
    if (insideHorizontalScroller(event.target)) return;
    gesture.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastT: event.timeStamp || performance.now(),
      lastY: event.clientY,
      velocity: 0,
      dragging: false,
      reduced: prefersReducedMotion(),
    };
  }

  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const g = gesture.current;
    if (!g || g.pointerId !== event.pointerId) return;
    const dx = event.clientX - g.startX;
    const dy = event.clientY - g.startY;
    const now = event.timeStamp || performance.now();
    g.velocity = moveVelocity({ x: g.lastX, t: g.lastT }, event.clientY, now);
    g.lastX = event.clientX;
    g.lastY = event.clientY;
    g.lastT = now;
    if (!g.dragging) {
      if (Math.abs(dx) > SWIPE_TOLERANCE_PX && Math.abs(dx) > Math.abs(dy)) {
        gesture.current = null;
        return;
      }
      if (dy <= SWIPE_TOLERANCE_PX) return;
      g.dragging = true;
      setDragging(true);
      setGestureDriven(true);
      try {
        event.currentTarget.setPointerCapture?.(event.pointerId);
      } catch {
        // Synthetic pointer: the drag still works over this element.
      }
    }
    if (!g.reduced) applyDragY(Math.max(0, dy));
  }

  function onPointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    const g = gesture.current;
    if (!g || g.pointerId !== event.pointerId) return;
    gesture.current = null;
    if (!g.dragging) {
      setDragging(false);
      return;
    }
    setDragging(false);
    const travelled = Math.max(0, g.reduced ? g.lastY - g.startY : dragRef.current);
    const panelHeight = panelRef.current?.offsetHeight ?? window.innerHeight;
    const threshold = Math.max(96, panelHeight * 0.25);
    if (travelled <= threshold && g.velocity <= 0.5) {
      applyDragY(0);
      return;
    }
    if (prefersReducedMotion()) {
      onCloseRef.current();
      return;
    }
    applyDragY(panelHeight);
    closeTimer.current = window.setTimeout(() => {
      closeTimer.current = null;
      onCloseRef.current();
    }, 180);
  }

  useEffect(() => {
    if (!open) return;
    sheetStack = [...sheetStack, id.current];
    publishSheets();
    const exit = registerSheetExit(() => onCloseRef.current());
    restoreRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusTimer = window.setTimeout(() => panelRef.current?.focus(), 0);
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (topSheetId() !== id.current) return;
        const target = event.target as Element | null;
        const origin = target?.closest?.('[role="dialog"], [role="listbox"]');
        const openInside =
          panelRef.current?.querySelector('[role="dialog"], [role="listbox"]') ||
          document.querySelector("[data-sheet-layer]");
        if ((origin && origin !== panelRef.current) || openInside) return;
        event.stopPropagation();
        onCloseRef.current();
        return;
      }
      if (!panelRef.current) return;
      trapTabFocus(panelRef.current, event, {
        extraItems: Array.from(
          document.querySelectorAll<HTMLElement>("[data-sheet-layer]"),
        ).flatMap((layer) => focusableWithin(layer)),
      });
    };
    window.addEventListener("keydown", onKeyDown, true);
    const marker = `kin-sheet-${Date.now()}-${Math.random()}`;
    const base = sheetHistoryBase();
    window.history.pushState({ ...base, kinSheet: marker }, "");
    let closedByBack = false;
    const onPopState = () => {
      const current = window.history.state as { kinSheet?: string } | null;
      if (current?.kinSheet === marker) return;
      if (topSheetId() !== id.current) return;
      if (dismissTopLayer()) {
        window.history.pushState({ ...base, kinSheet: marker }, "");
        return;
      }
      closedByBack = true;
      onCloseRef.current();
    };
    window.addEventListener("popstate", onPopState);
    return () => {
      sheetStack = sheetStack.filter((entry) => entry !== id.current);
      publishSheets();
      window.clearTimeout(focusTimer);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("popstate", onPopState);
      const current = window.history.state as { kinSheet?: string } | null;
      if (!closedByBack && current?.kinSheet === marker) {
        window.addEventListener(
          "popstate",
          () => {
            onCloseCompleteRef.current?.();
            exit.finish();
          },
          { once: true },
        );
        window.history.back();
      } else {
        onCloseCompleteRef.current?.();
        exit.finish();
      }
      restoreRef.current?.focus?.({ preventScroll: true });
    };
  }, [open]);

  useEffect(() => {
    if (!open || anyWidth || dialog || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(min-width: 768px)");
    const onMediaChange = () => {
      if (media.matches) onCloseRef.current();
    };
    media.addEventListener?.("change", onMediaChange);
    onMediaChange();
    return () => media.removeEventListener?.("change", onMediaChange);
  }, [open, anyWidth, dialog]);

  if (!open) return null;

  const panelHeight = panelRef.current?.offsetHeight || window.innerHeight || 1;
  const scrimOpacity = dragY > 0 ? Math.max(0, 1 - dragY / panelHeight) : undefined;

  return createPortal(
    <div
      data-kin-sheet
      className={[
        "fixed inset-0 z-50 flex flex-col justify-end",
        dialog ? "md:items-center md:justify-center" : "",
        anyWidth || dialog ? "" : "md:hidden",
      ].join(" ")}
    >
      <button
        type="button"
        tabIndex={-1}
        aria-hidden="true"
        onClick={() => onCloseRef.current()}
        className="kin-scrim-enter kin-scrim absolute inset-0 bg-black/50"
        style={{
          opacity: scrimOpacity,
          transition: dragging ? "none" : "opacity 180ms ease-out",
        }}
      />
      <div
        ref={panelRef}
        // eslint-disable-next-line kin/no-raw-overlay-role -- the phone sheet is itself the overlay primitive below `md`
        role="dialog"
        aria-modal={layers > 0 || !sheetOnTop ? undefined : true}
        aria-label={title}
        tabIndex={-1}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        className={[
          "kin-sheet-surface relative z-10 flex max-h-[85dvh] flex-col rounded-t-2xl border-b-0 md:border-b outline-none",
          gestureDriven ? "" : "kin-sheet-enter",
          "pb-[max(1rem,env(safe-area-inset-bottom))]",
          dialog
            ? "md:mx-auto md:my-0 md:w-[min(34rem,calc(100vw-2rem))] md:self-center md:rounded-2xl"
            : anyWidth
              ? "md:mx-auto md:mb-6 md:w-[min(28rem,calc(100vw-2rem))] md:self-center md:rounded-2xl"
              : "",
          className,
        ].join(" ")}
        style={{
          transform: dragY > 0 ? `translateY(${dragY}px)` : undefined,
          transition: dragging ? "none" : "transform 180ms cubic-bezier(0.2, 0, 0, 1)",
        }}
      >
        <div ref={gripRef} className="flex-none" style={{ touchAction: "none" }}>
          {grip ? (
            <div data-sheet-grip="" className="flex h-6 items-center justify-center">
              <div
                aria-hidden="true"
                className="h-[5px] w-9 rounded-full bg-[var(--kin-hairline-strong)]"
              />
            </div>
          ) : null}
          {title ? (
            <div className="flex-none px-4 pb-2 pt-1 text-center">
              <h2 className="truncate text-subtitle font-semibold">{title}</h2>
              {subtitle ? (
                <p className="mt-0.5 truncate text-caption text-kin-muted">{subtitle}</p>
              ) : null}
            </div>
          ) : null}
        </div>
        {header ? (
          <div data-sheet-header="" className="flex-none px-4 pb-2">
            {header}
          </div>
        ) : null}
        <div
          ref={bodyRef}
          data-sheet-body=""
          className={["min-h-0 flex-1 overflow-y-auto kin-scroll px-4 pb-1", bodyClassName].join(
            " ",
          )}
        >
          {children}
        </div>
        {footer ? <div className="flex-none px-4 pt-3">{footer}</div> : null}
      </div>
    </div>,
    document.body,
  );
}

/** The one primary action a sheet is allowed. 48px, full width, brand fill. */
export function SheetPrimaryButton({
  children,
  onClick,
  disabled,
}: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="flex min-h-12 w-full items-center justify-center rounded-xl bg-kin-blue px-4 text-subtitle font-semibold text-kin-on-brand transition-[filter] hover:brightness-110 disabled:opacity-50"
    >
      {children}
    </button>
  );
}

/** A quiet action under the primary one — "Cancel", "Reset". */
export function SheetSecondaryButton({
  children,
  onClick,
}: {
  children: ReactNode;
  onClick: () => void;
}) {
  return (
    <Button
      variant="secondary"
      onClick={onClick}
      className="w-full min-h-11 sm:min-h-11 font-medium"
    >
      {children}
    </Button>
  );
}
