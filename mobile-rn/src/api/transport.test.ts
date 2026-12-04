import { describe, expect, it, jest } from "@jest/globals";
import { apiFetch, listProjectsPath, listTasksPath } from "./transport";
import type { Session } from "../auth/tokenStore";

const ORIGIN = "https://kin.example.com";
const TOKEN = "fixture-token-not-real";

const hangingFetch = () =>
  jest.fn((_i: string, init?: RequestInit) =>
    new Promise<Response>((_r, reject) => { init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))); }),
  );

const stalledBodyFetch = (status: number, json: () => Promise<unknown>) =>
  jest.fn(async () => ({ ok: status >= 200 && status < 300, status, json }) as unknown as Response);

function recordingFetch(status = 200, body: unknown = {}) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const impl = jest.fn(async (input: string, init?: RequestInit) => {
    calls.push({ url: input, init: init ?? {} });
    return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
  });
  return { impl: impl as unknown as typeof fetch, calls };
}

const header = (call: { init: RequestInit }, name: string): string | undefined =>
  (call.init.headers as Record<string, string> | undefined)?.[name];

describe("KIN-MOBILE-001 R2 transport bounds", () => {
  it("KIN-MOBILE-001 R2: request timeout and outer abort resolve as unreachable", async () => {
    const impl = hangingFetch();
    const started = Date.now();
    const timedOut = await apiFetch<unknown>(ORIGIN, listTasksPath(), {
      token: TOKEN, fetchImpl: impl as unknown as typeof fetch, timeoutMs: 20,
    });
    expect(timedOut).toEqual({ ok: false, status: null, reason: "unreachable" });
    expect((impl.mock.calls[0] as [string, RequestInit])[1].signal?.aborted).toBe(true);
    expect(Date.now() - started).toBeLessThan(2000);

    const controller = new AbortController();
    const pending = apiFetch<unknown>(ORIGIN, listTasksPath(), {
      token: TOKEN, fetchImpl: hangingFetch() as unknown as typeof fetch, signal: controller.signal,
    });
    controller.abort();
    await expect(pending).resolves.toEqual({ ok: false, status: null, reason: "unreachable" });
  }, 2000);

  it.each([
    { label: "200 stalled body", status: 200, json: () => new Promise(() => {}), expected: { ok: false, status: 200, reason: "unreachable" } },
    { label: "422 stalled body", status: 422, json: () => new Promise(() => {}), expected: { ok: false, status: 422, reason: "rejected" } },
    { label: "200 late body", status: 200, json: () => new Promise((r) => setTimeout(() => r({ late: true }), 60)), expected: { ok: false, status: 200, reason: "unreachable" } },
    { label: "200 fast body", status: 200, json: async () => ({ id: "t1" }), expected: { ok: true, status: 200, data: { id: "t1" } } },
  ])("KIN-MOBILE-001 R2: $label", async ({ status, json, expected }) => {
    const started = Date.now();
    const result = await apiFetch<unknown>(ORIGIN, listTasksPath(), {
      token: TOKEN, fetchImpl: stalledBodyFetch(status, json) as unknown as typeof fetch, timeoutMs: 20,
    });
    expect(result).toEqual(expected);
    expect(Date.now() - started).toBeLessThan(2000);
  }, 2000);
});

describe("KIN-MOBILE-001 R2 transport contract", () => {
  it.each([
    [400, "rejected"],
    [404, "rejected"],
    [422, "rejected"],
    [503, "unreachable"],
  ] as const)("KIN-MOBILE-001 R2: status %i maps to %s", async (status, reason) => {
    const { impl } = recordingFetch(status);
    expect(await apiFetch<unknown>(ORIGIN, listTasksPath(), { fetchImpl: impl })).toEqual({ ok: false, status, reason, data: {} });
  });

  it("KIN-MOBILE-001 R2: builds URL, headers, and path helpers", async () => {
    const { impl, calls } = recordingFetch();
    await apiFetch<unknown>(`${ORIGIN}/`, listTasksPath(), { fetchImpl: impl, headers: { "X-Test": "1" } });
    expect(calls[0].url).toBe(`${ORIGIN}/api/tasks?page=1&limit=20`);
    expect(header(calls[0], "Accept")).toBe("application/json");
    expect(header(calls[0], "X-Test")).toBe("1");
    expect(header(calls[0], "Authorization")).toBeUndefined();

    const authed = recordingFetch();
    await apiFetch<unknown>(ORIGIN, listTasksPath(), { token: TOKEN, fetchImpl: authed.impl });
    expect(header(authed.calls[0], "Authorization")).toBe(`Bearer ${TOKEN}`);
    expect(authed.calls[0].url).not.toContain(TOKEN);

    expect(listTasksPath()).toBe("/api/tasks?page=1&limit=20");
    expect(listTasksPath(20, "   ")).toBe("/api/tasks?page=1&limit=20");
    expect(listTasksPath(20, " a b&c ")).toBe("/api/tasks?page=1&limit=20&q=a%20b%26c");
    expect(listProjectsPath).toBe("/api/projects");
  });
});

describe("R-rn-hub-signin transport auth", () => {
  it("R-rn-hub-signin: refusal keeps body; node sends bearer; hub and login send cookie", async () => {
    const loginErr = recordingFetch(401, { error: "email or password is incorrect", code: "invalid_credentials" });
    expect(await apiFetch<unknown>(ORIGIN, "/api/auth/login", { method: "POST", credentials: "include", fetchImpl: loginErr.impl })).toEqual({
      ok: false, status: 401, reason: "expired", data: { error: "email or password is incorrect", code: "invalid_credentials" },
    });
    expect(loginErr.calls[0].init.credentials).toBe("include");
    expect(header(loginErr.calls[0], "Authorization")).toBeUndefined();

    const node: Session = { kind: "node", origin: ORIGIN, token: TOKEN };
    const nodeRec = recordingFetch();
    await apiFetch<unknown>(ORIGIN, listTasksPath(), { session: node, fetchImpl: nodeRec.impl });
    expect(header(nodeRec.calls[0], "Authorization")).toBe(`Bearer ${TOKEN}`);
    expect(nodeRec.calls[0].init.credentials).toBeUndefined();

    const hub: Session = { kind: "hub", origin: ORIGIN };
    const hubRec = recordingFetch();
    await apiFetch<unknown>(ORIGIN, listTasksPath(), { session: hub, fetchImpl: hubRec.impl });
    expect(header(hubRec.calls[0], "Authorization")).toBeUndefined();
    expect(hubRec.calls[0].init.credentials).toBe("include");
  });
});
