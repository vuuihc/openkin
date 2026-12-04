import type { components } from "@ui/api/generated/openapi";
import {
  apiFetch,
  isDisconnected,
  isRecord,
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
export type ProvidersReason = TransportReason;
export type ProvidersError = { reason: ProvidersReason; stale: boolean };

export type ProvidersView = {
  status: ProvidersStatus;
  days: UsageWindowDays;
  providers: ProviderEntry[];
  usage: UsageRow[];
  error?: ProvidersError;
  providerListError?: ProvidersError;
};

export type ProvidersModelOptions = {
  origin: string;
  session?: Session | null;
  token?: string | null;
  fetchImpl?: typeof fetch;
  networkProbe?: NetworkProbe;
  timeoutMs?: number;
  days?: UsageWindowDays;
};

export type ProvidersModel = {
  getState(): ProvidersView;
  load(): Promise<ProvidersView>;
  setWindow(days: UsageWindowDays): Promise<ProvidersView>;
  cancel(): void;
};

export const providersPath = "/api/providers";
export const usageSummaryPath = (days: UsageWindowDays): string => `/api/usage/summary?days=${days}`;
export const isUsageWindow = (days: number): days is UsageWindowDays => days === 7 || days === 30 || days === 90;

const CACHE_STATUSES = new Set(["reported", "unknown", "unsupported", "mixed"]);
const isCount = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const hasStrings = (r: Record<string, unknown>, keys: readonly string[]) =>
  keys.every((k) => typeof r[k] === "string");
const hasCounts = (r: Record<string, unknown>, keys: readonly string[]) =>
  keys.every((k) => isCount(r[k]));

function isProviderEntry(value: unknown): value is ProviderEntry {
  return (
    isRecord(value) &&
    hasStrings(value, ["id", "name", "kind", "base_url", "model"]) &&
    typeof value.stream === "boolean" &&
    typeof value.active === "boolean"
  );
}

function readProviders(raw: unknown): ProviderEntry[] | null {
  if (!isRecord(raw) || !Array.isArray(raw.providers)) return null;
  const providers = raw.providers.filter(isProviderEntry);
  return providers.length === raw.providers.length ? providers : null;
}

function isUsageRow(value: unknown): value is UsageRow {
  return (
    isRecord(value) &&
    hasStrings(value, ["date", "agent", "cache_status"]) &&
    CACHE_STATUSES.has(value.cache_status as string) &&
    hasCounts(value, [
      "tasks",
      "tokens_in",
      "tokens_out",
      "request_count",
      "reasoning_output_tokens",
      "cache_read_tokens",
      "cache_write_tokens",
      "cache_eligible_input_tokens",
    ]) &&
    (value.cost_usd === null || isCount(value.cost_usd)) &&
    (value.cache_hit_rate === null || isCount(value.cache_hit_rate)) &&
    (value.cache_coverage === null || isCount(value.cache_coverage))
  );
}

function readUsage(raw: unknown): UsageRow[] | null {
  if (!Array.isArray(raw)) return null;
  const rows = raw.filter(isUsageRow);
  return rows.length === raw.length ? rows : null;
}

function failureReason(
  providers: TransportResult<unknown>,
  usage: TransportResult<unknown>,
): ProvidersReason {
  const reasons = [providers, usage]
    .filter((r): r is Extract<TransportResult<unknown>, { ok: false }> => !r.ok)
    .map((r) => r.reason);
  return (["expired", "rejected", "offline"] as const).find((k) => reasons.includes(k)) ?? "unreachable";
}

export function createProvidersModel(options: ProvidersModelOptions): ProvidersModel {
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

  const commit = (next: ProvidersView): ProvidersView => {
    state = next;
    lastSettled = state.status;
    lastSettledDays = state.days;
    return state;
  };

  async function load(days: UsageWindowDays = state.days): Promise<ProvidersView> {
    const flowId = ++flow;
    const controller = new AbortController();
    inFlight = controller;
    const hadData = state.providers.length > 0 || state.usage.length > 0;
    state = { ...state, status: "loading", days };

    const req = {
      session: options.session,
      token: options.token,
      fetchImpl: options.fetchImpl,
      networkProbe: options.networkProbe,
      timeoutMs: options.timeoutMs,
      signal: controller.signal,
    };
    const [providersRead, usageRead] = await Promise.all([
      apiFetch<unknown>(options.origin, providersPath, req),
      apiFetch<unknown>(options.origin, usageSummaryPath(days), req),
    ]);
    if (flowId !== flow) return state;
    inFlight = null;

    if (!providersRead.ok || !usageRead.ok) {
      const reason = failureReason(providersRead, usageRead);
      const expired = reason === "expired";
      if (!expired && usageRead.ok && !providersRead.ok) {
        const usage = readUsage(usageRead.data);
        if (usage !== null) {
          return commit({
            status: "ready",
            days,
            providers: state.providers,
            usage,
            providerListError: { reason: providersRead.reason, stale: state.providers.length > 0 },
          });
        }
      }
      return commit({
        ...state,
        status: isDisconnected(reason) ? "offline" : "failed",
        days: hadData ? lastSettledDays : state.days,
        providers: expired ? [] : state.providers,
        usage: expired ? [] : state.usage,
        error: { reason, stale: hadData && !expired },
        providerListError: undefined,
      });
    }

    const providers = readProviders(providersRead.data);
    const usage = readUsage(usageRead.data);
    if (providers === null || usage === null) {
      return commit({
        ...state,
        status: "failed",
        days: hadData ? lastSettledDays : state.days,
        error: { reason: "rejected", stale: hadData },
        providerListError: undefined,
      });
    }
    return commit({
      status: providers.length === 0 && usage.length === 0 ? "empty" : "ready",
      days,
      providers,
      usage,
    });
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
