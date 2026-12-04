import { describe, expect, it, jest } from "@jest/globals";
import { createHubSignIn, normalizeHubOrigin, parseHubConnectLink } from "./hub";
import { SESSION_KEY, type SecureBackend } from "./tokenStore";

const HUB = "https://h.example";
const PLAIN = "http://192.168.1.42:7777";
const EMAIL = "owner@example.com";

type Call = { url: string; init: RequestInit; path: string; body: unknown };

function memoryStore(): SecureBackend & { entries: Map<string, string> } {
  const entries = new Map<string, string>();
  return {
    entries,
    getItemAsync: async (k) => entries.get(k) ?? null,
    setItemAsync: async (k, v) => { entries.set(k, v); },
    deleteItemAsync: async (k) => { entries.delete(k); },
  };
}

const response = (status: number, body?: unknown): Response =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => (body === undefined ? "" : JSON.stringify(body)) }) as unknown as Response;

function hubSignIn(
  reply: (path: string, init: RequestInit) => Response | Promise<Response>,
  networkProbe?: () => Promise<{ isConnected: boolean }>,
) {
  const store = memoryStore();
  const calls: Call[] = [];
  const impl = jest.fn(async (input: string, init?: RequestInit) => {
    const path = new URL(input).pathname;
    calls.push({ url: input, path, init: init ?? {}, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return reply(path, init ?? {});
  });
  return {
    store,
    calls,
    signIn: createHubSignIn({ store, fetchImpl: impl as unknown as typeof fetch, ...(networkProbe ? { networkProbe } : {}) }),
  };
}

describe("R-rn-hub-signin Hub URL", () => {
  it.each([
    ["https://h.example", undefined, HUB],
    ["h.example", undefined, HUB],
    [" https://h.example/some/path ", undefined, HUB],
    ["http://h.example", undefined, null],
    ["http://127.0.0.1:7777", undefined, "http://127.0.0.1:7777"],
    ["javascript:alert(1)", undefined, null],
    ["", undefined, null],
    [PLAIN, undefined, null],
    [PLAIN, { allowInsecure: false }, null],
    [PLAIN, { allowInsecure: true }, PLAIN],
    [HUB, { allowInsecure: true }, HUB],
  ] as const)("R-rn-hub-signin: normalizeHubOrigin(%j, %j) -> %j", (raw, opts, expected) => {
    expect(normalizeHubOrigin(raw, opts)).toBe(expected);
  });

  it.each([
    [`kin://connect?hub=${HUB}`, HUB],
    [`kin://connect?url=${HUB}`, HUB],
    [`kin://connect?hub=${PLAIN}`, null],
    ["kin://connect?hub=http://h.example", null],
    [`https://h.example/connect?hub=${HUB}`, null],
    ["kin://auth-callback?code=x", null],
  ] as const)("R-rn-hub-signin: parseHubConnectLink(%j) -> %j", (raw, expected) => {
    expect(parseHubConnectLink(raw)).toBe(expected);
  });
});

describe("R-rn-hub-signin password sign-in", () => {
  it("R-rn-hub-signin: writes Hub session only after /api/auth/me answers 200", async () => {
    const { store, calls, signIn } = hubSignIn((path) =>
      path === "/api/auth/login" ? response(200, {}) : path === "/api/auth/me" ? response(200, { user: { email: EMAIL } }) : response(404, {}),
    );
    expect(await signIn.signInWithPassword(HUB, EMAIL, "fixture-password")).toEqual({ ok: true, origin: HUB });
    expect(calls.map((c) => c.path)).toEqual(["/api/auth/login", "/api/auth/me"]);
    expect(calls[0].body).toEqual({ email: EMAIL, password: "fixture-password" });
    expect(calls[0].init.credentials).toBe("include");
    expect(JSON.parse(store.entries.get(SESSION_KEY) ?? "")).toEqual({ kind: "hub", origin: HUB });
  });

  it("R-rn-hub-signin: login refusals, /me failure, and network causes write nothing", async () => {
    const s1 = hubSignIn(() => response(401, {}));
    expect(await s1.signIn.signInWithPassword(HUB, EMAIL, "wrong")).toEqual({ ok: false, reason: "rejected", origin: HUB });
    expect(s1.calls.map((c) => c.path)).toEqual(["/api/auth/login"]);
    expect(s1.store.entries.has(SESSION_KEY)).toBe(false);

    const s2 = hubSignIn(() => response(401, { error: "email or password is incorrect", code: "invalid_credentials" }));
    expect(await s2.signIn.signInWithPassword(HUB, EMAIL, "wrong")).toEqual({
      ok: false, reason: "rejected", origin: HUB, errorCode: "invalid_credentials",
    });
    expect(s2.store.entries.has(SESSION_KEY)).toBe(false);

    const s3 = hubSignIn((p) => (p === "/api/auth/login" ? response(200, {}) : response(401, {})));
    expect(await s3.signIn.signInWithPassword(HUB, EMAIL, "fixture-password")).toEqual({ ok: false, reason: "rejected", origin: HUB });
    expect(s3.store.entries.has(SESSION_KEY)).toBe(false);

    const s4 = hubSignIn(() => { throw new TypeError("Network request failed"); });
    expect(await s4.signIn.signInWithPassword(HUB, EMAIL, "fixture-password")).toEqual({ ok: false, reason: "unreachable", origin: HUB });

    const s5 = hubSignIn(() => { throw new TypeError("Network request failed"); }, async () => ({ isConnected: false }));
    expect(await s5.signIn.signInWithPassword(HUB, EMAIL, "fixture-password")).toEqual({ ok: false, reason: "offline", origin: HUB });
  });

  it("R-rn-hub-signin: refuses plaintext http off loopback and scopes allowInsecure per call", async () => {
    const { calls, signIn } = hubSignIn((p) => (p === "/api/auth/status" ? response(200, { providers: [] }) : response(200, {})));
    expect(await signIn.signInWithPassword("http://h.example", EMAIL, "pw")).toEqual({ ok: false, reason: "insecure", origin: null });
    expect(calls).toHaveLength(0);

    expect(await signIn.probe(PLAIN, { allowInsecure: true })).toMatchObject({ ok: true, origin: PLAIN });
    expect(calls.map((c) => c.path)).toEqual(["/api/auth/status"]);
    await expect(signIn.probe(PLAIN)).resolves.toEqual({ ok: false, reason: "insecure", origin: null });
    await expect(signIn.signInWithPassword(PLAIN, EMAIL, "pw")).resolves.toEqual({ ok: false, reason: "insecure", origin: null });
    expect(calls).toHaveLength(1);
  });
});

describe("R-rn-hub-signin sign out", () => {
  it("R-rn-hub-signin: clears Keychain entry even on offline failure and supports insecure origin", async () => {
    const s1 = hubSignIn(() => { throw new TypeError("offline"); });
    s1.store.entries.set(SESSION_KEY, JSON.stringify({ kind: "hub", origin: HUB }));
    await s1.signIn.signOut(HUB);
    expect(s1.calls.map((c) => c.path)).toEqual(["/api/auth/logout"]);
    expect(s1.store.entries.has(SESSION_KEY)).toBe(false);

    const s2 = hubSignIn(() => response(200, {}));
    s2.store.entries.set(SESSION_KEY, JSON.stringify({ kind: "hub", origin: PLAIN, insecure: true }));
    await s2.signIn.signOut(PLAIN);
    expect(s2.calls.map((c) => c.path)).toEqual(["/api/auth/logout"]);
    expect(s2.store.entries.has(SESSION_KEY)).toBe(false);
  });
});
