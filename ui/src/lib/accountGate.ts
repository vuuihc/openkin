import type { AccountMode, AccountState } from "../store/appStore";

export const AUTH_ERROR_CODES = [
  "invalid_credentials",
  "claim_code_invalid",
  "invite_invalid",
  "login_link_invalid",
  "login_link_timeout",
  "login_code_invalid",
  "browser_unavailable",
  "registration_closed",
  "identity_not_linked",
  "weak_password",
  "identity_taken",
  "email_taken",
  "rate_limited",
  "provider_error",
  "session_expired",
  "sign_in_failed",
  "last_credential",
] as const;

export type AuthErrorCode = (typeof AUTH_ERROR_CODES)[number];

type Translator = (key: string, params?: Record<string, string>) => string;

export function gateFor(account: AccountState): "token" | "claim" | "login" {
  if (!account.enabled) return "token";
  return account.needsBootstrap ? "claim" : "login";
}

export function gateForVisit(account: AccountState, search: string): "token" | AccountMode {
  const gate = gateFor(account);
  if (gate !== "login") return gate;
  return inviteFromQuery(search) ? "join" : gate;
}

export function authErrorText(error: { code: string; message: string }, tr: Translator): string {
  const key = `account.errors.${error.code}`;
  const text = tr(key);
  if (text !== key) return text;
  return error.message || tr("account.errors.sign_in_failed");
}

const CLAIM_CODE_GROUPS = 2;
const INVITE_CODE_GROUPS = 4;

function formatAccessCode(raw: string, groups: number): string {
  const bare = raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, groups * 5);
  return bare.replace(/(.{5})(?=.)/g, "$1-");
}

/** Format a claim code: ten characters, printed as two groups. */
export function formatClaimCode(raw: string): string {
  return formatAccessCode(raw, CLAIM_CODE_GROUPS);
}

/** Format an invitation: twenty characters, printed as four groups. */
export function formatInviteCode(raw: string): string {
  return formatAccessCode(raw, INVITE_CODE_GROUPS);
}

export const CODE_FIELDS = {
  claim: {
    label: "account.codeLabel",
    placeholder: "account.codePlaceholder",
    format: formatClaimCode,
  },
  join: {
    label: "account.inviteCodeLabel",
    placeholder: "account.inviteCodePlaceholder",
    format: formatInviteCode,
  },
} as const satisfies Record<
  "claim" | "join",
  { label: string; placeholder: string; format: (raw: string) => string }
>;

export function inviteFromQuery(search: string): string {
  return formatInviteCode(new URLSearchParams(search).get("invite") ?? "");
}

export function claimFromQuery(search: string): string {
  return formatClaimCode(new URLSearchParams(search).get("claim") ?? "");
}

export function claimFromHash(hash: string): string {
  const bare = hash.startsWith("#") ? hash.slice(1) : hash;
  return formatClaimCode(new URLSearchParams(bare).get("claim") ?? "");
}

export function prefilledCode(mode: AccountMode, search: string, hash = ""): string {
  if (mode === "join") return inviteFromQuery(search);
  if (mode === "claim") return claimFromQuery(search) || claimFromHash(hash);
  return "";
}
