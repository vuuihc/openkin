import { useId, useRef, useState } from "react";
import { useCoarsePointer } from "../../hooks/useMediaQuery";
import { useT } from "../../i18n/react";
import type { ProjectSortMode } from "../../lib/projectSidebar";
import { IconCheck, IconChevronDown, IconFilter } from "../icons";

const SESSION_STATUS_FILTERS = [
  "running",
  "waiting_approval",
  "waiting_input",
  "succeeded",
  "failed",
  "canceled",
] as const;

export type SessionStatusFilter = "" | (typeof SESSION_STATUS_FILTERS)[number];
export type SessionScopeFilter = "active" | "archived";

/** Unknown or absent `?status=` is "all", never a filter nothing can match. */
export function normalizeStatusFilter(raw: string | null): SessionStatusFilter {
  return (SESSION_STATUS_FILTERS as readonly string[]).includes(raw ?? "")
    ? (raw as SessionStatusFilter)
    : "";
}

export function normalizeScopeFilter(raw: string | null): SessionScopeFilter {
  return raw === "archived" ? "archived" : "active";
}

const STATUS_LABEL_KEY: Record<Exclude<SessionStatusFilter, "">, string> = {
  running: "sessions.statusRunning",
  waiting_approval: "sessions.statusWaitingApproval",
  waiting_input: "sessions.statusWaitingInput",
  succeeded: "sessions.statusSucceeded",
  failed: "sessions.statusFailed",
  canceled: "sessions.statusCanceled",
};

export default function SessionFilters({
  status,
  scope,
  onChange,
  sortMode,
  onSortChange,
}: {
  status: SessionStatusFilter;
  scope: SessionScopeFilter;
  onChange: (next: { status: SessionStatusFilter; scope: SessionScopeFilter }) => void;
  sortMode?: ProjectSortMode;
  onSortChange?: (mode: ProjectSortMode) => void;
}) {
  const tr = useT();
  const coarse = useCoarsePointer();
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const statusLabelId = useId();
  const scopeLabelId = useId();
  const sortLabelId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const activeCount = (status ? 1 : 0) + (scope === "archived" ? 1 : 0);
  const summary = [
    status ? tr(STATUS_LABEL_KEY[status]) : "",
    scope === "archived" ? tr("sessions.scopeArchived") : "",
  ]
    .filter(Boolean)
    .join(" · ");

  /** Escape closes the panel and hands focus back, like every sheet here. */
  function close() {
    setOpen(false);
    triggerRef.current?.focus();
  }

  return (
    <div
      className="px-4 pb-1 pt-1"
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          event.stopPropagation();
          close();
        }
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        className={[
          "inline-flex items-center gap-1.5 rounded-lg px-2.5 text-body font-medium",
          coarse ? "min-h-11 min-w-11" : "min-h-9",
          activeCount > 0
            ? "bg-kin-blue/10 text-kin-blue-ink"
            : "text-kin-muted hover:bg-[var(--kin-fill)]",
        ].join(" ")}
      >
        <IconFilter size={15} />
        <span className="min-w-0 truncate">
          {activeCount > 0 ? summary : tr("sessions.filter")}
        </span>
        {activeCount > 0 && (
          <>
            {/* The number alone would be announced as part of the name ("Failed
                · Archived 2") with no noun; the count reads after the summary
                instead. */}
            <span
              aria-hidden
              className="inline-flex h-[17px] min-w-[17px] items-center justify-center rounded-full bg-kin-blue px-1 text-micro font-bold leading-flush text-kin-on-brand tabular-nums"
            >
              {activeCount}
            </span>
            <span className="sr-only">
              {tr("sessions.filterActiveCount", { count: String(activeCount) })}
            </span>
          </>
        )}
        <IconChevronDown
          size={14}
          strokeWidth={2.25}
          className={["flex-none transition-transform duration-150", open ? "rotate-180" : ""].join(
            " ",
          )}
        />
      </button>

      {open && (
        <div
          id={panelId}
          className="mt-1.5 rounded-xl border border-[var(--kin-hairline)] bg-[var(--kin-fill)] p-3"
        >
          <FilterGroup
            labelId={statusLabelId}
            label={tr("sessions.filterStatus")}
            coarse={coarse}
            first={false}
            options={[
              {
                key: "all",
                label: tr("sessions.statusAll"),
                selected: !status,
                onClick: () => onChange({ status: "", scope }),
              },
              ...SESSION_STATUS_FILTERS.map((value) => ({
                key: value,
                label: tr(STATUS_LABEL_KEY[value]),
                selected: status === value,
                onClick: () => onChange({ status: status === value ? "" : value, scope }),
              })),
            ]}
          />
          <FilterGroup
            labelId={scopeLabelId}
            label={tr("sessions.filterScope")}
            coarse={coarse}
            options={(["active", "archived"] as const).map((nextScope) => ({
              key: nextScope,
              label: tr(nextScope === "active" ? "sessions.scopeActive" : "sessions.scopeArchived"),
              selected: scope === nextScope,
              onClick: () => onChange({ status, scope: nextScope }),
            }))}
          />
          {sortMode && onSortChange ? (
            <FilterGroup
              labelId={sortLabelId}
              label={tr("nav.sortProjects")}
              coarse={coarse}
              options={(["active", "created"] as const).map((mode) => ({
                key: mode,
                label: tr(mode === "active" ? "nav.sortByActive" : "nav.sortByCreated"),
                selected: sortMode === mode,
                onClick: () => onSortChange(mode),
              }))}
            />
          ) : null}

          {activeCount > 0 && (
            <button
              type="button"
              onClick={() => onChange({ status: "", scope: "active" })}
              className={[
                "mt-3 text-body font-medium text-kin-muted underline-offset-2 hover:text-kin-text hover:underline",
                coarse ? "min-h-11 min-w-11" : "min-h-9",
              ].join(" ")}
            >
              {tr("sessions.filterClear")}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function FilterGroup({
  labelId,
  label,
  coarse,
  first = true,
  options,
}: {
  labelId: string;
  label: string;
  coarse: boolean;
  first?: boolean;
  options: Array<{ key: string; label: string; selected: boolean; onClick: () => void }>;
}) {
  return (
    <>
      <p id={labelId} className={`${first ? "mt-3 " : ""}text-caption font-semibold text-kin-muted`}>
        {label}
      </p>
      <div role="group" aria-labelledby={labelId} className="mt-1.5 flex flex-wrap gap-1.5">
        {options.map((opt) => (
          <Option
            key={opt.key}
            label={opt.label}
            selected={opt.selected}
            coarse={coarse}
            onClick={opt.onClick}
          />
        ))}
      </div>
    </>
  );
}

function Option({
  label,
  selected,
  coarse,
  onClick,
}: {
  label: string;
  selected: boolean;
  /** Resolved once by the panel: a finger gets a 44px chip. */
  coarse: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={selected}
      className={[
        "inline-flex items-center gap-1.5 rounded-full px-3 text-body font-medium",
        coarse ? "min-h-11 min-w-11" : "min-h-9",
        selected ? "bg-kin-blue text-kin-on-brand" : "bg-[var(--kin-fill-strong)] text-kin-text",
      ].join(" ")}
    >
      {selected && <IconCheck size={13} strokeWidth={2.5} />}
      {label}
    </button>
  );
}
