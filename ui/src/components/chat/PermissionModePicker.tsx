import { useEffect, useRef, useState } from "react";
import {
  normalizePermissionMode,
  PERMISSION_MODE_LABEL_KEY,
  PERMISSION_MODES,
  type PermissionMode,
} from "../../lib/permissionMode";
import { useT } from "../../i18n/react";
import { useMinWidth } from "../../hooks/useMinWidth";
import { IconChevronDown } from "../icons";
import Button from "../ui/Button";
import Menu from "../ui/Menu";
import SheetSelect from "../ui/SheetSelect";

type Props = {
  value: PermissionMode | string;
  /** Modes to offer. Omitted means every mode; empty means none can run here. */
  modes?: PermissionMode[];
  /** When true, mode is session-scoped (already created task) and cannot change. */
  locked?: boolean;
  disabled?: boolean;
  /** Single-row footer: hide labels / locked hint. */
  compact?: boolean;
  active?: boolean;
  onChange: (mode: PermissionMode) => void;
};

const HINT_KEY: Record<PermissionMode, string> = {
  default: "permission.defaultHint",
  accept_edits: "permission.acceptEditsHint",
  yolo: "permission.yoloHint",
};

export default function PermissionModePicker({
  value,
  modes,
  locked,
  disabled,
  compact,
  active = true,
  onChange,
}: Props) {
  const tr = useT();
  const wide = useMinWidth(768);
  const mode = normalizePermissionMode(value);
  const readOnly = locked || disabled;
  const options = modes ? PERMISSION_MODES.filter((option) => modes.includes(option)) : PERMISSION_MODES;
  const labelKey = PERMISSION_MODE_LABEL_KEY;

  if (compact) {
    if (!wide) {
      return (
        <SheetSelect
          label={tr("permission.label")}
          value={mode}
          options={options.map((option) => ({ id: option, label: tr(labelKey[option]) }))}
          onChange={(id) => onChange(id as PermissionMode)}
          disabled={readOnly}
          className={`max-w-[10rem] ${mode === "yolo" ? "text-kin-orange-ink" : "text-kin-secondary"}`}
        />
      );
    }
    return (
      <PermissionMenu
        mode={mode}
        options={options}
        disabled={readOnly}
        active={active}
        onChange={onChange}
      />
    );
  }

  return (
    <div className="flex items-center min-w-0 gap-2">
      <span className="text-caption text-kin-muted flex-none">{tr("permission.label")}</span>
      <div
        className={`inline-flex items-center rounded-lg border border-[var(--kin-hairline-strong)] p-0.5 gap-0.5 ${readOnly ? "opacity-70" : ""}`}
        role="group"
        aria-label={tr("permission.label")}
        title={tr(HINT_KEY[mode])}
      >
        {options.map((opt) => {
          const isCurrent = mode === opt;
          return (
            // eslint-disable-next-line kin/no-raw-button -- an option in a segmented group; the segment itself is the hit area, not an action.
            <button
              key={opt}
              type="button"
              disabled={readOnly}
              onClick={() => onChange(opt)}
              className={[
                "px-2 py-0.5 rounded-md text-caption font-medium transition-colors",
                isCurrent
                  ? opt === "yolo"
                    ? "bg-kin-orange/15 text-kin-orange-ink"
                    : "bg-kin-blue/15 text-kin-blue-ink"
                  : "text-kin-muted hover:text-kin-secondary hover:bg-[var(--kin-fill)]",
                readOnly ? "cursor-default" : "cursor-pointer",
              ].join(" ")}
              title={tr(HINT_KEY[opt])}
              aria-pressed={isCurrent}
            >
              {tr(labelKey[opt])}
            </button>
          );
        })}
      </div>
      {locked && (
        <span className="text-caption text-kin-muted truncate">{tr("permission.sessionLocked")}</span>
      )}
    </div>
  );
}

function PermissionMenu({
  mode,
  options,
  disabled,
  active,
  onChange,
}: {
  mode: PermissionMode;
  options: readonly PermissionMode[];
  disabled?: boolean;
  active: boolean;
  onChange: (mode: PermissionMode) => void;
}) {
  const tr = useT();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!active) setOpen(false);
  }, [active]);

  return (
    <span className="relative inline-flex min-w-0 flex-none">
      {/* The chip's own shape (border, padding, truncation) stays; the facade
          supplies the family's focus ring and press behaviour. Its `quiet`
          variant's ink is overridden with `!` so the mode colour still wins. */}
      <Button
        ref={triggerRef}
        variant="quiet"
        disabled={disabled}
        onClick={() => setOpen((current) => !current)}
        aria-label={`${tr("permission.label")}${tr("common.labelSeparator")}${tr(PERMISSION_MODE_LABEL_KEY[mode])}`}
        aria-haspopup="menu"
        aria-expanded={open}
        title={tr(HINT_KEY[mode])}
        className={[
          "min-w-0 flex-none rounded-lg bg-transparent px-1.5 py-0.5 text-body font-medium sm:text-caption [&>span]:min-w-0 [&>span>span]:min-w-0",
          "border border-[var(--kin-hairline-strong)]",
          disabled ? "cursor-default opacity-70" : "cursor-pointer hover:text-kin-text!",
          mode === "yolo" ? "text-kin-orange-ink!" : "text-kin-secondary!",
        ].join(" ")}
      >
        <span className="inline-flex min-w-0 items-center gap-1">
          <span className="truncate">{tr(PERMISSION_MODE_LABEL_KEY[mode])}</span>
          <IconChevronDown size={11} className="flex-none opacity-70" />
        </span>
      </Button>
      <Menu
        open={open}
        onOpenChange={setOpen}
        triggerRef={triggerRef}
        label={tr("permission.label")}
        initialFocusId={mode}
        items={options.map((option) => ({
          id: option,
          label: tr(PERMISSION_MODE_LABEL_KEY[option]),
          description: tr(HINT_KEY[option]),
          checked: option === mode,
          onSelect: () => onChange(option),
        }))}
        placement="above"
        align="right"
        // Room for the consequence lines; 240 would truncate them.
        width={288}
      />
    </span>
  );
}
