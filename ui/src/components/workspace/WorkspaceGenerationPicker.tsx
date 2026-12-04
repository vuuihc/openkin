import { useMemo, useRef, useState } from "react";
import { type WorkspaceGeneration } from "../../api/client";
import { useT } from "../../i18n/react";
import { IconChevron } from "../icons";
import Button from "../ui/Button";
import Menu from "../ui/Menu";

type Props = {
  generations: readonly WorkspaceGeneration[];
  loading: boolean;
  selectedId: string | null;
  onChange: (id: string | null) => void;
};

export default function WorkspaceGenerationPicker({
  generations,
  loading,
  selectedId,
  onChange,
}: Props) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const selected = useMemo(
    () => generations.find((g) => g.id === selectedId) ?? null,
    [generations, selectedId],
  );

  if (generations.length === 0) {
    return (
      <span className={["text-caption text-kin-muted", loading ? "animate-pulse" : ""].join(" ")}>
        {t("workspace.generation.source")}
      </span>
    );
  }

  const label = selected
    ? `${t("workspace.generation.workspace")} ${selected.generation}`
    : t("workspace.generation.source");

  return (
    <>
      {/* The children are elements, so the facade cannot derive a string
          accessible name; the label is stated explicitly. */}
      <Button
        ref={triggerRef}
        variant="secondary"
        onClick={() => setOpen((v) => !v)}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={open}
        className="h-auto! rounded-md px-2 py-1 text-caption [&>span>span]:flex [&>span>span]:items-center [&>span>span]:gap-1"
      >
        <span className="truncate max-w-[160px]">{label}</span>
        {selected && (
          <span
            className={[
              "flex-none rounded px-1 py-0 text-micro font-semibold uppercase tracking-label",
              stateBadgeClass(selected.state),
            ].join(" ")}
          >
            {stateLabel(selected.state, t)}
          </span>
        )}
        <IconChevron
          size={11}
          className={[
            "flex-none text-kin-muted transition-transform",
            open ? "rotate-180" : "",
          ].join(" ")}
        />
      </Button>
      <Menu
        open={open}
        onOpenChange={setOpen}
        triggerRef={triggerRef}
        label={label}
        items={[
          {
            id: "source",
            label: t("workspace.generation.source"),
            description: t("workspace.generation.readOnly"),
            checked: selectedId === null,
            onSelect: () => onChange(null),
          },
          ...generations.map((gen) => ({
            id: gen.id,
            label: `${t("workspace.generation.workspace")} ${gen.generation}`,
            description: stateLabel(gen.state, t),
            checked: selectedId === gen.id,
            onSelect: () => onChange(gen.id),
          })),
        ]}
        initialFocusId={selectedId ?? "source"}
        placement="below"
        align="left"
      />
    </>
  );
}

const GEN_STATE_META: Record<string, { badge: string; labelKey: string }> = {
  active: { badge: "bg-kin-blue/15 text-kin-blue-ink", labelKey: "workspace.generation.stateActive" },
  ready: { badge: "bg-kin-blue/15 text-kin-blue-ink", labelKey: "workspace.generation.stateReady" },
  integrated: {
    badge: "bg-kin-green/15 text-kin-green-ink",
    labelKey: "workspace.generation.stateIntegrated",
  },
  released: {
    badge: "bg-kin-green/15 text-kin-green-ink",
    labelKey: "workspace.generation.stateReleased",
  },
  merge_blocked: {
    badge: "bg-kin-orange/15 text-kin-orange-ink",
    labelKey: "workspace.generation.stateBlocked",
  },
  finalize_blocked: {
    badge: "bg-kin-orange/15 text-kin-orange-ink",
    labelKey: "workspace.generation.stateBlocked",
  },
  orphaned: {
    badge: "bg-kin-red/15 text-kin-red-ink",
    labelKey: "workspace.generation.stateOrphaned",
  },
  legacy_pending: { badge: "bg-kin-muted/15 text-kin-muted", labelKey: "workspace.generation.stateLegacy" },
};

function stateBadgeClass(state: string): string {
  return GEN_STATE_META[state]?.badge ?? "bg-kin-muted/15 text-kin-muted";
}

function stateLabel(
  state: string,
  t: (key: string, params?: Record<string, string | number | null | undefined>) => string,
): string {
  const key = GEN_STATE_META[state]?.labelKey;
  return key ? t(key) : state;
}
