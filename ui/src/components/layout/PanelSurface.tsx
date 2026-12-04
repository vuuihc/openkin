import { useEffect, type ReactNode } from "react";
import { addPanel, removePanel, type PanelShape } from "../../lib/panelPresence";

export type { PanelShape };

export default function PanelSurface({
  label,
  className,
  hidden = false,
  shape = "overlay",
  topInset = true,
  children,
}: {
  /** Accessible name — the panel's own title, already translated. */
  label: string;
  className?: string;
  shape?: PanelShape;
  hidden?: boolean;
  topInset?: boolean;
  children: ReactNode;
}) {
  useEffect(() => {
    if (hidden) return;
    addPanel(shape);
    return () => removePanel(shape);
  }, [hidden, shape]);

  return (
    <div
      className={[
        "absolute inset-0 z-40 bg-[var(--kin-inspector)] safe-pad kin-zen-hide",
        topInset ? "panel-top-inset" : "",
        shape === "column"
          ? "lg:relative lg:inset-auto lg:z-auto lg:flex-none lg:w-[380px] lg:border-l lg:border-[var(--kin-hairline)]"
          : "",
        hidden ? "hidden" : "",
        className ?? "",
      ]
        .join(" ")
        .trim()}
      role="complementary"
      aria-label={label}
      aria-hidden={hidden ? true : undefined}
    >
      {children}
    </div>
  );
}
