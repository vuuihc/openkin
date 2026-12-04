import { useId, useState } from "react";
import { formatCost, type TaskUsage } from "../../api/client";
import { useT } from "../../i18n/react";
import {
  cacheCoverageLabel,
  cacheRateLabel,
  cacheState,
  contextFill,
  costSourceLabelKey,
  formatTokenCount,
  primaryCostSource,
  type ContextFill,
} from "../../lib/usage";
import Sheet from "../mobile/Sheet";
import Button from "../ui/Button";

const CACHE_STATUS_KEY: Record<string, string> = {
  unsupported: "usage.cacheUnsupported",
  unknown: "usage.cacheUnknown",
  mixed: "usage.cacheMixed",
};

const FILL_META: Record<ContextFill["level"], { bar: string; ink: string; hintKey?: string }> = {
  full: { bar: "bg-kin-red", ink: "text-kin-red-ink", hintKey: "usage.contextFull" },
  warn: { bar: "bg-kin-orange", ink: "text-kin-orange-ink", hintKey: "usage.contextNearFull" },
  ok: { bar: "bg-kin-blue", ink: "text-kin-secondary" },
};

type Props = {
  usage: TaskUsage | null;
  loading: boolean;
  variant?: "strip" | "card" | "phone";
  className?: string;
};

export default function TaskUsageSummary({ usage, loading, variant = "strip", className }: Props) {
  const tr = useT();
  const [open, setOpen] = useState(false);
  const detailsID = useId();
  const isCard = variant === "card";
  const isPhone = variant === "phone";

  if (loading) {
    if (isCard) {
      return (
        <div
          className={["rounded-xl bg-kin-elevated p-3", className ?? ""].join(" ")}
          aria-label={tr("usage.loading")}
        >
          <div className="h-4 w-20 animate-pulse rounded bg-[var(--kin-fill)]" />
          <div className="mt-3 grid grid-cols-2 gap-2">
            <div className="h-12 animate-pulse rounded-lg bg-[var(--kin-fill)]" />
            <div className="h-12 animate-pulse rounded-lg bg-[var(--kin-fill)]" />
          </div>
        </div>
      );
    }
    return (
      <div
        className={["mx-auto max-w-conversation px-4 sm:px-7 pt-2", className ?? ""].join(" ")}
        aria-label={tr("usage.loading")}
      >
        <div className="h-8 animate-pulse rounded-lg bg-[var(--kin-fill)]" />
      </div>
    );
  }
  if (!usage) return null;

  const state = cacheState(usage.cache_status, usage.cache_hit_rate ?? null);
  const coverage = cacheCoverageLabel(usage.cache_coverage);
  const cacheTokensKnown = state === "reported" || state === "mixed";
  const statusText = CACHE_STATUS_KEY[state]
    ? tr(CACHE_STATUS_KEY[state])
    : coverage
      ? tr("usage.coverage", { coverage })
      : tr("usage.cacheReported");

  const totalTokens = formatTokenCount(usage.tokens_in + usage.tokens_out);
  const spend = formatCost(usage.cost_usd);
  const cacheHit = cacheRateLabel(state, usage.cache_hit_rate ?? null);
  const costSource = primaryCostSource(usage.cost_source_subtotals);
  const costLabelKey = costSourceLabelKey(costSource);
  const costBadge =
    costLabelKey && usage.cost_usd != null
      ? {
          label:
            costLabelKey === "costEstimated" ? tr("usage.costEstimated") : tr("usage.costProvider"),
          title:
            costSource === "price_table"
              ? tr("usage.costEstimatedHint")
              : tr("usage.costProviderHint"),
        }
      : null;

  const toggleText = open ? tr("usage.hideDetails") : tr("usage.showDetails");
  const disclosureName = [
    tr("usage.taskSummary"),
    totalTokens,
    usage.cost_usd != null ? spend : null,
    costBadge ? `(${costBadge.label})` : null,
    cacheHit && cacheHit !== "—"
      ? `${tr("usage.cacheHitRate")}${tr("common.labelSeparator")}${cacheHit}`
      : null,
    toggleText,
  ]
    .filter(Boolean)
    .join(" ");

  const metrics = [
    { label: tr("usage.tokens"), value: totalTokens },
    {
      label: tr("usage.spend"),
      value: costBadge ? `${spend} (${costBadge.label})` : spend,
      title: costBadge?.title,
    },
    {
      label: tr("usage.inputOutput"),
      value: `${formatTokenCount(usage.tokens_in)} / ${formatTokenCount(usage.tokens_out)}`,
    },
    { label: tr("usage.cacheHitRate"), value: cacheHit },
  ];

  const detailItems = [
    {
      label: tr("usage.cacheRead"),
      value: cacheTokensKnown ? formatTokenCount(usage.cache_read_tokens) : "—",
    },
    {
      label: tr("usage.cacheWrite"),
      value: cacheTokensKnown ? formatTokenCount(usage.cache_write_tokens) : "—",
    },
    { label: tr("usage.reasoningOutput"), value: formatTokenCount(usage.reasoning_output_tokens) },
    { label: tr("usage.requests"), value: String(usage.request_count) },
  ];

  const details = (
    <div className="space-y-2.5">
      <ContextMeter fill={contextFill(usage.context, usage.context_window)} dense={isCard} />
      <dl className="grid grid-cols-2 gap-1.5">
        {metrics.map((m) => (
          <Metric key={m.label} label={m.label} value={m.value} title={m.title} dense={isCard} />
        ))}
      </dl>
      <p className="text-caption leading-ui text-kin-muted" role="status">
        {statusText}
      </p>
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-caption">
        {detailItems.map((d) => (
          <Detail key={d.label} label={d.label} value={d.value} />
        ))}
      </dl>
    </div>
  );

  const spendAndBadge = (badgeMargin: string) => (
    <>
      {usage.cost_usd != null ? (
        <>
          <span className="text-kin-muted"> · </span>
          <span>{spend}</span>
        </>
      ) : null}
      {costBadge ? (
        <span
          className={`${badgeMargin} text-micro font-semibold uppercase tracking-label text-kin-muted`}
          title={costBadge.title}
        >
          ({costBadge.label})
        </span>
      ) : null}
    </>
  );

  if (isCard) {
    return (
      <section
        className={["rounded-xl bg-kin-elevated overflow-hidden", className ?? ""].join(" ")}
        aria-label={tr("usage.taskSummary")}
      >
        <div className="flex items-center justify-between gap-2 px-3 py-2 border-b border-[var(--kin-hairline)]">
          <div className="min-w-0">
            <div className="text-caption font-semibold uppercase tracking-label text-kin-muted">
              {tr("usage.taskSummary")}
            </div>
            <div className="mt-0.5 truncate text-body tabular-nums text-kin-secondary">
              <span className="font-medium text-kin-text">{totalTokens}</span>
              {/* An unknown cost is left out rather than drawn as an em dash:
                  "6.4k · —" reads as a broken value, and the details grid
                  below is where "unknown" belongs. */}
              {spendAndBadge("ml-1")}
            </div>
          </div>
          <Button
            variant="default"
            aria-expanded={open}
            aria-controls={detailsID}
            onClick={() => setOpen((v) => !v)}
            className="shrink-0 rounded-md bg-transparent px-1.5 py-1 text-caption font-medium text-kin-muted hover:bg-[var(--kin-fill)] hover:text-kin-secondary"
          >
            {open ? tr("usage.hideDetails") : tr("usage.showDetails")}
          </Button>
        </div>
        <div className="px-3 py-2.5">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-caption tabular-nums text-kin-secondary">
            {cacheHit && cacheHit !== "—" ? (
              <span>
                {tr("usage.cacheHitRate")}
                {tr("common.labelSeparator")}
                <span className="font-medium text-kin-text">{cacheHit}</span>
              </span>
            ) : (
              <span className="text-kin-muted">{statusText}</span>
            )}
          </div>
          {open && (
            <div id={detailsID} className="mt-2.5 pt-2.5 border-t border-[var(--kin-hairline)]">
              {details}
            </div>
          )}
        </div>
      </section>
    );
  }

  if (isPhone) {
    const total = formatTokenCount(usage.tokens_in + usage.tokens_out);
    return (
      <>
        <Button
          variant="default"
          onClick={() => setOpen(true)}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-label={`${tr("usage.taskSummary")}${tr("common.labelSeparator")}${total}`}
          title={tr("usage.openPhone")}
          className={[
            "flex h-11 min-w-11 flex-none items-center justify-center rounded-lg px-2 py-0 text-caption font-medium tabular-nums",
            open ? "bg-[var(--kin-fill-strong)] text-kin-text" : "bg-transparent text-kin-muted",
            "hover:brightness-100",
          ].join(" ")}
        >
          {/* The unit is part of the face, not a tooltip: a thumb has no
              hover, and a bare total reads as a mystery button. It comes from
              the catalogue so zh says "Token" and en "Tokens"; the accessible
              name above still spells the field and the total (TASTE 18). */}
          <span className="whitespace-nowrap">
            {total} {tr("usage.tokens")}
          </span>
        </Button>
        {/* The composer footer draws this variant at every width below the
            1600px side rail, so above `md` it has to stop being the phone's
            bottom sheet: without `dialog` the layer stays `md:hidden` and the
            breakpoint effect closes it inside the opening commit. `dialog`
            keeps the bottom sheet on a phone, centres it at 768–1599, and
            skips that auto-close. The grip stays: a touch tablet can still
            pull it down. */}
        <Sheet open={open} onClose={() => setOpen(false)} title={tr("usage.taskSummary")} dialog>
          {details}
        </Sheet>
      </>
    );
  }

  return (
    <section
      className={["mx-auto max-w-conversation px-4 sm:px-7 pt-2", className ?? ""].join(" ")}
      aria-label={tr("usage.taskSummary")}
    >
      <div className="rounded-xl bg-kin-elevated overflow-hidden">
        <Button
          variant="quiet"
          aria-expanded={open}
          aria-controls={detailsID}
          aria-label={disclosureName}
          onClick={() => setOpen((value) => !value)}
          className="flex w-full items-center justify-start gap-2 rounded-xl px-3 py-1.5 text-left [&>span]:w-full [&>span>span]:w-full"
        >
          {/* One child owns the flex line: loose spans would render inline in
              the facade's label span and lose the gap, the truncation and the
              right edge. */}
          <span className="flex w-full min-w-0 items-center gap-2">
            <span className="text-caption font-semibold uppercase tracking-label text-kin-muted shrink-0">
              {tr("usage.taskSummary")}
            </span>
            <span className="flex-1 min-w-0 truncate text-body tabular-nums text-kin-secondary">
              <span className="text-kin-text font-medium">{totalTokens}</span>
              {spendAndBadge("ml-1 align-middle")}
              {cacheHit && cacheHit !== "—" ? (
                <>
                  <span className="text-kin-muted"> · </span>
                  <span>
                    {tr("usage.cacheHitRate")}
                    {tr("common.labelSeparator")}
                    {cacheHit}
                  </span>
                </>
              ) : null}
            </span>
            <span className="shrink-0 text-caption font-medium text-kin-muted">{toggleText}</span>
          </span>
        </Button>

        {open && (
          <div id={detailsID} className="border-t border-[var(--kin-hairline)] px-3 py-3 space-y-3">
            {details}
          </div>
        )}
      </div>
    </section>
  );
}

function ContextMeter({ fill, dense }: { fill: ContextFill | null; dense?: boolean }) {
  const tr = useT();
  if (!fill) return null;
  const { bar: barClass, ink: inkClass, hintKey } = FILL_META[fill.level];
  const hint = hintKey ? tr(hintKey) : null;
  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between gap-2 text-caption tabular-nums">
        <span className="text-micro font-semibold uppercase tracking-label text-kin-muted">
          {tr("usage.context")}
        </span>
        <span className="min-w-0 truncate">
          <span className="font-medium text-kin-text">{formatTokenCount(fill.tokens)}</span>
          <span className="text-kin-muted">
            {" / "}
            {formatTokenCount(fill.window)}
          </span>
          <span className={`ml-1.5 font-semibold ${inkClass}`}>{fill.percent}%</span>
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={tr("usage.context")}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.min(100, fill.percent)}
        aria-valuetext={`${formatTokenCount(fill.tokens)} / ${formatTokenCount(fill.window)}`}
        className={[
          "w-full overflow-hidden rounded-full bg-[var(--kin-fill)]",
          dense ? "h-1" : "h-1.5",
        ].join(" ")}
      >
        <div
          className={`h-full rounded-full ${barClass}`}
          style={{ width: `${fill.ratio * 100}%` }}
        />
      </div>
      {hint && (
        <p className={`text-caption leading-ui ${inkClass}`} role="status">
          {hint}
        </p>
      )}
    </div>
  );
}

function Metric({
  label,
  value,
  title,
  dense,
}: {
  label: string;
  value: string;
  title?: string;
  dense?: boolean;
}) {
  return (
    <div
      className={[
        "min-w-0 rounded-lg bg-[var(--kin-fill)]",
        dense ? "px-2 py-1.5" : "px-2.5 py-2",
      ].join(" ")}
      title={title}
    >
      <dt className="text-micro font-semibold uppercase tracking-label text-kin-muted">{label}</dt>
      <dd
        className={[
          "mt-0.5 truncate font-semibold tabular-nums",
          dense ? "text-strong" : "text-subtitle",
        ].join(" ")}
      >
        {value}
      </dd>
    </div>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-kin-muted">{label}</dt>
      <dd className="mt-0.5 font-semibold tabular-nums">{value}</dd>
    </div>
  );
}
