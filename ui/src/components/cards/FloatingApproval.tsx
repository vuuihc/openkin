import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Approval } from "../../api/client";
import { useT } from "../../i18n/react";
import { usePanelColumnOpen, usePanelOpen } from "../../lib/panelPresence";
import ErrorBoundary from "../ErrorBoundary";
import Button from "../ui/Button";
import ApprovalCard from "./ApprovalCard";

type Decision = "approved" | "denied";

/** The part of a `DOMRect` the overlap test needs. */
type Rect = Pick<DOMRect, "top" | "right" | "bottom" | "left" | "width" | "height">;

export function rectsOverlap(a: Rect, b: Rect): boolean {
  if (a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) return false;
  return a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
}

/** How far a gesture may travel and still be the tap that opened the strip. */
const PAN_SLOP_PX = 8;

/** A line of text, the unit a `DOM_DELTA_LINE` wheel event counts in. */
const WHEEL_LINE_PX = 16;

function isScrollableContainer(node: HTMLElement): boolean {
  if (node.scrollHeight <= node.clientHeight) return false;
  if (node === document.scrollingElement) return true;
  const overflowY = window.getComputedStyle(node).overflowY;
  return overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay";
}

function scrollableUnder(x: number, y: number, ignore: Element | null): HTMLElement | null {
  if (typeof document.elementsFromPoint !== "function") return null;
  for (const node of document.elementsFromPoint(x, y)) {
    if (node instanceof HTMLElement && !ignore?.contains(node) && isScrollableContainer(node)) {
      return node;
    }
  }
  const root = document.scrollingElement;
  return root instanceof HTMLElement && root.scrollHeight > root.clientHeight ? root : null;
}

function scrollableParent(node: HTMLElement): HTMLElement | null {
  for (let parent = node.parentElement; parent; parent = parent.parentElement) {
    if (isScrollableContainer(parent)) return parent;
  }
  return null;
}

function scrollByChain(start: HTMLElement, deltaY: number): boolean {
  let moved = false;
  let remaining = deltaY;
  let node: HTMLElement | null = start;
  while (node && remaining !== 0) {
    const before = node.scrollTop;
    const max = Math.max(0, node.scrollHeight - node.clientHeight);
    const next = Math.min(Math.max(0, before + remaining), max);
    if (next !== before) {
      node.scrollTop = next;
      moved = true;
    }
    remaining -= node.scrollTop - before;
    node = scrollableParent(node);
  }
  return moved;
}

/** A wheel delta in pixels: browsers report lines and pages as well. */
function wheelPixels(event: WheelEvent, scroller: HTMLElement | null): number {
  if (event.deltaMode === 1) return event.deltaY * WHEEL_LINE_PX;
  if (event.deltaMode === 2)
    return event.deltaY * (scroller?.clientHeight || window.innerHeight || 1);
  return event.deltaY;
}

type Props = {
  /** Waiting approvals, in the order the shared resource publishes them. */
  approvals: Approval[];
  /** What the task behind an approval is called, for saying who is blocked. */
  titleFor: (taskId: string) => string;
  busy: Record<string, Decision | undefined>;
  onDecide: (id: string, decision: Decision) => void;
  onOpenTask: (taskId: string) => void;
  raised: boolean;
  /** The route, so a measurement taken on one screen is redone on the next. */
  screenKey: string;
  expectsBottomChrome: boolean;
  onOpenPath?: (path: string) => void;
};

const EVIDENCE_SELECTOR =
  "[data-kin-evidence], [data-kin-hit-row], [data-kin-reading], [data-session-row]";

function hasSize(rect: DOMRect | undefined): rect is DOMRect {
  return Boolean(rect && (rect.width !== 0 || rect.height !== 0));
}

function ApprovalStatus(props: React.HTMLAttributes<HTMLDivElement>) {
  return <div {...props} role="status" aria-live="polite" />;
}

export default function FloatingApproval({
  approvals,
  titleFor,
  busy,
  onDecide,
  onOpenTask,
  raised,
  screenKey,
  expectsBottomChrome,
  onOpenPath,
}: Props) {
  const tr = useT();
  const panelOpen = usePanelOpen();
  const panelColumn = usePanelColumnOpen();
  const surfaceRef = useRef<HTMLDivElement>(null);
  const keepFocus = useRef<Decision | null>(null);
  const pan = useRef<{
    pointerId: number;
    x: number;
    y: number;
    lastY: number;
    scroller: HTMLElement | null;
    mode: "pending" | "scroll" | "none";
  } | null>(null);
  const dragClick = useRef(false);
  const dragClickTimer = useRef(0);
  const [bottom, setBottom] = useState<number | null>(null);
  const [covered, setCovered] = useState(false);
  const [hidden, setHidden] = useState(false);
  const expandedBox = useRef<{
    id: string;
    height: number;
    rightGap: number;
    width: number;
  } | null>(null);
  const stripBox = useRef<{
    id: string;
    height: number;
    rightGap: number;
    width: number;
    bottomGap: number;
    bottomFromViewport: number;
  } | null>(null);

  const current = approvals.reduce<Approval | null>(
    (oldest, approval) => (!oldest || approval.created_at < oldest.created_at ? approval : oldest),
    null,
  );
  const currentId = current?.id ?? "";
  const hasAny = current !== null;

  const measureOverlap = useCallback(() => {
    if (!currentId || panelOpen) return;
    const viewportWidth = window.innerWidth;
    const projectBox = (
      cached: { height: number; rightGap: number; width: number },
      bottomEdge: number,
    ): Rect => {
      const width = viewportWidth >= 768 ? cached.width : Math.max(0, viewportWidth - 24);
      const right = viewportWidth - cached.rightGap;
      return {
        top: bottomEdge - cached.height,
        bottom: bottomEdge,
        left: right - width,
        right,
        width,
        height: cached.height,
      };
    };
    const cacheBox = (rect: DOMRect) => ({
      id: currentId,
      height: rect.height,
      rightGap: Math.max(0, viewportWidth - rect.right),
      width: rect.width,
    });
    const measureSurfaceRect = () => {
      const rect = surfaceRef.current?.getBoundingClientRect();
      return hasSize(rect) ? rect : null;
    };

    const cached = expandedBox.current;
    let box: Rect | null = null;
    const card = surfaceRef.current?.querySelector<HTMLElement>("[data-kin-approval-card]");
    const liveRect = (card || raised) ? measureSurfaceRect() : null;
    if (liveRect) {
      box = liveRect;
      expandedBox.current = cacheBox(liveRect);
    } else if (raised && stripBox.current?.id === currentId) {
      box = projectBox(stripBox.current, window.innerHeight - stripBox.current.bottomFromViewport);
    } else if (cached?.id === currentId) {
      const bottomOffset = bottom ?? (viewportWidth >= 768 ? 24 : raised ? 148 : 88);
      box = projectBox(cached, window.innerHeight - bottomOffset);
    }
    if (!box) return;

    const covers = (rect: Rect, selector: string): boolean => {
      for (const el of document.querySelectorAll<HTMLElement>(selector)) {
        const other = el.getBoundingClientRect();
        if (hasSize(other) && rectsOverlap(rect, other)) return true;
      }
      return false;
    };

    const hit = covers(box, "[data-kin-hit-row]") || covers(box, "[data-kin-reading]");
    if (hit !== covered) setCovered(hit);

    const strip = surfaceRef.current?.querySelector<HTMLElement>("[role='status']") ?? null;
    let stripRect: Rect | null = null;
    const liveStrip = strip?.getBoundingClientRect();
    if (hasSize(liveStrip)) {
      stripRect = liveStrip;
      stripBox.current = {
        ...cacheBox(liveStrip),
        bottomGap: box.bottom - liveStrip.bottom,
        bottomFromViewport: window.innerHeight - liveStrip.bottom,
      };
    } else if (stripBox.current?.id === currentId) {
      stripRect = projectBox(stripBox.current, box.bottom - stripBox.current.bottomGap);
    }
    const stripHit =
      stripRect !== null &&
      covers(
        stripRect,
        raised
          ? "[data-kin-reading], [data-session-row], [data-kin-hit-row]"
          : "[data-kin-reading]",
      );
    if (stripHit !== hidden) setHidden(stripHit);
  }, [currentId, raised, panelOpen, bottom, covered, hidden]);

  useLayoutEffect(() => {
    expandedBox.current = null;
    stripBox.current = null;
    setCovered(false);
    setHidden(false);
  }, [currentId]);

  useLayoutEffect(() => {
    measureOverlap();
  }, [measureOverlap, screenKey]);

  useEffect(() => {
    if (!hasAny) return;
    let timer = 0;
    const schedule = () => {
      if (timer) return;
      timer = window.setTimeout(() => {
        timer = 0;
        measureOverlap();
      }, 0);
    };
    const touchesEvidence = (record: MutationRecord): boolean => {
      const target = record.target;
      if (target instanceof Element && target.closest("[data-kin-evidence]")) return true;
      for (const node of [...record.addedNodes, ...record.removedNodes]) {
        if (!(node instanceof Element)) continue;
        if (node.matches(EVIDENCE_SELECTOR) || node.querySelector(EVIDENCE_SELECTOR)) {
          return true;
        }
      }
      return false;
    };
    const mutations =
      typeof MutationObserver === "undefined"
        ? null
        : new MutationObserver((records) => {
            if (records.some(touchesEvidence)) schedule();
          });

    document.addEventListener("scroll", schedule, true);
    window.addEventListener("resize", schedule);
    mutations?.observe(document.body, { childList: true, subtree: true });

    return () => {
      document.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
      mutations?.disconnect();
      if (timer) window.clearTimeout(timer);
    };
  }, [hasAny, measureOverlap]);

  useEffect(() => {
    const decision = keepFocus.current;
    if (!decision) return;
    keepFocus.current = null;
    const next = surfaceRef.current?.querySelector<HTMLElement>(
      // eslint-disable-next-line kin/no-legacy-class -- a DOM selector for the button already on the card, not a class assignment
      decision === "approved" ? ".kin-btn-approve" : ".kin-btn-deny",
    );
    (next ?? surfaceRef.current?.querySelector<HTMLElement>("button"))?.focus({
      preventScroll: true,
    });
  }, [currentId]);

  const busyForCurrent = current ? (busy[current.id] ?? null) : null;
  useEffect(() => {
    if (keepFocus.current && !busyForCurrent) keepFocus.current = null;
  }, [busyForCurrent, currentId]);

  useLayoutEffect(() => {
    const coversScreen = () => panelOpen && !(panelColumn && window.innerWidth >= 1024);
    if (!hasAny || (!expectsBottomChrome && !coversScreen())) {
      setBottom(null);
      return;
    }
    let chrome: HTMLElement | null = null;
    let resizeObserver: ResizeObserver | null = null;
    let mutations: MutationObserver | null = null;

    const docked = (): HTMLElement | null => {
      let highest: HTMLElement | null = null;
      let top = Infinity;
      for (const region of document.querySelectorAll<HTMLElement>(
        "[role='complementary'] section[aria-label]",
      )) {
        const rect = region.getBoundingClientRect();
        if (!hasSize(rect)) continue;
        if (rect.top < top) {
          top = rect.top;
          highest = region;
        }
      }
      return highest;
    };

    const findBand = (): HTMLElement | null =>
      coversScreen() ? docked() : document.querySelector<HTMLElement>("[data-kin-bottom-chrome]");

    const measure = () => {
      if (!chrome) return;
      const rect = chrome.getBoundingClientRect();
      if (!hasSize(rect)) {
        setBottom(null);
        return;
      }
      // Above the band, with the same 8px breath the footer gets.
      setBottom(Math.max(0, Math.round(window.innerHeight - rect.top + 8)));
    };

    const attach = () => {
      const found = findBand();
      if (!found) {
        resizeObserver?.disconnect();
        resizeObserver = null;
        chrome = null;
        return false;
      }
      if (found !== chrome) {
        resizeObserver?.disconnect();
        chrome = found;
        resizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
        resizeObserver?.observe(found);
      }
      measure();
      return true;
    };

    const rescan = () => {
      if (!attach()) setBottom(null);
    };

    document.addEventListener("focusin", rescan);
    document.addEventListener("focusout", rescan);
    window.addEventListener("resize", rescan);

    if (!attach()) {
      setBottom(null);
      if (!coversScreen()) {
        mutations = new MutationObserver(() => {
          if (!attach()) return;
          mutations?.disconnect();
          mutations = null;
        });
        mutations.observe(document.body, { childList: true, subtree: true });
      }
    }

    return () => {
      document.removeEventListener("focusin", rescan);
      document.removeEventListener("focusout", rescan);
      window.removeEventListener("resize", rescan);
      mutations?.disconnect();
      resizeObserver?.disconnect();
    };
  }, [screenKey, expectsBottomChrome, hasAny, panelOpen, panelColumn]);

  useLayoutEffect(() => {
    const root = document.documentElement;
    const clear = () => {
      root.style.removeProperty("--approval-strip-height");
      root.style.removeProperty("--approval-strip-bottom");
    };
    if (!currentId || (hidden && !panelOpen)) {
      clear();
      return;
    }
    let observer: ResizeObserver | null = null;
    const publish = () => {
      const strip = surfaceRef.current?.querySelector<HTMLElement>("[role='status']");
      const rect = strip?.getBoundingClientRect();
      if (!hasSize(rect)) {
        clear();
        return;
      }
      root.style.setProperty("--approval-strip-height", `${Math.round(rect.height)}px`);
      root.style.setProperty(
        "--approval-strip-bottom",
        `${Math.max(0, Math.round(window.innerHeight - rect.bottom))}px`,
      );
    };
    publish();
    const strip = surfaceRef.current?.querySelector<HTMLElement>("[role='status']");
    if (strip && typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(publish);
      observer.observe(strip);
    }
    return () => {
      observer?.disconnect();
      clear();
    };
  }, [currentId, hidden, panelOpen, bottom, covered, raised, screenKey]);

  useEffect(() => {
    const pill = surfaceRef.current?.querySelector<HTMLElement>("[role='status']");
    if (!pill) return;
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.deltaY === 0) return;
      const scroller = scrollableUnder(event.clientX, event.clientY, surfaceRef.current);
      if (!scroller) return;
      if (scrollByChain(scroller, wheelPixels(event, scroller))) event.preventDefault();
    };
    pill.addEventListener("wheel", onWheel, { passive: false });
    return () => pill.removeEventListener("wheel", onWheel);
  }, [currentId, hidden, panelOpen]);

  const onStripPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse") return;
    window.clearTimeout(dragClickTimer.current);
    dragClick.current = false;
    pan.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      lastY: event.clientY,
      scroller: scrollableUnder(event.clientX, event.clientY, surfaceRef.current),
      mode: "pending",
    };
  };

  const onStripPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const state = pan.current;
    if (!state || event.pointerId !== state.pointerId || state.mode === "none") return;
    const dx = event.clientX - state.x;
    const dy = event.clientY - state.y;
    if (state.mode === "pending") {
      // Below the slop the gesture is still the tap that opens the task.
      if (Math.abs(dx) < PAN_SLOP_PX && Math.abs(dy) < PAN_SLOP_PX) return;
      if (Math.abs(dx) >= Math.abs(dy) || state.scroller === null) {
        state.mode = "none";
        return;
      }
      state.mode = "scroll";
      try {
        event.currentTarget.setPointerCapture?.(event.pointerId);
      } catch {
        // No active pointer (a synthetic event): moves still arrive here.
      }
    }
    const scroller = state.scroller;
    if (!scroller) return;
    const step = state.lastY - event.clientY;
    state.lastY = event.clientY;
    if (step !== 0) scrollByChain(scroller, step);
    dragClick.current = true;
  };

  const onStripPointerEnd = (event: React.PointerEvent<HTMLDivElement>) => {
    const state = pan.current;
    if (!state || state.pointerId !== event.pointerId) return;
    pan.current = null;
    if (!dragClick.current) return;
    dragClickTimer.current = window.setTimeout(() => {
      dragClick.current = false;
    }, 500);
  };

  const onStripClickCapture = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!dragClick.current) return;
    dragClick.current = false;
    // The click the browser derives from a drag is not a tap on the task.
    event.preventDefault();
    event.stopPropagation();
  };

  if (!current) return null;

  const waiting = approvals.length - 1;
  const stripOnly = raised || panelOpen || covered;
  const title = titleFor(current.task_id) || current.task_title;
  const titleText = title || tr("approval.floatingFallback");

  const decide = (decision: Decision) => {
    keepFocus.current = surfaceRef.current?.contains(document.activeElement) ? decision : null;
    onDecide(current.id, decision);
  };

  const stripLabel = [
    tr("approval.floatingLabel"),
    titleText,
    waiting > 0 ? tr("approval.moreWaiting", { n: waiting }) : null,
  ]
    .filter(Boolean)
    .join(" · ");

  if (hidden && !panelOpen) {
    return <ApprovalStatus className="sr-only">{stripLabel}</ApprovalStatus>;
  }

  const waitingPill =
    waiting > 0 && (
      <span
        aria-hidden={!stripOnly || undefined}
        title={stripOnly ? undefined : tr("approval.moreWaiting", { n: waiting })}
        className="shrink-0 rounded-full bg-kin-orange/15 px-1.5 py-0.5 text-caption font-semibold text-kin-orange-ink"
      >
        +{waiting}
      </span>
    );

  return (
    <aside
      ref={surfaceRef}
      aria-label={tr("approval.floatingLabel")}
      style={bottom === null ? undefined : { bottom }}
      className={[
        "pointer-events-none fixed inset-x-3 z-40 flex flex-col gap-1.5",
        "md:inset-x-auto md:right-6 md:w-[24rem]",
        panelColumn && "lg:right-[calc(380px+1.5rem)]",
        bottom === null &&
          (raised
            ? "bottom-[calc(9.25rem+env(safe-area-inset-bottom))]"
            : "bottom-[calc(5.5rem+env(safe-area-inset-bottom))]"),
        "md:bottom-6",
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {/* A live region: an approval arriving while the reader is on another
          screen is the whole point of this surface, and a silent arrival
          means the agent stays stopped until someone happens to look. Opaque
          like the card under it: this pill floats over the list too, and the
          glass surface let the row text read through it. */}
      <ApprovalStatus
        data-phone-swipe="true"
        onPointerDown={onStripPointerDown}
        onPointerMove={onStripPointerMove}
        onPointerUp={onStripPointerEnd}
        onPointerCancel={onStripPointerEnd}
        onClickCapture={onStripClickCapture}
        style={{ touchAction: "pan-x" }}
        className="bg-kin-panel pointer-events-auto flex items-center gap-2 self-start rounded-full py-1 pl-3 pr-2 shadow-e2"
      >
        {stripOnly ? (
          <Button
            variant="quiet"
            onClick={() => onOpenTask(current.task_id)}
            aria-label={stripLabel}
            title={tr("approval.openTask")}
            className="min-h-11! min-w-0 rounded-full px-0 py-0 text-caption"
          >
            {/* Astryx wraps `children` in its own label span, so a `gap` on
                the button separates nothing between these three. One child of
                our own keeps the label, the task and the count 8px apart. */}
            <span className="flex min-w-0 items-center gap-2">
              <span className="shrink-0 text-caption font-semibold uppercase tracking-label text-kin-muted">
                {tr("approval.floatingLabel")}
              </span>
              <span className="min-w-0 max-w-approval-title truncate text-caption font-medium text-kin-blue-ink!">
                {titleText}
              </span>
              {waitingPill}
            </span>
          </Button>
        ) : (
          <>
            <span className="text-caption font-semibold uppercase tracking-label text-kin-muted">
              {tr("approval.floatingLabel")}
            </span>
            <Button
              variant="quiet"
              onClick={() => onOpenTask(current.task_id)}
              title={tr("approval.openTask")}
              className="block max-w-approval-title min-h-0! truncate rounded-full px-1 py-0.5 text-caption font-medium text-kin-blue-ink! hover:bg-transparent! hover:underline"
            >
              {titleText}
            </Button>
            {waitingPill}
            {waiting > 0 && (
              <span className="sr-only">{tr("approval.moreWaiting", { n: waiting })}</span>
            )}
          </>
        )}
      </ApprovalStatus>
      {/* The decision card belongs to a conversation (and to Mac), never to a
          phone tab root or a screen with a panel open: there the strip above is
          the whole surface and the card would paint over the thing the reader
          opened. An opaque base under it: `ApprovalCard`'s own surface is a
          translucent orange tint, which is right in the transcript (a solid
          pane behind it) and unreadable here, floating over list rows whose
          text showed through. Same radius so the base never peeks out. */}
      {!stripOnly && (
        <div
          data-kin-approval-card=""
          className="pointer-events-auto max-h-[50dvh] overflow-y-auto kin-scroll rounded-xl bg-kin-panel md:max-h-[60dvh]"
        >
          {/* Keyed by the approval: a payload that cannot render costs this one
              card, and the boundary's "caught" state is thrown away when the
              queue moves on — a permanently wedged boundary would hide every
              later approval until a reload, which is the opposite of the point.
              (Error boundaries catch render throws only; the payload is
              consumed in render, which is where an agent-supplied value can
              hurt.) */}
          <ErrorBoundary key={current.id} fallback={null}>
            <ApprovalCard
              approval={current}
              busy={busy[current.id] ?? null}
              onApprove={() => decide("approved")}
              onDeny={() => decide("denied")}
              onOpenPath={onOpenPath}
              showKeys={false}
            />
          </ErrorBoundary>
        </div>
      )}
    </aside>
  );
}
