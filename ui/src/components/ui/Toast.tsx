import type { ReactNode } from "react";

/** The three things a toast can be: neutral, a completed action, a failure. */
export type ToastTone = "info" | "success" | "error";

export type ToastItem = {
  id: string;
  message: ReactNode;
  /** Defaults to `info`. */
  tone?: ToastTone;
};

export type ToastProps = {
  toasts: ToastItem[];
  /** Called with the toast id; the caller owns removal. */
  onDismiss: (id: string) => void;
  dismissLabel: string;
  /** Placement only — where the caller needs the strip to sit. */
  className?: string;
};

const TONE: Record<ToastTone, string> = {
  info: "border-transparent bg-kin-elevated text-kin-text",
  success: "border-kin-green/50 bg-kin-elevated text-kin-green-ink",
  error: "border-kin-red/50 bg-kin-elevated text-kin-red-ink",
};

export default function Toast({ toasts, onDismiss, dismissLabel, className }: ToastProps) {
  if (!toasts.length) return null;

  return (
    <div
      className={[
        "fixed bottom-0 inset-x-0 z-50 flex flex-col items-center gap-2 px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pointer-events-none",
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {toasts.map((toast) => (
        <div
          key={toast.id}
          className={[
            "pointer-events-auto w-full max-w-md rounded-xl border px-4 py-3 text-strong leading-5 shadow-e3 flex items-start justify-between gap-3",
            TONE[toast.tone ?? "info"],
          ].join(" ")}
          role="status"
          aria-live="polite"
        >
          <div className="min-w-0 break-words">{toast.message}</div>
          <button
            type="button"
            onClick={() => onDismiss(toast.id)}
            className="shrink-0 min-h-11 min-w-11 sm:min-h-0 -my-2 -mr-2 flex items-center justify-center rounded-lg text-kin-muted hover:text-kin-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-kin-focus-ring"
            aria-label={dismissLabel}
          >
            <span aria-hidden>×</span>
          </button>
        </div>
      ))}
    </div>
  );
}
