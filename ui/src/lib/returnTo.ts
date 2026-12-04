
/** ASCII control characters: `0x00`–`0x1F` and DEL. */
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/;

export function safeReturnTo(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === "" || !trimmed.startsWith("/")) return "/";
  if (trimmed.startsWith("//") || trimmed.startsWith("/\\")) return "/";
  if (CONTROL_CHARACTER.test(trimmed)) return "/";
  // Only what precedes the first `?` or `#` decides the origin.
  const query = trimmed.search(/[?#]/);
  const origin = query < 0 ? trimmed : trimmed.slice(0, query);
  return originStaysLocal(origin) ? trimmed : "/";
}

function originStaysLocal(origin: string): boolean {
  let current = origin;
  for (let round = 0; round < 2; round++) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(current);
    } catch {
      return false;
    }
    if (decoded === current) return true;
    if (slashCount(decoded) > slashCount(current)) return false;
    if (CONTROL_CHARACTER.test(decoded)) return false;
    current = decoded;
  }
  return true;
}

function slashCount(value: string): number {
  let count = 0;
  for (const ch of value) if (ch === "/" || ch === "\\") count++;
  return count;
}

export function returnToFrom(loc: { pathname: string; search: string; hash: string }): string {
  return safeReturnTo(loc.pathname + loc.search + loc.hash);
}
