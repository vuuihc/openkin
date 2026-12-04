import { apiFetch, isRecord, type NetworkProbe, type TransportReason } from "../api/transport";
import { clearSession, isHubOrigin, isLoopbackHost, secureStoreBackend, writeSession, type SecureBackend } from "./tokenStore";

export type HubProvider = { id: string; label: string; kind: "password" | "oidc" | string; startUrl?: string };
export type HubStatus = {
  origin: string;
  needsBootstrap: boolean;
  claimable: boolean;
  authenticated: boolean;
  providers: HubProvider[];
  email?: string;
};
export type HubReason = TransportReason | "insecure" | "no-accounts";
export type HubProbe = { ok: true; origin: string; status: HubStatus } | { ok: false; reason: HubReason; origin: string | null };
export type HubAttempt =
  | { ok: true; origin: string }
  | { ok: false; reason: HubReason; origin: string | null; errorCode?: string };
export type HubSignInOptions = {
  store?: SecureBackend;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  networkProbe?: NetworkProbe;
};
export type HubAllowance = { allowInsecure?: boolean };
export type HubSignIn = {
  probe(rawUrl: string, allowance?: HubAllowance): Promise<HubProbe>;
  signInWithPassword(rawUrl: string, email: string, password: string, allowance?: HubAllowance): Promise<HubAttempt>;
  signOut(origin: string): Promise<void>;
};

export function normalizeHubOrigin(raw: string, allowance?: HubAllowance): string | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    return null;
  }
  if ((parsed.protocol !== "https:" && parsed.protocol !== "http:") || parsed.hostname === "") return null;
  if (parsed.protocol === "http:" && !isLoopbackHost(parsed.hostname) && allowance?.allowInsecure !== true) return null;
  return parsed.origin;
}

export function parseHubConnectLink(raw: string): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "kin:" || parsed.host !== "connect") return null;
    const value = parsed.searchParams.get("hub") ?? parsed.searchParams.get("url");
    return value ? normalizeHubOrigin(value) : null;
  } catch {
    return null;
  }
}

type StatusBody = {
  needs_bootstrap?: boolean;
  claimable?: boolean;
  authenticated?: boolean;
  providers?: Array<{ id?: unknown; label?: unknown; kind?: unknown; start_url?: unknown }>;
  user?: { email?: unknown };
};

function toStatus(body: StatusBody, origin: string): HubStatus {
  const providers = Array.isArray(body.providers) ? body.providers : [];
  return {
    origin,
    needsBootstrap: body.needs_bootstrap === true,
    claimable: body.claimable === true,
    authenticated: body.authenticated === true,
    email: typeof body.user?.email === "string" ? body.user.email : undefined,
    providers: providers.flatMap((p) =>
      typeof p?.id === "string" && typeof p.label === "string"
        ? [{ id: p.id, label: p.label, kind: typeof p.kind === "string" ? p.kind : "oidc", startUrl: typeof p.start_url === "string" ? p.start_url : undefined }]
        : [],
    ),
  };
}

const AUTH_HEADERS = { "Content-Type": "application/json" };
const refusalCode = (data: unknown): string | undefined =>
  isRecord(data) && typeof data.code === "string" && data.code !== "" ? data.code : undefined;

export function createHubSignIn(options: HubSignInOptions = {}): HubSignIn {
  const backend = async (): Promise<SecureBackend> => options.store ?? (await secureStoreBackend());
  const signInFailure = (reason: TransportReason): HubReason => (reason === "expired" ? "rejected" : reason);
  const call = <T,>(origin: string, path: string, body?: unknown) =>
    apiFetch<T>(origin, path, {
      ...(body !== undefined ? { method: "POST", headers: AUTH_HEADERS, body: JSON.stringify(body) } : {}),
      credentials: "include",
      fetchImpl: options.fetchImpl,
      networkProbe: options.networkProbe,
      timeoutMs: options.timeoutMs,
    });

  return {
    async probe(rawUrl, allowance) {
      const origin = normalizeHubOrigin(rawUrl, allowance);
      if (origin === null) return { ok: false, reason: "insecure", origin: null };
      const result = await call<StatusBody>(origin, "/api/auth/status");
      return result.ok ? { ok: true, origin, status: toStatus(result.data, origin) } : { ok: false, reason: result.reason, origin };
    },
    async signInWithPassword(rawUrl, email, password, allowance) {
      const origin = normalizeHubOrigin(rawUrl, allowance);
      if (origin === null) return { ok: false, reason: "insecure", origin: null };
      const login = await call<unknown>(origin, "/api/auth/login", { email, password });
      if (!login.ok) {
        const errorCode = refusalCode(login.data);
        return { ok: false, reason: signInFailure(login.reason), origin, ...(errorCode === undefined ? {} : { errorCode }) };
      }
      const me = await call<unknown>(origin, "/api/auth/me");
      if (!me.ok) return { ok: false, reason: signInFailure(me.reason), origin };
      const store = await backend();
      await writeSession(isHubOrigin(origin) ? { kind: "hub", origin } : { kind: "hub", origin, insecure: true }, store);
      return { ok: true, origin };
    },
    async signOut(origin) {
      const target = normalizeHubOrigin(origin, { allowInsecure: true });
      if (target !== null) {
        await apiFetch<unknown>(target, "/api/auth/logout", {
          method: "POST",
          credentials: "include",
          fetchImpl: options.fetchImpl,
          timeoutMs: options.timeoutMs,
        });
      }
      await clearSession(await backend());
    },
  };
}
