import {
  forwardRef,
  useEffect,
  useLayoutEffect,
  useRef,
  type ReactNode,
  type RefObject,
} from "react";
import {
  Dialog as AstryxDialog,
  DialogHeader,
  Layout,
  LayoutContent,
  LayoutFooter,
} from "@astryxdesign/core";

if (typeof globalThis.CSS?.escape !== "function") {
  const escape = (value: string) => value.replace(/[^a-zA-Z0-9_-]/g, "\\$&");
  globalThis.CSS = Object.assign(globalThis.CSS ?? {}, { escape }) as typeof CSS;
}

/** Astryx's dismissal policies: `info` (Escape + backdrop), `form` (Escape), `required` (neither). */
export type DialogPurpose = "info" | "form" | "required";

export type DialogProps = {
  /** Controlled: the caller owns the open state. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Accessible name, and the visible title the header renders. */
  label: string;
  children: ReactNode;
  footer?: ReactNode;
  /** Dismissal policy; defaults to `info`. */
  purpose?: DialogPurpose;
  /** Preferred width. Numbers are pixels, strings are used as-is. */
  width?: number | string;
  /** Focus target after close; defaults to whatever was focused on open. */
  finalFocusRef?: RefObject<HTMLElement | null>;
  /** Extra classes on the dialog surface. Shape and dismissal stay the facade's. */
  className?: string;
};

const Dialog = forwardRef<HTMLDialogElement, DialogProps>(function Dialog(
  {
    open,
    onOpenChange,
    label,
    children,
    footer,
    purpose = "info",
    width,
    finalFocusRef,
    className,
  },
  ref,
) {
  const openerRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);
  const hasOpenedRef = useRef(false);

  useLayoutEffect(() => {
    if (open && !wasOpenRef.current) {
      const active = document.activeElement;
      openerRef.current = active instanceof HTMLElement ? active : null;
    }
    wasOpenRef.current = open;
  }, [open]);

  useEffect(() => {
    if (open) {
      hasOpenedRef.current = true;
      return;
    }
    if (!hasOpenedRef.current) return;
    hasOpenedRef.current = false;
    (finalFocusRef?.current ?? openerRef.current)?.focus({ preventScroll: true });
  }, [open, finalFocusRef]);

  return (
    <AstryxDialog
      ref={ref}
      isOpen={open}
      onOpenChange={onOpenChange}
      purpose={purpose}
      width={width}
      aria-label={label}
      className={["kin-glass-float rounded-2xl", className].filter(Boolean).join(" ")}
    >
      <Layout
        header={
          <DialogHeader
            title={label}
            onOpenChange={purpose === "required" ? undefined : onOpenChange}
          />
        }
        content={<LayoutContent>{children}</LayoutContent>}
        footer={footer ? <LayoutFooter hasDivider>{footer}</LayoutFooter> : undefined}
      />
    </AstryxDialog>
  );
});

export default Dialog;
