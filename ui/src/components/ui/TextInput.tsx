import { forwardRef, useId, type InputHTMLAttributes, type ReactNode } from "react";

export type TextInputStatus = {
  type: "error" | "warning";
  message: string;
};

export type TextInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, "className"> & {
  /** The visible label, and the control's accessible name. Required. */
  label: string;
  /** Keep the accessible name but hide the label visually (a row that names itself elsewhere). */
  isLabelHidden?: boolean;
  hint?: ReactNode;
  /** Visible status message, also part of the input's description. */
  status?: TextInputStatus;
  /** Merged onto the native input after the shared input class and the 44px floor, never instead of them. */
  className?: string;
};

const TextInput = forwardRef<HTMLInputElement, TextInputProps>(function TextInput(
  {
    label,
    isLabelHidden = false,
    hint,
    status,
    className,
    id,
    type = "text",
    "aria-describedby": ariaDescribedBy,
    "aria-invalid": ariaInvalid,
    ...rest
  },
  ref,
) {
  const generatedId = useId();
  const inputId = id ?? `kin-text-input-${generatedId}`;
  const hintId = hint ? `${inputId}-hint` : undefined;
  const statusId = status?.message ? `${inputId}-status` : undefined;
  const describedBy = [ariaDescribedBy, hintId, statusId].filter(Boolean).join(" ") || undefined;
  const callerOwnsHeight = className
    ? /(?:^|\s)(?:min-h-|h-|\[min-height:)/.test(className)
    : false;

  return (
    <div className={isLabelHidden ? undefined : "space-y-1"}>
      <label
        htmlFor={inputId}
        className={
          isLabelHidden ? "sr-only" : "block text-body leading-4 font-medium text-kin-secondary"
        }
      >
        {label}
      </label>
      <input
        {...rest}
        ref={ref}
        id={inputId}
        type={type}
        className={["kin-input", callerOwnsHeight ? undefined : "min-h-11", className]
          .filter(Boolean)
          .join(" ")}
        aria-describedby={describedBy}
        aria-invalid={status?.type === "error" ? true : ariaInvalid}
      />
      {hint ? (
        <span id={hintId} className="block text-caption text-kin-muted">
          {hint}
        </span>
      ) : null}
      {status?.message ? (
        <span
          id={statusId}
          className={
            status.type === "error"
              ? "block text-caption text-kin-red-ink"
              : "block text-caption text-kin-orange-ink"
          }
        >
          {status.message}
        </span>
      ) : null}
    </div>
  );
});

export default TextInput;
