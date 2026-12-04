import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { useAnchoredPanel } from "../../hooks/useAnchoredPanel";
import { isImeKeyEvent } from "../../lib/ime";
import { focusableWithin, trapTabFocus } from "../../lib/overlayOwnsKeyboard";

type PopoverLayer = {
  panelRef: RefObject<HTMLDivElement | null>;
  triggerRef: RefObject<HTMLElement | null>;
  /** The layer this one was opened from, when popovers nest. */
  parent: PopoverLayer | null;
};

/** The layers open right now, so one layer can see the others. */
const openLayers = new Set<PopoverLayer>();

const answeredEscapes = new WeakSet<Event>();

/** The popover whose panel is rendering this subtree, if any. */
const PopoverLayerContext = createContext<PopoverLayer | null>(null);

function depthOf(layer: PopoverLayer): number {
  let depth = 0;
  for (let cursor = layer.parent; cursor; cursor = cursor.parent) depth += 1;
  return depth;
}

/** Whether `layer` was opened from inside `ancestor`, at any depth. */
function isWithinLayer(layer: PopoverLayer, ancestor: PopoverLayer): boolean {
  for (let cursor = layer.parent; cursor; cursor = cursor.parent) {
    if (cursor === ancestor) return true;
  }
  return false;
}

function reaches(layer: PopoverLayer, node: Node | null): boolean {
  if (!node) return false;
  if (layer.panelRef.current?.contains(node) || layer.triggerRef.current?.contains(node)) {
    return true;
  }
  for (const other of openLayers) {
    if (other === layer || !isWithinLayer(other, layer)) continue;
    if (other.panelRef.current?.contains(node) || other.triggerRef.current?.contains(node)) {
      return true;
    }
  }
  return false;
}

function sheetKeyboardReaches(layer: PopoverLayer, node: Node | null): boolean {
  if (!node) return false;
  if (!layer.panelRef.current?.hasAttribute("data-sheet-layer")) return false;
  const sheet = layer.triggerRef.current?.closest("[data-kin-sheet]");
  return Boolean(sheet?.contains(node));
}

function chainReaches(layer: PopoverLayer, node: Node | null): boolean {
  for (let cursor: PopoverLayer | null = layer; cursor; cursor = cursor.parent) {
    if (reaches(cursor, node) || sheetKeyboardReaches(cursor, node)) return true;
  }
  return false;
}

function topLayerAt(node: Node | null): PopoverLayer | null {
  let top: PopoverLayer | null = null;
  let topDepth = -1;
  for (const layer of openLayers) {
    if (!chainReaches(layer, node)) continue;
    const depth = depthOf(layer);
    if (depth >= topDepth) {
      top = layer;
      topDepth = depth;
    }
  }
  return top;
}

export type PopoverProps = {
  /** Controlled: the caller owns the trigger's click and its `open` state. */
  open: boolean;
  /** Asked to close by an outside pointer or Escape. Never called on mount. */
  onOpenChange: (open: boolean) => void;
  triggerRef: RefObject<HTMLElement | null>;
  /** Accessible name of the dialog. The caller's visible label, not new text. */
  label: string;
  /** Panel id, so the caller's trigger can point `aria-controls` at it. */
  id?: string;
  children: ReactNode;
  /** Preferred side; the shared hook flips it when that side has no room. */
  placement?: "above" | "below";
  /** Edge of the trigger the panel lines up with. */
  align?: "left" | "right";
  /** Fixed width. Omit to match the trigger's measured width. */
  width?: number;
  maxWidth?: number;
  maxHeight?: number;
  /** Panel classes for the content's own density; shape stays the primitive's. */
  className?: string;
  padded?: boolean;
  sheetLayer?: boolean;
  pointerReach?: string;
};

export default function Popover({
  open,
  onOpenChange,
  triggerRef,
  label,
  id,
  children,
  placement = "below",
  align = "left",
  width,
  maxWidth,
  maxHeight,
  className,
  padded = true,
  sheetLayer = false,
  pointerReach,
}: PopoverProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const parentLayer = useContext(PopoverLayerContext);
  const layerRef = useRef<PopoverLayer | null>(null);
  if (layerRef.current === null) {
    layerRef.current = { panelRef, triggerRef, parent: parentLayer };
  }
  const layer = layerRef.current;
  const generatedId = useId();
  const panelId = id ?? generatedId;
  const anchor = useAnchoredPanel(open, triggerRef, {
    placement,
    align,
    width,
    maxWidth,
    maxHeight,
    panelRef,
  });
  const anchored = Boolean(anchor);

  useEffect(() => {
    if (!open) return;
    layer.triggerRef = triggerRef;
    openLayers.add(layer);

    const onPointerDown = (event: PointerEvent) => {
      if (reaches(layer, event.target as Node)) return;
      if (pointerReach && event.target instanceof Element && event.target.closest(pointerReach)) {
        return;
      }
      onOpenChange(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || isImeKeyEvent(event)) return;
      if (!chainReaches(layer, document.activeElement)) return;
      if (topLayerAt(document.activeElement) !== layer) return;
      if (answeredEscapes.has(event)) return;
      answeredEscapes.add(event);
      event.preventDefault();
      onOpenChange(false);
      triggerRef.current?.focus({ preventScroll: true });
    };

    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      openLayers.delete(layer);
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onOpenChange, triggerRef, layer, pointerReach]);

  useEffect(() => {
    if (!open || !anchored) return;
    const panel = panelRef.current;
    if (!panel) return;
    if (panel.contains(document.activeElement)) return;
    const [first] = focusableWithin(panel, true);
    (first ?? panel).focus({ preventScroll: true });
  }, [open, anchored]);

  const onPanelKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (panelRef.current) {
      trapTabFocus(panelRef.current, event, { checkVisibility: true, preventScroll: true });
    }
  };

  if (!open || !anchor) return null;

  return createPortal(
    <PopoverLayerContext.Provider value={layer}>
      <div
        ref={panelRef}
        id={panelId}
        role="dialog"
        data-sheet-layer={sheetLayer ? "" : undefined}
        aria-label={label}
        tabIndex={-1}
        onKeyDown={onPanelKeyDown}
        style={{
          left: anchor.left,
          width: anchor.width,
          maxHeight: anchor.maxHeight,
          top: anchor.top,
          bottom: anchor.bottom,
        }}
        className={[
          "fixed z-50 overflow-y-auto kin-scroll rounded-2xl kin-glass-float focus:outline-none",
          padded ? "p-1.5" : "",
          className,
        ]
          .filter(Boolean)
          .join(" ")}
      >
        {children}
      </div>
    </PopoverLayerContext.Provider>,
    document.body,
  );
}
