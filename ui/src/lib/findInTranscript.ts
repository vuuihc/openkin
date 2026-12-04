export type FindableMessage = { key: string; text: string };

export function findMatches(items: readonly FindableMessage[], query: string): string[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  return items
    .filter((item) => item.text.toLowerCase().includes(needle))
    .map((item) => item.key);
}

export function stepMatch(index: number, delta: number, total: number): number {
  if (total <= 0) return -1;
  return (((index + delta) % total) + total) % total;
}
