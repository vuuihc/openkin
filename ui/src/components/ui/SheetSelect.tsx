import { useRef, useState, type RefObject } from "react";
import { useCoarsePointer } from "../../hooks/useMediaQuery";
import { useMinWidth } from "../../hooks/useMinWidth";
import { useT } from "../../i18n/react";
import { IconChevronDown } from "../icons";
import ActionSheet from "./ActionSheet";
import Menu from "./Menu";

export type SheetOption = {
  id: string;
  label: string;
  destructive?: boolean;
};

type Props = {
  /** The sheet's own heading, e.g. "Permission" — not a visible form label. */
  label: string;
  value: string;
  options: SheetOption[];
  onChange: (id: string) => void;
  /** Text on the trigger when the value is not one of the options. */
  display?: string;
  placeholder?: string;
  disabled?: boolean;
  bordered?: boolean;
  className?: string;
  /** The trigger node, for a caller that needs to return focus to it. */
  buttonRef?: RefObject<HTMLButtonElement | null>;
};

export default function SheetSelect({
  label,
  value,
  options,
  onChange,
  display,
  placeholder,
  disabled,
  bordered = true,
  className,
  buttonRef,
}: Props) {
  const wide = useMinWidth(768);
  const tr = useT();
  const coarse = useCoarsePointer();
  const [open, setOpen] = useState(false);
  const fallbackRef = useRef<HTMLButtonElement>(null);
  const triggerRef = buttonRef ?? fallbackRef;
  const current = display ?? options.find((option) => option.id === value)?.label ?? placeholder ?? value;

  const chip = (
    <button
      ref={wide ? triggerRef : buttonRef}
      type="button"
      disabled={disabled}
      onClick={() => setOpen((wasOpen) => (wide ? !wasOpen : true))}
      aria-label={`${label}${tr("common.labelSeparator")}${current}`}
      aria-haspopup={wide ? "menu" : "dialog"}
      aria-expanded={open}
      title={current}
      className={[
        "inline-flex flex-none items-center gap-1 rounded-lg bg-transparent px-1.5 py-0.5 text-body font-medium",
        coarse ? "min-h-11 min-w-11" : "",
        bordered ? "border border-[var(--kin-hairline-strong)]" : "",
        "focus:outline-none focus:ring-1 focus:ring-kin-focus-ring",
        disabled ? "opacity-70 cursor-default" : "cursor-pointer hover:text-kin-text",
        className ?? "text-kin-text",
      ].join(" ")}
    >
      <span className="truncate">{current}</span>
      <IconChevronDown size={11} className="flex-none opacity-70" />
    </button>
  );

  if (wide) {
    return (
      <span className="relative inline-flex min-w-0 flex-none">
        {chip}
        <Menu
          open={open}
          onOpenChange={setOpen}
          triggerRef={triggerRef}
          label={label}
          items={options.map((option) => ({
            id: option.id,
            label: option.label,
            checked: option.id === value,
            onSelect: () => onChange(option.id),
          }))}
          placement="above"
          align="left"
        />
      </span>
    );
  }

  return (
    <>
      {chip}
      <ActionSheet
        open={open}
        onClose={() => setOpen(false)}
        title={label}
        rows={options.map((option) => ({
          id: option.id,
          label: option.label,
          destructive: option.destructive,
          selected: option.id === value,
          onSelect: () => onChange(option.id),
        }))}
      />
    </>
  );
}
