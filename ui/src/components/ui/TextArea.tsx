import { forwardRef, useId, type ReactNode, type TextareaHTMLAttributes } from "react";

export type TextAreaStatus = {
  type: "error" | "warning";
  message: string;
};

export type TextAreaProps = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "className"> & {
  /** The visible label, and the control's accessible name. Required. */
  label: string;
  /** Keep the accessible name but hide the label visually (a row that names itself elsewhere). */
  isLabelHidden?: boolean;
  hint?: ReactNode;
  /** Visible status message, also part of the textarea's description. */
  status?: TextAreaStatus;
  /** Merged onto the native textarea after the shared input class, never instead of it. */
  className?: string;
};

const TextArea = forwardRef<HTMLTextAreaElement, TextAreaProps>(function TextArea(
  {
    label,
    isLabelHidden = false,
    hint,
    status,
    className,
    id,
    "aria-describedby": ariaDescribedBy,
    "aria-invalid": ariaInvalid,
    ...rest
  },
  ref,
) {
  const generatedId = useId();
  const fieldId = id ?? `kin-text-area-${generatedId}`;
  const hintId = hint ? `${fieldId}-hint` : undefined;
  const statusId = status?.message ? `${fieldId}-status` : undefined;
  const describedBy = [ariaDescribedBy, hintId, statusId].filter(Boolean).join(" ") || undefined;

  return (
    <div className={isLabelHidden ? undefined : "space-y-1"}>
      <label
        htmlFor={fieldId}
        className={
          isLabelHidden ? "sr-only" : "block text-body leading-4 font-medium text-kin-secondary"
        }
      >
        {label}
      </label>
      <textarea
        {...rest}
        ref={ref}
        id={fieldId}
        className={["kin-input", className].filter(Boolean).join(" ")}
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

export default TextArea;
