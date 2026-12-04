import type { ReactNode } from "react";
import { IconChevron } from "../icons";

export type MobileHeaderProps = {
  leading?: ReactNode;
  title?: ReactNode;
  trailing?: ReactNode;
  /** A second, smaller line under the title (a machine name, a status). */
  subtitle?: ReactNode;
  /** The bar's own bottom hairline. Off when it floats over a canvas. */
  bordered?: boolean;
  heading?: boolean;
  topInset?: boolean;
  className?: string;
};

export default function MobileHeader({
  leading,
  title,
  trailing,
  subtitle,
  bordered = true,
  heading = true,
  topInset = true,
  className = "",
}: MobileHeaderProps) {
  const titleClass = "truncate text-subtitle font-semibold leading-5";
  return (
    <header
      className={[
        "md:hidden flex-none kin-glass relative z-30",
        topInset ? "pt-safe" : "",
        "kin-zen-hide",
        bordered ? "border-b border-[var(--kin-hairline)]" : "",
        className,
      ].join(" ")}
    >
      <div className="grid min-h-12 grid-cols-[2.75rem_minmax(0,1fr)_auto] items-center gap-1 px-2">
        <div className="flex items-center justify-start">{leading}</div>
        <div className="min-w-0 text-center">
          {typeof title === "string" ? (
            heading ? (
              <h1 className={titleClass}>{title}</h1>
            ) : (
              <span className={titleClass}>{title}</span>
            )
          ) : (
            title
          )}
          {subtitle ? (
            <div className="truncate text-caption leading-4 text-kin-muted">{subtitle}</div>
          ) : null}
        </div>
        <div className="flex items-center justify-end gap-0.5">{trailing}</div>
      </div>
    </header>
  );
}

export function MobileHeaderButton({
  label,
  onClick,
  children,
  tone = "accent",
  dot = null,
  className = "",
}: {
  label: string;
  onClick?: () => void;
  children: ReactNode;
  tone?: "accent" | "muted";
  dot?: "waiting" | "unread" | null;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      className={[
        "relative inline-flex h-11 w-11 items-center justify-center rounded-full transition-colors active:bg-[var(--kin-fill)]",
        tone === "accent" ? "text-kin-blue-ink" : "text-kin-muted",
        className,
      ].join(" ")}
    >
      {children}
      {dot && (
        <span
          aria-hidden
          className={`absolute right-2 top-2 h-2 w-2 rounded-full ${
            dot === "waiting" ? "bg-kin-orange" : "bg-kin-green"
          }`}
        />
      )}
    </button>
  );
}

export function MobileChevron() {
  return <IconChevron size={14} className="shrink-0 text-kin-muted" />;
}
