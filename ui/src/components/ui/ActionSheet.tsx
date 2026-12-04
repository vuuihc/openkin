import { useRef, type ReactNode } from "react";
import { useT } from "../../i18n/react";
import Sheet, { SheetSecondaryButton } from "../mobile/Sheet";
import { IconCheck } from "../icons";

export type ActionSheetRow = {
  id: string;
  label: string;
  /** The current value in a picker. Marked for sight and for assistive tech. */
  selected?: boolean;
  /** A row that stops, deletes or otherwise cannot be undone. */
  destructive?: boolean;
  disabled?: boolean;
  hint?: string;
  onSelect: () => void;
};

export function actionSheetRowClass(
  row: Pick<ActionSheetRow, "disabled" | "destructive" | "selected">,
): string {
  return [
    "flex min-h-11 w-full items-center gap-2 rounded-xl px-3 py-2.5 text-left text-body transition-colors",
    row.destructive ? "text-kin-red-ink" : "text-kin-text",
    row.selected ? "bg-[var(--kin-fill-strong)] font-semibold" : "",
    row.disabled ? "cursor-default" : "hover:bg-[var(--kin-fill)] active:bg-[var(--kin-fill)]",
  ].join(" ");
}

export function actionSheetLabelClass(row: Pick<ActionSheetRow, "disabled">): string {
  return row.disabled ? "w-full truncate text-kin-muted" : "w-full truncate";
}

export default function ActionSheet({
  open,
  onClose,
  title,
  subtitle,
  rows,
  anyWidth = false,
}: {
  open: boolean;
  onClose: () => void;
  title?: string;
  subtitle?: ReactNode;
  rows: ActionSheetRow[];
  /** Keep a coarse-pointer tablet's sheet visible above the phone breakpoint. */
  anyWidth?: boolean;
}) {
  const tr = useT();
  const pending = useRef<(() => void) | null>(null);
  return (
    <Sheet
      open={open}
      onClose={onClose}
      onCloseComplete={() => {
        const action = pending.current;
        pending.current = null;
        action?.();
      }}
      title={title}
      subtitle={subtitle}
      anyWidth={anyWidth}
      bodyClassName="pb-2"
      footer={<SheetSecondaryButton onClick={onClose}>{tr("common.cancel")}</SheetSecondaryButton>}
    >
      <ul className="flex flex-col gap-0.5">
        {rows.map((row) => (
          <li key={row.id}>
            <button
              type="button"
              disabled={row.disabled}
              aria-current={row.selected ? "true" : undefined}
              onClick={() => {
                pending.current = row.onSelect;
                onClose();
              }}
              className={actionSheetRowClass(row)}
            >
              <span className="flex min-w-0 flex-1 flex-col items-start">
                <span className={actionSheetLabelClass(row)}>{row.label}</span>
                {row.hint ? (
                  <span className="whitespace-normal text-caption text-kin-muted">{row.hint}</span>
                ) : null}
              </span>
              {row.selected ? (
                <IconCheck size={14} className="flex-none text-kin-blue-ink" />
              ) : null}
            </button>
          </li>
        ))}
      </ul>
    </Sheet>
  );
}
