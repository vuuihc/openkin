import type { ReactNode } from "react";

export default function InlineAlert({
  children,
  className = "",
}: {
  children: ReactNode;
  className?: string;
}) {
  return (
    <div
      role="alert"
      className={[
        "rounded-lg border border-kin-red/30 bg-kin-red/10 px-3 py-2 text-body text-kin-red-ink",
        className,
      ].join(" ")}
    >
      {children}
    </div>
  );
}
