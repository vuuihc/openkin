export type MatchPart = { text: string; match: boolean };

export function splitMatches(text: string, query: string): MatchPart[] {
  const needle = query.trim().toLowerCase();
  if (!needle || !text) return [{ text, match: false }];
  const haystack = text.toLowerCase();
  if (haystack.length !== text.length) return [{ text, match: false }];
  const parts: MatchPart[] = [];
  let at = 0;
  for (;;) {
    const hit = haystack.indexOf(needle, at);
    if (hit === -1) break;
    if (hit > at) parts.push({ text: text.slice(at, hit), match: false });
    parts.push({ text: text.slice(hit, hit + needle.length), match: true });
    at = hit + needle.length;
  }
  if (at < text.length) parts.push({ text: text.slice(at), match: false });
  return parts.length > 0 ? parts : [{ text, match: false }];
}
