import { type KeyboardEvent, type ReactNode, useEffect, useRef } from "react";
import { useCoarsePointer } from "../../hooks/useMediaQuery";
import { useT } from "../../i18n/react";
import { MobileCard, MobileRow } from "../mobile/MobileList";
import { MobileChevron } from "../mobile/MobileHeader";
import Button from "../ui/Button";

export type SettingsTabId =
  "general" | "agents" | "operations" | "providers" | "advanced";

export type SettingsTabItem = {
  id: SettingsTabId;
  label: string;
  description: string;
  summary?: string;
};

function classes(...values: Array<string | false | null | undefined>) {
  return values.filter(Boolean).join(" ");
}

export function nextSettingsTabId(
  tabs: readonly SettingsTabItem[],
  activeId: SettingsTabId,
  key: string,
): SettingsTabId {
  const current = Math.max(
    0,
    tabs.findIndex((tab) => tab.id === activeId),
  );
  if (key === "Home") return tabs[0]?.id ?? activeId;
  if (key === "End") return tabs[tabs.length - 1]?.id ?? activeId;
  if (key !== "ArrowRight" && key !== "ArrowDown" && key !== "ArrowLeft" && key !== "ArrowUp") {
    return activeId;
  }
  const direction = key === "ArrowRight" || key === "ArrowDown" ? 1 : -1;
  const next = (current + direction + tabs.length) % tabs.length;
  return tabs[next]?.id ?? activeId;
}

export function offscreenEdges(
  scrollLeft: number,
  clientWidth: number,
  scrollWidth: number,
): { start: boolean; end: boolean } {
  return {
    start: scrollLeft > 1,
    end: scrollLeft + clientWidth < scrollWidth - 1,
  };
}

export function settingsTabFromSearch(search: string): SettingsTabId {
  const params = new URLSearchParams(search);
  const tab = params.get("tab");
  if (
    tab === "general" ||
    tab === "agents" ||
    tab === "operations" ||
    tab === "providers" ||
    tab === "advanced"
  ) {
    return tab;
  }
  return "general";
}

export function SettingsLayout({
  title,
  subtitle,
  tabs,
  activeTab,
  onTabChange,
  children,
}: {
  title: string;
  subtitle?: string;
  tabs: readonly SettingsTabItem[];
  activeTab: SettingsTabId;
  onTabChange: (tab: SettingsTabId) => void;
  children: ReactNode;
}) {
  const tr = useT();
  const coarse = useCoarsePointer();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const tabRefs = useRef<Partial<Record<SettingsTabId, HTMLButtonElement | null>>>({});
  const backRef = useRef<HTMLButtonElement | null>(null);

  const prevTab = useRef<SettingsTabId | null>(null);
  const focusPanelRef = useRef(false);
  useEffect(() => {
    const tab = tabRefs.current[activeTab];
    tab?.scrollIntoView({ inline: "nearest", block: "nearest" });
    const changed = prevTab.current !== null && prevTab.current !== activeTab;
    prevTab.current = activeTab;
    const focusPanel = focusPanelRef.current;
    focusPanelRef.current = false;
    if (changed && focusPanel) {
      const panel = document.getElementById(`settings-panel-${activeTab}`);
      const first = panel?.querySelector<HTMLElement>(
        'button:not([disabled]), input, select, textarea, [tabindex]:not([tabindex="-1"])',
      );
      (first ?? panel)?.focus({ preventScroll: true });
    } else if (changed && document.activeElement === document.body) {
      const target = activeTab === "operations" ? backRef.current : tab;
      target?.focus({ preventScroll: true });
    }
  }, [activeTab]);

  const selectTab = (id: SettingsTabId, options?: { focus?: "panel" }) => {
    focusPanelRef.current = options?.focus === "panel";
    onTabChange(id);
    scrollRef.current?.scrollTo({ top: 0 });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const next = nextSettingsTabId(tabs, activeTab, event.key);
    if (next === activeTab) return;
    event.preventDefault();
    onTabChange(next);
    window.requestAnimationFrame(() =>
      (next === "operations" ? backRef.current : tabRefs.current[next])?.focus(),
    );
  };

  const operations = activeTab === "operations";

  return (
    <div
      ref={scrollRef}
      className="flex-1 overflow-y-auto overflow-x-hidden kin-scroll phone-footer-clearance phone-approval-clearance"
    >
      <div
        className={classes(
          "mx-auto w-full px-4 py-6 sm:px-6 sm:py-8 md:py-7",
          operations ? "max-w-page-wide md:px-6" : "max-w-page md:px-10",
        )}
      >
        {/* A Mac gets the shell's two-column shape: the section list is a fixed
            224px column and the form is a 620px reading column beside it. A
            phone keeps the directory-then-page shape below `md`. */}
        <div
          className={classes("flex flex-col gap-5", operations ? null : "md:flex-row md:gap-10")}
        >
          <div className={classes(operations ? "hidden" : "md:w-56 md:shrink-0")}>
            <div className="space-y-1">
              {/* The shell's header already names this screen on the phone, and the
                  prototype gives every phone screen one nav bar — so the section
                  list starts where the h1 was, not 30px lower. */}
              <h1 className="hidden text-hero font-bold tracking-tight md:block">{title}</h1>
              {subtitle ? (
                <p className="text-strong leading-5 text-kin-secondary">{subtitle}</p>
              ) : null}
            </div>
            <div
              role="tablist"
              aria-label={title}
              aria-orientation="vertical"
              onKeyDown={onKeyDown}
              className="hidden md:mt-6 md:flex md:flex-col md:gap-1"
            >
              {tabs.map((tab) => {
                const selected = tab.id === activeTab;
                return (
                  <button
                    key={tab.id}
                    id={`settings-tab-${tab.id}`}
                    ref={(node) => {
                      tabRefs.current[tab.id] = node;
                    }}
                    type="button"
                    // eslint-disable-next-line kin/no-raw-overlay-role -- the settings tab strip owns its own roving focus and panels
                    role="tab"
                    aria-selected={selected}
                    aria-controls={`settings-panel-${tab.id}`}
                    aria-label={tab.label}
                    tabIndex={selected ? 0 : -1}
                    title={tab.description}
                    onClick={() => onTabChange(tab.id)}
                    className={classes(
                      "min-h-11 w-full shrink-0 rounded-lg px-3 py-2 text-left text-strong font-medium outline-none transition",
                      coarse ? null : "sm:min-h-10",
                      "focus-visible:ring-2 focus-visible:ring-kin-focus-ring",
                      selected
                        ? "bg-kin-blue text-kin-on-brand"
                        : "text-kin-secondary hover:bg-[var(--kin-fill)] hover:text-kin-text",
                    )}
                  >
                    <span className="block truncate">{tab.label}</span>
                    {/* The value in effect under the section it belongs to —
                        one list, not a second index (TASTE 1). On the selected
                        blue tab it keeps the on-brand ink rather than
                        switching to a muted grey that would fight the fill. */}
                    {tab.summary ? (
                      <span
                        className={classes(
                          "mt-0.5 block truncate text-caption font-normal",
                          selected ? "text-kin-on-brand" : "text-kin-muted",
                        )}
                      >
                        {tab.summary}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>
          <div
            className={classes(
              "flex min-w-0 flex-1 flex-col gap-5",
              operations ? null : "md:max-w-[620px]",
            )}
          >
            {/* A phone does not get a section column: the first screen keeps
                General, and the rest is a list under it — the iOS settings
                shape, where the home screen is a directory and each entry is a
                page with a back row. */}
            {activeTab !== "general" && (
              <Button
                ref={backRef}
                variant="quiet"
                aria-label={title}
                onClick={() => selectTab("general")}
                className={classes("-mt-2 self-start text-body", operations ? null : "md:hidden")}
              >
                <span className="inline-flex items-center gap-1">
                  <MobileChevron />
                  <span>{title}</span>
                </span>
              </Button>
            )}
            {children}
            {activeTab === "general" && (
              <div className="md:hidden">
                <div className="px-1 pb-1.5 text-strong font-medium text-kin-muted">
                  {tr("settings.moreSections")}
                </div>
                <MobileCard>
                  {tabs
                    .filter((tab) => tab.id !== "general")
                    .map((tab) => (
                      <MobileRow
                        key={tab.id}
                        onClick={() => selectTab(tab.id, { focus: "panel" })}
                        title={tab.label}
                        detail={tab.description}
                        trailing={
                          tab.summary ? (
                            <span className="max-w-[9rem] truncate">{tab.summary}</span>
                          ) : undefined
                        }
                        chevron
                      />
                    ))}
                </MobileCard>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export function SettingsTabPanel({
  id,
  active,
  children,
}: {
  id: SettingsTabId;
  active: boolean;
  children: ReactNode;
}) {
  return (
    <div
      id={`settings-panel-${id}`}
      role="tabpanel"
      hidden={!active}
      tabIndex={0}
      aria-labelledby={`settings-tab-${id}`}
      className="space-y-5 outline-none"
    >
      {children}
    </div>
  );
}

export function SettingsSection({
  title,
  description,
  action,
  titleId,
  descriptionId,
  children,
}: {
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  titleId?: string;
  /** Id the description carries, for the same reason with `aria-describedby`. */
  descriptionId?: string;
  children: ReactNode;
}) {
  return (
    <section className="rounded-xl bg-kin-elevated/60 p-4 space-y-4 max-md:kin-card max-md:rounded-2xl max-md:bg-kin-panel">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-1">
          <h2
            id={titleId}
            className="text-caption font-semibold uppercase tracking-label text-kin-muted max-md:text-subtitle max-md:font-semibold max-md:normal-case max-md:tracking-normal max-md:text-kin-text"
          >
            {title}
          </h2>
          {description ? (
            <p id={descriptionId} className="text-body leading-prose text-kin-secondary">
              {description}
            </p>
          ) : null}
        </div>
        {action ? <div className="shrink-0">{action}</div> : null}
      </div>
      {children}
    </section>
  );
}

export function SettingsRow({
  label,
  description,
  labelId,
  descriptionId,
  children,
}: {
  label: string;
  description?: ReactNode;
  labelId?: string;
  /** Id the field points at with `aria-describedby`, for the same reason. */
  descriptionId?: string;
  children: ReactNode;
}) {
  return (
    <div className="grid gap-2 border-t border-[var(--kin-hairline)] pt-4 sm:grid-cols-[minmax(0,0.9fr)_minmax(0,1.4fr)] sm:gap-4">
      <div className="space-y-1">
        <div id={labelId} className="text-body leading-4 font-medium text-kin-secondary">
          {label}
        </div>
        {description ? (
          <div id={descriptionId} className="text-caption leading-prose text-kin-muted">
            {description}
          </div>
        ) : null}
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

const STATUS_PILL_TONE = {
  success: "bg-kin-green/15 text-kin-green-ink",
  warning: "bg-kin-orange/15 text-kin-orange-ink",
  danger: "bg-kin-red/15 text-kin-red-ink",
  info: "bg-kin-blue/15 text-kin-blue-ink",
  neutral: "bg-[var(--kin-fill)] text-kin-muted",
} as const;

export function StatusPill({
  tone = "neutral",
  children,
}: {
  tone?: keyof typeof STATUS_PILL_TONE;
  children: ReactNode;
}) {
  return (
    <span
      className={classes(
        "inline-flex shrink-0 items-center rounded-full px-2 py-1 text-micro font-semibold uppercase tracking-label",
        STATUS_PILL_TONE[tone],
      )}
    >
      {children}
    </span>
  );
}
