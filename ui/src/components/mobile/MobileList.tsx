import { useCallback, useLayoutEffect, useRef, type ReactNode } from "react";
import { readStorage, writeStorage } from "../../lib/safeStorage";
import { MobileChevron } from "./MobileHeader";

export function MobileScreen({
  children,
  className = "",
  scrollKey,
  scrollWhen,
}: {
  children: ReactNode;
  className?: string;
  scrollKey?: string;
  scrollWhen?: unknown;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const savedRef = useRef(0);
  const settledRef = useRef(true);
  const recordedRef = useRef(false);
  const lastTopRef = useRef(0);
  const readerMovedRef = useRef(false);
  /** Where the current pointer went down, so a drag can be told from a tap. */
  const pointerOriginRef = useRef<{ x: number; y: number } | null>(null);

  const restore = useCallback(() => {
    if (!scrollKey || settledRef.current) return;
    const node = ref.current;
    if (!node) return;
    node.scrollTop = savedRef.current;
    const reachable = savedRef.current <= Math.max(0, node.scrollHeight - node.clientHeight);
    if (reachable) {
      settledRef.current = true;
      // The saved value is on screen again; recording it back is a no-op.
      recordedRef.current = true;
      lastTopRef.current = node.scrollTop;
    }
  }, [scrollKey]);

  useLayoutEffect(() => {
    if (!scrollKey) return;
    const node = ref.current;
    if (!node) return;
    const saved = Number(readStorage("session", scrollKey) ?? "0") || 0;
    savedRef.current = saved;
    settledRef.current = saved <= 0;
    recordedRef.current = false;
    lastTopRef.current = 0;
    readerMovedRef.current = false;
    pointerOriginRef.current = null;

    const yieldToReader = () => {
      settledRef.current = true;
    };
    const movedByReader = () => {
      readerMovedRef.current = true;
    };
    const onPointerDown = (event: PointerEvent) => {
      pointerOriginRef.current = { x: event.clientX, y: event.clientY };
      yieldToReader();
    };
    const onPointerUp = () => {
      pointerOriginRef.current = null;
    };
    const onPointerCancel = () => {
      movedByReader();
      pointerOriginRef.current = null;
    };
    const onWheel = () => {
      movedByReader();
      yieldToReader();
    };
    const onTouchMove = (event: TouchEvent) => {
      const origin = pointerOriginRef.current;
      const point = event.touches?.[0];
      if (!origin || !point) return;
      if (Math.abs(point.clientX - origin.x) > 8 || Math.abs(point.clientY - origin.y) > 8) {
        movedByReader();
      }
    };
    const onKeyDown = () => {
      movedByReader();
    };
    let lastWrite = 0;
    const write = (force: boolean) => {
      const now = performance.now();
      if (!force && now - lastWrite < 300) return;
      lastWrite = now;
      writeStorage("session", scrollKey, String(lastTopRef.current));
    };
    const save = () => {
      if (!settledRef.current) return;
      if (pointerOriginRef.current) movedByReader();
      const top = node.scrollTop;
      if (top === 0 && lastTopRef.current > 0 && !readerMovedRef.current) {
        settledRef.current = false;
        recordedRef.current = false;
        restore();
        return;
      }
      recordedRef.current = true;
      lastTopRef.current = top;
      write(false);
    };
    const listeners: Array<[string, EventListener, AddEventListenerOptions?]> = [
      ["pointerdown", onPointerDown as EventListener, { passive: true }],
      ["pointerup", onPointerUp, { passive: true }],
      ["pointercancel", onPointerCancel, { passive: true }],
      ["wheel", onWheel, { passive: true }],
      ["touchmove", onTouchMove as EventListener, { passive: true }],
      ["keydown", onKeyDown],
      ["scroll", save, { passive: true }],
    ];
    for (const [ev, fn, opts] of listeners) node.addEventListener(ev, fn, opts);
    return () => {
      if (recordedRef.current) write(true);
      for (const [ev, fn] of listeners) node.removeEventListener(ev, fn);
    };
  }, [restore, scrollKey]);

  // Restore, and retry whenever the caller's signal moves.
  useLayoutEffect(() => {
    restore();
  }, [restore, scrollWhen]);

  useLayoutEffect(() => {
    if (!scrollKey) return;
    const content = contentRef.current;
    if (!content || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      restore();
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, [restore, scrollKey]);

  return (
    <div
      ref={ref}
      data-phone-scroll={scrollKey ? "" : undefined}
      className={[
        "flex-1 min-h-0 overflow-y-auto overflow-x-hidden kin-scroll phone-footer-clearance [overflow-anchor:none]",
        className,
      ].join(" ")}
    >
      {/* Layout-transparent block: full width, no margin or padding, so the
          rows keep the exact geometry they had as direct children. It exists
          only to give the growth observer a box inside the scroll node. */}
      <div ref={contentRef}>{children}</div>
    </div>
  );
}

export function MobileSection({
  title,
  action,
  children,
  className = "",
}: {
  title?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={["mt-5 first:mt-1", className].join(" ")}>
      {title || action ? (
        <div className="flex min-h-8 items-center justify-between gap-2 px-4 pb-1.5 pt-1">
          {typeof title === "string" ? (
            <h2 className="min-w-0 truncate text-strong font-medium text-kin-muted">{title}</h2>
          ) : (
            <div className="min-w-0">{title}</div>
          )}
          {action ? <div className="shrink-0">{action}</div> : null}
        </div>
      ) : null}
      {children}
    </section>
  );
}

export function MobileCard({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={[
        "kin-card mx-4 overflow-hidden rounded-2xl",
        "[&>*+*]:border-t [&>*+*]:border-[var(--kin-hairline)]",
        className,
      ].join(" ")}
    >
      {children}
    </div>
  );
}

export type MobileRowProps = {
  leading?: ReactNode;
  title: ReactNode;
  detail?: ReactNode;
  trailing?: ReactNode;
  onClick?: () => void;
  /** Draws the drill-in chevron after `trailing`. */
  chevron?: boolean;
  disabled?: boolean;
  /** Marks the current destination in a list of places. */
  selected?: boolean;
  className?: string;
};

export function MobileRow({
  leading,
  title,
  detail,
  trailing,
  onClick,
  chevron,
  disabled,
  selected,
  className = "",
}: MobileRowProps) {
  const body = (
    <>
      {leading ? <span className="flex shrink-0 items-center">{leading}</span> : null}
      <span className="min-w-0 flex-1">
        <span
          className={[
            "block truncate text-subtitle leading-ui",
            selected ? "font-semibold text-kin-text" : "font-medium text-kin-text",
          ].join(" ")}
        >
          {title}
        </span>
        {detail ? (
          <span className="mt-0.5 block truncate text-caption leading-ui text-kin-muted">
            {detail}
          </span>
        ) : null}
      </span>
      {trailing ? (
        <span className="flex shrink-0 items-center gap-1.5 text-caption text-kin-muted">
          {trailing}
        </span>
      ) : null}
      {chevron ? <MobileChevron /> : null}
    </>
  );
  const shared = [
    "flex w-full min-h-[52px] items-center gap-3 px-4 py-2.5 text-left",
    disabled ? "opacity-50" : "kin-row-press",
    selected ? "bg-[var(--kin-fill)]" : "",
    className,
  ].join(" ");
  if (!onClick) return <div className={shared}>{body}</div>;
  return (
    /* eslint-disable-next-line kin/no-raw-button --
       A row is a full-width navigation target, not a button-shaped control;
       the card's dividers and the 52px row rhythm are the design here, and
       the design system has no row primitive. */
    <button type="button" onClick={onClick} disabled={disabled} className={shared}>
      {body}
    </button>
  );
}

export function MobileEmpty({
  icon,
  title,
  hint,
  action,
}: {
  icon?: ReactNode;
  title: ReactNode;
  hint?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center px-8 py-16 text-center">
      {icon ? <div className="mb-3 text-kin-muted opacity-70">{icon}</div> : null}
      <p className="text-subtitle font-medium text-kin-text">{title}</p>
      {hint ? (
        <p className="mt-1.5 max-w-[18rem] text-body leading-prose text-kin-muted">{hint}</p>
      ) : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}
