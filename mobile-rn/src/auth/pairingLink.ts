export type PairingLink = { origin: string | null; token: string; pairing: boolean; display: string };
export type PairingLinkFailure = "no-token" | "empty-token" | "bad-link";
export type PairingLinkResult = { ok: true; link: PairingLink } | { ok: false; reason: PairingLinkFailure };

const ALLOWED_PROTOCOLS = new Set(["http:", "https:", "kin:"]);
const isWebURL = (url: URL): boolean => url.protocol === "http:" || url.protocol === "https:";
const displayFor = (url: URL): string => (isWebURL(url) ? url.origin : `${url.protocol}//${url.host}`);

function nodeOrigin(url: URL): string | null {
  if (isWebURL(url)) return url.origin;
  const raw = url.searchParams.get("origin");
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return isWebURL(parsed) ? parsed.origin : null;
  } catch {
    return null;
  }
}

export function parsePairingLink(raw: string): PairingLinkResult {
  const trimmed = raw.trim();
  if (trimmed === "") return { ok: false, reason: "bad-link" };
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return { ok: false, reason: "bad-link" };
  }
  if (!ALLOWED_PROTOCOLS.has(url.protocol)) return { ok: false, reason: "bad-link" };
  const rawToken = url.searchParams.get("token");
  if (rawToken === null) return { ok: false, reason: "no-token" };
  const token = rawToken.trim();
  if (token === "") return { ok: false, reason: "empty-token" };
  const origin = nodeOrigin(url);
  return { ok: true, link: { origin, token, pairing: url.searchParams.get("pairing") === "1", display: origin ?? displayFor(url) } };
}

export function redactToken(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === "") return "";
  try {
    const url = new URL(trimmed);
    return nodeOrigin(url) ?? displayFor(url);
  } catch {
    return "";
  }
}
