import type { components } from "@ui/api/generated/openapi";
import {
  apiFetch,
  isDisconnected,
  type NetworkProbe,
  type TransportReason,
  type TransportResult,
} from "../api/transport";
import type { Session } from "../auth/tokenStore";

export type ProviderEntry = components["schemas"]["ProviderEntry"];
export type UsageRow = components["schemas"]["UsageRow"];

export type UsageWindowDays = 7 | 30 | 90;

export const USAGE_WINDOWS: readonly UsageWindowDays[] = [7, 30, 90];
export const DEFAULT_USAGE_DAYS: UsageWindowDays = 30;

export type ProvidersStatus = "loading" | "ready" | "empty" | "failed" | "offline";

/** The transport's reason codes, reused so one vocabulary reaches the screen. */
export type ProvidersReason = TransportReason;

export type ProvidersError = {
  reason: ProvidersReason;
  /** The rows on screen are the last good read, not this one. */
  stale: boolean;
};

export type ProvidersView = {
  status: ProvidersStatus;
  /** The 7/30/90 window this read used; session memory only, no storage key. */
  days: UsageWindowDays;
  providers: ProviderEntry[];
  /** The window's rows exactly as the node returned them. */
  usage: UsageRow[];
  error?: ProvidersError;
  providerListError?: ProvidersError;
};

export type ProvidersModelOptions = {
  /** The paired node's or signed-in Hub's origin, from the stored session. */
  origin: string;
  /** The stored session; a Hub session sends its cookie instead of a token. */
  session?: Session | null;
  token?: string | null;
  /** Tests inject a recording fetch; production uses the platform fetch. */
  fetchImpl?: typeof fetch;
  /** Tests inject the phone's connectivity; production uses expo-network. */
  networkProbe?: NetworkProbe;
  /** Overrides the transport's default bound (AGENTS.md §13). */
  timeoutMs?: number;
  days?: UsageWindowDays;
};

export type ProvidersModel = {
  getState(): ProvidersView;
  /** Read providers and the current window, bounded by the transport timeout. */
  load(): Promise<ProvidersView>;
  /** Switch the 7/30/90 window and read it; the choice stays in memory. */
  setWindow(days: UsageWindowDays): Promise<ProvidersView>;
  /** Drop the in-flight read, e.g. the sheet closed (AGENTS.md §11). */
  cancel(): void;
};

/** Mirrors `listProviders` in `ui/src/api/client.ts`; that module exports no path builder. */
export const providersPath = "/api/providers";

/** Mirrors `getUsageSummary` in `ui/src/api/client.ts` (`?days=`). */
export function usageSummaryPath(days: UsageWindowDays): string {
  return `/api/usage/summary?days=${days}`;
}

export function isUsageWindow(days: number): days is UsageWindowDays {
  return days === 7 || days === 30 || days === 90;
}

const CACHE_STATUSES = new Set(["reported", "unknown", "unsupported", "mixed"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isProviderEntry(value: unknown): value is ProviderEntry {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.name === "string" &&
    typeof value.kind === "string" &&
    typeof value.base_url === "string" &&
    typeof value.model === "string" &&
    typeof value.stream === "boolean" &&
    typeof value.active === "boolean"
  );
}

/** `{active_id, providers}` from the node; null means the shape is unusable. */
function readProviders(raw: unknown): ProviderEntry[] | null {
  if (!isRecord(raw) || !Array.isArray(raw.providers)) return null;
  const values: unknown[] = raw.providers;
  const providers = values.filter(isProviderEntry);
  return providers.length === values.length ? providers : null;
}

function isUsageRow(value: unknown): value is UsageRow {
  return (
    isRecord(value) &&
    typeof value.date === "string" &&
    typeof value.agent === "string" &&
    isCount(value.tasks) &&
    isCount(value.tokens_in) &&
    isCount(value.tokens_out) &&
    isCount(value.request_count) &&
    isCount(value.reasoning_output_tokens) &&
    isCount(value.cache_read_tokens) &&
    isCount(value.cache_write_tokens) &&
    isCount(value.cache_eligible_input_tokens) &&
    typeof value.cache_status === "string" &&
    CACHE_STATUSES.has(value.cache_status) &&
    (value.cost_usd === null || isCount(value.cost_usd)) &&
    (value.cache_hit_rate === null || isCount(value.cache_hit_rate)) &&
    (value.cache_coverage === null || isCount(value.cache_coverage))
  );
}

/** The summary endpoint's `UsageRow[]`; null means the shape is unusable. */
function readUsage(raw: unknown): UsageRow[] | null {
  if (!Array.isArray(raw)) return null;
  const values: unknown[] = raw;
  const rows = values.filter(isUsageRow);
  return rows.length === values.length ? rows : null;
}

function failureReason(
  providers: TransportResult<unknown>,
  usage: TransportResult<unknown>,
): ProvidersReason {
  const reasons = [providers, usage]
    .filter(
      (result): result is Extract<TransportResult<unknown>, { ok: false }> =>
        !result.ok,
    )
    .map((result) => result.reason);
  if (reasons.includes("expired")) return "expired";
  if (reasons.includes("rejected")) return "rejected";
  if (reasons.includes("offline")) return "offline";
  return "unreachable";
}

export function createProvidersModel(options: ProvidersModelOptions): ProvidersModel {
  const origin = options.origin;
  let state: ProvidersView = {
    status: "loading",
    days: options.days ?? DEFAULT_USAGE_DAYS,
    providers: [],
    usage: [],
  };
  let flow = 0;
  let inFlight: AbortController | null = null;
  let lastSettled: ProvidersStatus = "loading";
  let lastSettledDays: UsageWindowDays = state.days;

  async function load(days: UsageWindowDays = state.days): Promise<ProvidersView> {
    const flowId = ++flow;
    const controller = new AbortController();
    inFlight = controller;

    const hadData = state.providers.length > 0 || state.usage.length > 0;
    state = { ...state, status: "loading", days };

    const request = {
      session: options.session,
      token: options.token,
      fetchImpl: options.fetchImpl,
      networkProbe: options.networkProbe,
      timeoutMs: options.timeoutMs,
      signal: controller.signal,
    };
    const [providersRead, usageRead] = await Promise.all([
      apiFetch<unknown>(origin, providersPath, request),
      apiFetch<unknown>(origin, usageSummaryPath(days), request),
    ]);

    if (flowId !== flow) return state;
    inFlight = null;

    if (!providersRead.ok || !usageRead.ok) {
      const reason = failureReason(providersRead, usageRead);
      const expired = reason === "expired";
      if (!expired && usageRead.ok && !providersRead.ok) {
        const usage = readUsage(usageRead.data);
        if (usage !== null) {
          state = {
            status: "ready",
            days,
            providers: state.providers,
            usage,
            providerListError: {
              reason: providersRead.reason,
              stale: state.providers.length > 0,
            },
          };
          lastSettled = state.status;
          lastSettledDays = state.days;
          return state;
        }
      }
      state = {
        ...state,
        status: isDisconnected(reason) ? "offline" : "failed",
        days: hadData ? lastSettledDays : state.days,
        providers: expired ? [] : state.providers,
        usage: expired ? [] : state.usage,
        error: { reason, stale: hadData && !expired },
        // A block-level notice never outlives a whole-sheet failure.
        providerListError: undefined,
      };
      lastSettled = state.status;
      lastSettledDays = state.days;
      return state;
    }

    const providers = readProviders(providersRead.data);
    const usage = readUsage(usageRead.data);
    if (providers === null || usage === null) {
      state = {
        ...state,
        status: "failed",
        days: hadData ? lastSettledDays : state.days,
        error: { reason: "rejected", stale: hadData },
        providerListError: undefined,
      };
      lastSettled = state.status;
      lastSettledDays = state.days;
      return state;
    }

    state = {
      status: providers.length === 0 && usage.length === 0 ? "empty" : "ready",
      days,
      providers,
      usage,
    };
    lastSettled = state.status;
    lastSettledDays = state.days;
    return state;
  }

  return {
    getState: () => state,
    load: () => load(),
    setWindow: (days) => (isUsageWindow(days) ? load(days) : load()),
    cancel: () => {
      flow += 1;
      inFlight?.abort();
      inFlight = null;
      state = { ...state, status: lastSettled, days: lastSettledDays };
    },
  };
}
