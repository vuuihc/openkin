import { forwardRef, type ButtonHTMLAttributes, type ComponentProps } from "react";
import { Button as AstryxButton } from "@astryxdesign/core";

export type ButtonVariant = "default" | "secondary" | "quiet" | "quiet-danger" | "approve" | "deny";

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  isLoading?: boolean;
};

const VARIANT: Record<ButtonVariant, string> = {
  default: "kin-btn-primary",
  secondary: "kin-btn-secondary",
  quiet: "bg-transparent text-kin-text hover:bg-[var(--kin-fill)]",
  "quiet-danger": "bg-transparent text-kin-red-ink hover:bg-[var(--kin-fill)]",
  approve: "kin-btn-approve",
  deny: "kin-btn-deny",
};

const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = "default",
    className,
    type = "button",
    children,
    disabled,
    isLoading,
    "aria-label": ariaLabel,
    "aria-busy": ariaBusy,
    ...rest
  },
  ref,
) {
  const label =
    typeof ariaLabel === "string" ? ariaLabel : typeof children === "string" ? children : "";
  const passthrough = {
    ...rest,
    ...(disabled !== undefined ? { disabled } : {}),
  } as Omit<ComponentProps<typeof AstryxButton>, "label" | "className" | "type" | "children">;

  return (
    <AstryxButton
      {...passthrough}
      ref={ref}
      type={type}
      label={label}
      aria-label={ariaLabel}
      isDisabled={disabled}
      isLoading={isLoading}
      aria-busy={isLoading ? true : ariaBusy}
      className={[
        "kin-btn",
        "min-h-11 sm:min-h-0",
        "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2",
        "focus-visible:outline-kin-focus-ring",
        "disabled:cursor-not-allowed disabled:opacity-60",
        VARIANT[variant],
        className,
      ]
        .filter(Boolean)
        .join(" ")}
    >
      {children}
    </AstryxButton>
  );
});

export default Button;
