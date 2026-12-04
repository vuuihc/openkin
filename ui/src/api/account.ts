import { apiFetch, ApiError, clearToken, deletePushDevice, getToken } from "./client";
import { gateForVisit, type AuthErrorCode } from "../lib/accountGate";
import { disableNativePushOnSignOut } from "../lib/nativePush";
import { forgetHubSession } from "../lib/hubConfig";
import { withoutClaimHash } from "../lib/loginLink";
import {
  NO_ACCOUNT,
  useAppStore,
  type AccountState,
  type AccountProvider,
} from "../store/appStore";

type AuthStatusResponse = {
  needs_bootstrap?: boolean;
  claimable?: boolean;
  authenticated?: boolean;
  providers?: AccountProvider[];
  user?: {
    email?: string;
    display_name?: string;
    identities?: string[];
    linked?: { id: string; provider: string }[];
  };
};

export class AuthError extends Error {
  code: AuthErrorCode;
  constructor(code: AuthErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

function toAuthError(err: unknown): AuthError {
  if (err instanceof ApiError) {
    const body = err.body as { code?: unknown } | undefined;
    const code = typeof body?.code === "string" ? (body.code as AuthErrorCode) : "sign_in_failed";
    return new AuthError(code, err.message);
  }
  return new AuthError("sign_in_failed", err instanceof Error ? err.message : "");
}

function toState(res: AuthStatusResponse): AccountState {
  const providers = Array.isArray(res.providers) ? res.providers : [];
  return {
    enabled: providers.length > 0,
    authenticated: res.authenticated === true,
    needsBootstrap: res.needs_bootstrap === true,
    claimable: res.claimable === true,
    providers,
    email: res.user?.email,
    displayName: res.user?.display_name,
    identities: Array.isArray(res.user?.identities) ? res.user.identities : [],
    linked: Array.isArray(res.user?.linked) ? res.user.linked : [],
  };
}

export async function refreshAccount(): Promise<AccountState> {
  let state = NO_ACCOUNT;
  try {
    state = toState(await apiFetch<AuthStatusResponse>("/api/auth/status"));
  } catch {
    state = NO_ACCOUNT;
  }
  useAppStore.getState().setAccount(state);
  return state;
}

export function cleanVisitCredentials(): void {
  const url = new URL(window.location.href);
  let cleaned = false;
  for (const key of ["invite", "claim"]) {
    if (url.searchParams.has(key)) {
      url.searchParams.delete(key);
      cleaned = true;
    }
  }
  const withoutClaim = withoutClaimHash(url.toString());
  if (withoutClaim !== url.toString()) cleaned = true;
  if (cleaned) window.history.replaceState({}, "", withoutClaim);
}

export function clearAuthErrorFromURL(): void {
  const url = new URL(window.location.href);
  let cleaned = false;
  for (const key of ["auth_error", "auth_error_code", "auth_notice"]) {
    if (url.searchParams.has(key)) {
      url.searchParams.delete(key);
      cleaned = true;
    }
  }
  if (cleaned) window.history.replaceState({}, "", url.toString());
}

let accountProbeUnanswered = false;
let placeholderRetired = false;

export function isAccountProbeUnanswered(): boolean {
  return accountProbeUnanswered;
}

/** Say that the pre-render account probe has no answer yet. */
export function beginUnansweredAccountProbe(): void {
  accountProbeUnanswered = true;
  placeholderRetired = false;
  useAppStore.getState().setAccount({ ...NO_ACCOUNT, enabled: true });
}

/** Say that the probe has answered and the store holds its real state. */
export function endUnansweredAccountProbe(): void {
  accountProbeUnanswered = false;
}

export function applyVisitGate(): void {
  if (accountProbeUnanswered) {
    if (!placeholderRetired) {
      placeholderRetired = true;
      useAppStore.getState().setAccount(NO_ACCOUNT);
    }
    return;
  }
  const { account, requireAccount } = useAppStore.getState();
  if (!account.enabled) return;
  if (account.authenticated) {
    cleanVisitCredentials();
    useAppStore.getState().setAuthOk();
    return;
  }
  const gate = gateForVisit(account, window.location.search);
  if (gate !== "token") requireAccount(gate);
}

export async function signInWithLink(token: string): Promise<void> {
  try {
    await apiFetch("/api/auth/login-link", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    });
  } catch (err) {
    throw toAuthError(err);
  }
}

export async function exchangeLoginCode(code: string, deviceKey: string): Promise<string> {
  try {
    const res = await apiFetch<{ login_token?: string }>("/api/auth/login-code/exchange", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, device_key: deviceKey }),
    });
    if (!res?.login_token) {
      throw new AuthError("sign_in_failed", "the exchange returned no login link");
    }
    return res.login_token;
  } catch (err) {
    throw toAuthError(err);
  }
}

export async function signIn(email: string, password: string): Promise<void> {
  try {
    await apiFetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
  } catch (err) {
    throw toAuthError(err);
  }
}

async function enrol(
  path: string,
  input: { code: string; email: string; password: string; displayName: string },
): Promise<void> {
  try {
    await apiFetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: input.code,
        email: input.email,
        password: input.password,
        display_name: input.displayName,
      }),
    });
  } catch (err) {
    throw toAuthError(err);
  }
}

export function claimOwner(input: {
  code: string;
  email: string;
  password: string;
  displayName: string;
}): Promise<void> {
  return enrol("/api/auth/bootstrap", input);
}

export function joinHub(input: {
  code: string;
  email: string;
  password: string;
  displayName: string;
}): Promise<void> {
  return enrol("/api/auth/join", input);
}

export async function signOut(): Promise<void> {
  const token = getToken();
  clearToken();
  const headers: HeadersInit | undefined = token ? { Authorization: `Bearer ${token}` } : undefined;
  try {
    await disableNativePushOnSignOut({
      deletePushDevice: (id) => deletePushDevice(id, headers),
    });
  } catch {
    // Best effort; logout below still ends the session and its registrations.
  }
  try {
    await apiFetch("/api/auth/logout", { method: "POST", headers });
  } catch {
    // Clearing the local session matters more than the server's answer.
  }
  await forgetHubSession();
  useAppStore.getState().setAccount({ ...NO_ACCOUNT, enabled: true });
}

export async function unlinkIdentity(id: string): Promise<void> {
  try {
    await apiFetch(`/api/auth/identities/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
  } catch (err) {
    if (err instanceof ApiError && err.status === 409) {
      throw new AuthError("last_credential", err.message);
    }
    throw toAuthError(err);
  } finally {
    await refreshAccount();
  }
}

export function startOIDC(provider: AccountProvider, returnTo = "/"): void {
  const base = provider.start_url || "/api/auth/oidc/start";
  const target = new URL(base, window.location.origin);
  target.searchParams.set("return_to", returnTo);
  const pending = useAppStore.getState().pendingAppSignIn;
  if (pending) {
    target.searchParams.set("device_key", pending.deviceKey);
    pending.open(target.toString());
    return;
  }
  window.location.assign(target.toString());
}
