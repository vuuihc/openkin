import { useT } from "../../i18n/react";

export default function PendingBadge({
  count,
  className = "",
}: {
  count: number;
  /** Layout only: where the caller needs to nudge it inside its row. */
  className?: string;
}) {
  const tr = useT();
  if (count <= 0) return null;
  return (
    <span
      className={[
        "inline-flex h-[18px] min-w-[18px] flex-none items-center justify-center rounded-full bg-kin-orange px-1.5 text-caption font-bold leading-flush text-kin-on-status tabular-nums",
        className,
      ].join(" ")}
    >
      <span aria-hidden>{count > 9 ? "9+" : count}</span>
      <span className="sr-only">{tr("sessions.pendingApprovals", { count: String(count) })}</span>
    </span>
  );
}
