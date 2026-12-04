import { describe, expect, it, jest } from "@jest/globals";
import { summarizeUsage } from "../../../ui/src/lib/usage";
import {
  createProvidersModel,
  providersPath,
  usageSummaryPath,
  type ProviderEntry,
  type ProvidersModelOptions,
  type UsageRow,
} from "./providersModel";

const ORIGIN = "https://kin.example.com";
const TOKEN = "fixture-token-not-real";

const usageRow = (overrides: Partial<UsageRow> = {}): UsageRow => ({
  date: "2026-11-20",
  agent: "planner",
  tasks: 2,
  tokens_in: 1200,
  tokens_out: 800,
  cost_usd: 0.042,
  request_count: 4,
  reasoning_output_tokens: 0,
  cache_read_tokens: 300,
  cache_write_tokens: 0,
  cache_eligible_input_tokens: 1200,
  cache_hit_rate: 0.25,
  cache_coverage: 1,
  cache_status: "reported",
  ...overrides,
});

const USAGE_ROWS: UsageRow[] = [
  usageRow(),
  usageRow({
    date: "2026-11-21", tasks: 1, tokens_in: 600, tokens_out: 400, cost_usd: 0.018,
    request_count: 2, cache_read_tokens: 0, cache_eligible_input_tokens: 600, cache_hit_rate: 0,
  }),
];

const provider = (id: string, overrides: Partial<ProviderEntry> = {}): ProviderEntry => ({
  id, name: `${id} fixture`, kind: "openai-compatible", base_url: "https://llm.example.com/v1",
  model: "fixture-model", stream: true, active: true, ...overrides,
});

const PROVIDERS: ProviderEntry[] = [
  provider("provider-primary", { name: "Primary fixture", model: "fixture-large", models: [{ id: "fixture-large", tier: "smart", cost_label: "paid" }] }),
  provider("provider-fast", { name: "Fast fixture", model: "fixture-small", stream: false, active: false }),
];
const OTHER_PROVIDER = provider("provider-other", { name: "Other fixture", model: "fixture-other" });

type Call = { url: string; init?: RequestInit };
const response = (status: number, body?: unknown): Response =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => (body === undefined ? "" : JSON.stringify(body)) }) as unknown as Response;

function nodeFetch(options: {
  providers?: unknown;
  usage?: unknown;
  status?: () => number;
  providersStatus?: () => number;
  usageStatus?: () => number;
  calls?: Call[];
}) {
  return jest.fn(async (url: string, init?: RequestInit) => {
    options.calls?.push({ url, init });
    const isProv = url.includes("/api/providers");
    const status = (isProv ? options.providersStatus : options.usageStatus)?.() ?? options.status?.() ?? 200;
    return status === 200 ? response(200, isProv ? options.providers : options.usage) : response(status, { error: "fixture" });
  });
}

const modelWith = (impl: unknown, overrides: Partial<ProvidersModelOptions> = {}) =>
  createProvidersModel({ origin: ORIGIN, token: TOKEN, fetchImpl: impl as typeof fetch, ...overrides });

describe("KIN-MOBILE-001 R6 provider/usage core", () => {
  it("KIN-MOBILE-001 R6: loads providers and usage via GET and matches shared formatter", async () => {
    const calls: Call[] = [];
    const model = modelWith(nodeFetch({ providers: { active_id: "provider-primary", providers: PROVIDERS }, usage: USAGE_ROWS, calls }));

    const view = await model.load();
    expect(view).toMatchObject({ status: "ready", days: 30, providers: PROVIDERS, usage: USAGE_ROWS });
    expect(view.error).toBeUndefined();
    expect(calls.map((c) => c.url)).toEqual([`${ORIGIN}${providersPath}`, `${ORIGIN}${usageSummaryPath(30)}`]);
    for (const c of calls) {
      expect(c.init?.method ?? "GET").toBe("GET");
      expect(c.init?.body).toBeUndefined();
    }

    const shared = summarizeUsage(view.usage);
    expect(shared).toEqual(summarizeUsage(USAGE_ROWS));
    expect(shared.cost).toBeCloseTo(0.06, 10);
    expect(shared).toMatchObject({ tokens: 3000, tasks: 3, requests: 6, empty: false });
  });

  it("KIN-MOBILE-001 R6: switches 7/30/90 windows and reads empty device as empty", async () => {
    const calls: Call[] = [];
    const byDays: Record<number, UsageRow[]> = {
      7: [USAGE_ROWS[1]], 30: USAGE_ROWS, 90: [...USAGE_ROWS, usageRow({ date: "2026-11-01", cost_usd: 0.03 })],
    };
    const model = modelWith(jest.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url.includes("/api/providers")) return response(200, { active_id: "provider-primary", providers: PROVIDERS });
      return response(200, byDays[Number(new URL(url).searchParams.get("days"))]);
    }));

    await model.load();
    expect((await model.setWindow(7)).usage).toHaveLength(1);
    expect((await model.setWindow(90)).usage).toHaveLength(3);
    expect(model.getState().days).toBe(90);
    expect(calls.some((c) => c.url.endsWith("/api/usage/summary?days=7"))).toBe(true);
    expect(calls.some((c) => c.url.endsWith("/api/usage/summary?days=90"))).toBe(true);

    const empty = await modelWith(nodeFetch({ providers: { active_id: "", providers: [] }, usage: [] })).load();
    expect(empty).toMatchObject({ status: "empty", providers: [], usage: [] });
    expect(summarizeUsage(empty.usage).empty).toBe(true);
  });

  it("KIN-MOBILE-001 R6: failed refresh or failed/unreadable window switch preserves settled rows and window", async () => {
    let status = 200;
    const m1 = modelWith(nodeFetch({ providers: { active_id: "provider-primary", providers: PROVIDERS }, usage: USAGE_ROWS, status: () => status }));
    expect((await m1.load()).status).toBe("ready");
    status = 403;
    expect(await m1.load()).toMatchObject({
      status: "failed", error: { reason: "rejected", stale: true }, providers: PROVIDERS, usage: USAGE_ROWS,
    });

    for (const badReply of [response(403, { error: "fixture" }), response(200, [{ date: 1 }])]) {
      const m2 = modelWith(jest.fn(async (url: string) => {
        if (new URL(url).searchParams.get("days") === "90") return badReply;
        return url.includes("/api/providers") ? response(200, { active_id: "provider-primary", providers: PROVIDERS }) : response(200, USAGE_ROWS);
      }));
      await m2.load();
      expect(await m2.setWindow(90)).toMatchObject({
        status: "failed", error: { reason: "rejected", stale: true }, days: 30, usage: USAGE_ROWS,
      });
      m2.cancel();
      expect(m2.getState()).toMatchObject({ days: 30, usage: USAGE_ROWS });
    }
  });

  it("KIN-MOBILE-001 R6: 401 expires without retry, clears prior data, and rejects coerced cache rate", async () => {
    const calls: Call[] = [];
    const m1 = modelWith(nodeFetch({ status: () => 401, calls }));
    expect(await m1.load()).toMatchObject({ status: "failed", error: { reason: "expired", stale: false } });
    expect(calls).toHaveLength(2);

    let status = 200;
    const m2 = modelWith(nodeFetch({ providers: { active_id: "provider-primary", providers: PROVIDERS }, usage: USAGE_ROWS, status: () => status }));
    await m2.load();
    status = 401;
    expect(await m2.load()).toMatchObject({
      status: "failed", error: { reason: "expired", stale: false }, providers: [], usage: [],
    });
    expect(m2.getState()).toMatchObject({ providers: [], usage: [] });

    const badRate = await modelWith(nodeFetch({
      providers: { active_id: "", providers: PROVIDERS }, usage: [{ ...USAGE_ROWS[0], cache_hit_rate: "0.25" }],
    })).load();
    expect(badRate).toMatchObject({ status: "failed", error: { reason: "rejected", stale: false }, usage: [] });
  });

  it("KIN-MOBILE-001 R6: unreachable, device-offline, and timed-out reads report offline", async () => {
    const netFail = jest.fn(async () => { throw new TypeError("Network request failed"); });
    expect(await modelWith(netFail).load()).toMatchObject({
      status: "offline", error: { reason: "unreachable", stale: false }, providers: [], usage: [],
    });
    expect(await modelWith(netFail, { networkProbe: async () => ({ isConnected: false }) }).load()).toMatchObject({
      status: "offline", error: { reason: "offline", stale: false },
    });

    const hanging = jest.fn((_u: string, init?: RequestInit) =>
      new Promise<Response>((_r, reject) => { init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))); }),
    );
    expect(await modelWith(hanging, { timeoutMs: 20 }).load()).toMatchObject({
      status: "offline", error: { reason: "unreachable", stale: false },
    });
    expect((hanging.mock.calls[0] as [string, RequestInit])[1].signal?.aborted).toBe(true);
  });

  it("KIN-MOBILE-001 R6: drops late answers from superseded or cancelled flows", async () => {
    const pending: Array<(body: unknown) => void> = [];
    const m1 = modelWith(
      jest.fn(() => new Promise<Response>((res) => { pending.push((b) => res(response(200, b))); })),
      { days: 7 },
    );
    const older = m1.load();
    const newer = m1.setWindow(30);
    expect(pending).toHaveLength(4);
    pending[2]({ active_id: "provider-other", providers: [OTHER_PROVIDER] });
    pending[3]([USAGE_ROWS[0]]);
    expect(await newer).toMatchObject({ days: 30, providers: [OTHER_PROVIDER] });

    pending[0]({ active_id: "provider-primary", providers: PROVIDERS });
    pending[1](USAGE_ROWS);
    expect(await older).toMatchObject({ days: 30, providers: [OTHER_PROVIDER], usage: [USAGE_ROWS[0]] });

    let calls = 0;
    const m2 = modelWith(jest.fn((url: string, init?: RequestInit) =>
      ++calls <= 2
        ? Promise.resolve(url.includes("/api/providers") ? response(200, { active_id: "", providers: PROVIDERS }) : response(200, USAGE_ROWS))
        : new Promise<Response>((_r, rej) => { init?.signal?.addEventListener("abort", () => rej(new Error("aborted"))); }),
    ));
    await m2.load();
    const pending90 = m2.setWindow(90);
    expect(m2.getState()).toMatchObject({ status: "loading", days: 90 });
    m2.cancel();
    expect(m2.getState()).toMatchObject({ status: "ready", days: 30, usage: USAGE_ROWS });
    expect(await pending90).toMatchObject({ status: "ready", days: 30, usage: USAGE_ROWS });
  });

  it("KIN-MOBILE-001 R6: isolates non-401 provider errors to providerListError while 401 or usage failure fails sheet", async () => {
    const devToken = await modelWith(nodeFetch({ providers: { active_id: "", providers: PROVIDERS }, usage: USAGE_ROWS, providersStatus: () => 403 })).load();
    expect(devToken).toMatchObject({ status: "ready", days: 30, usage: USAGE_ROWS, providers: [], providerListError: { reason: "rejected", stale: false } });
    expect(devToken.error).toBeUndefined();

    const devEmpty = await modelWith(nodeFetch({ providers: { active_id: "", providers: PROVIDERS }, usage: [], providersStatus: () => 403 })).load();
    expect(devEmpty).toMatchObject({ status: "ready", usage: [], providerListError: { reason: "rejected", stale: false } });

    const usageFail = await modelWith(nodeFetch({ providers: { active_id: "provider-primary", providers: PROVIDERS }, usage: USAGE_ROWS, usageStatus: () => 403 })).load();
    expect(usageFail).toMatchObject({ status: "failed", error: { reason: "rejected", stale: false } });
    expect(usageFail.providerListError).toBeUndefined();

    const expiredProv = await modelWith(nodeFetch({ providers: { active_id: "provider-primary", providers: PROVIDERS }, usage: USAGE_ROWS, providersStatus: () => 401 })).load();
    expect(expiredProv).toMatchObject({ status: "failed", error: { reason: "expired", stale: false }, providers: [], usage: [] });
    expect(expiredProv.providerListError).toBeUndefined();

    let providersStatus = 403;
    const healing = modelWith(nodeFetch({ providers: { active_id: "provider-primary", providers: PROVIDERS }, usage: USAGE_ROWS, providersStatus: () => providersStatus }));
    expect((await healing.load()).providerListError).toEqual({ reason: "rejected", stale: false });
    providersStatus = 200;
    const healed = await healing.load();
    expect(healed).toMatchObject({ status: "ready", providers: PROVIDERS, usage: USAGE_ROWS });
    expect(healed.providerListError).toBeUndefined();

    const unreachableProv = await modelWith(nodeFetch({ providers: { active_id: "", providers: PROVIDERS }, usage: USAGE_ROWS, providersStatus: () => 500 })).load();
    expect(unreachableProv).toMatchObject({ status: "ready", usage: USAGE_ROWS, providerListError: { reason: "unreachable", stale: false } });
  });
});
