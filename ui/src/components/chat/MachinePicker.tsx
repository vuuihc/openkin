import { useT } from "../../i18n/react";
import type { Machine } from "../../lib/devices";
import SheetSelect from "../ui/SheetSelect";

type Props = {
  machines: Machine[];
  /** null = this machine. */
  value: string | null;
  /** Set when a machine was chosen and is no longer in the list. */
  missing?: string | null;
  loading?: boolean;
  disabled?: boolean;
  onChange: (id: string | null) => void;
};

export default function MachinePicker({
  machines,
  value,
  missing,
  loading,
  disabled,
  onChange,
}: Props) {
  const tr = useT();
  const selected = machines.find((m) => m.id === value);
  const offline = selected ? !selected.online : false;
  const detecting = Boolean(loading) && machines.length === 0;

  const options = detecting
    ? [{ id: "", label: tr("machine.detecting") }]
    : machines.map((m) => ({
        id: m.isSelf ? "" : m.id,
        label: m.isSelf
          ? tr("machine.thisMachine")
          : `${m.label}${m.online ? "" : ` · ${tr("machine.offline")}`}`,
      }));

  return (
    <SheetSelect
      label={tr("machine.title")}
      value={missing ? MISSING : (value ?? "")}
      display={missing ? tr("machine.gone", { name: missing }) : undefined}
      options={options}
      disabled={disabled || loading}
      className={["max-w-[10.5rem]", offline ? "text-kin-orange-ink" : "text-kin-secondary"].join(
        " ",
      )}
      onChange={(id) => onChange(id === MISSING ? null : id || null)}
    />
  );
}

/** Not a device id: a device id could in principle be this string. */
const MISSING = "\u0000missing";
