
const LOGIN_TOKEN = /^[0-9a-fA-F]{64}$/;

/** The sign-in token carried by a URL fragment, or "" when there is none. */
export function loginTokenFromHash(hash: string): string {
  const bare = hash.startsWith("#") ? hash.slice(1) : hash;
  const token = new URLSearchParams(bare).get("login") ?? "";
  return LOGIN_TOKEN.test(token) ? token : "";
}

export function hasLoginHash(hash: string): boolean {
  const bare = hash.startsWith("#") ? hash.slice(1) : hash;
  return new URLSearchParams(bare).has("login");
}

/** What the entry point should do with the sign-in link this visit carries. */
export type LoginVisit = {
  /** The token to post, or "" when the link was mangled. */
  token: string;
  /** Whether the link named a token that is not a full one. */
  malformed: boolean;
};

export function loginVisit(hash: string): LoginVisit | null {
  if (!hasLoginHash(hash)) return null;
  const token = loginTokenFromHash(hash);
  return { token, malformed: token === "" };
}

export function withoutLoginHash(href: string): string {
  const url = new URL(href);
  const params = new URLSearchParams(url.hash.replace(/^#/, ""));
  if (!params.has("login")) return href;
  params.delete("login");
  url.hash = params.toString();
  return url.toString();
}

export function withoutClaimHash(href: string): string {
  const url = new URL(href);
  const params = new URLSearchParams(url.hash.replace(/^#/, ""));
  if (!params.has("claim")) return href;
  params.delete("claim");
  url.hash = params.toString();
  return url.toString();
}
