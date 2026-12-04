
export type RowKey = "ArrowUp" | "ArrowDown" | "Enter";

/** The three keys the list answers; every other key is the text caret's. */
export function isRowKey(key: string): key is RowKey {
  return key === "ArrowUp" || key === "ArrowDown" || key === "Enter";
}

export function moveRow(
  ids: readonly string[],
  current: string,
  key: "ArrowUp" | "ArrowDown",
): string {
  if (ids.length === 0) return current;
  if (current === "") return ids[0]!;
  const index = ids.indexOf(current);
  if (index === -1) {
    return key === "ArrowDown" ? ids[0]! : ids[ids.length - 1]!;
  }
  if (key === "ArrowDown") {
    return index + 1 < ids.length ? ids[index + 1]! : current;
  }
  return index > 0 ? ids[index - 1]! : current;
}

/** Enter opens only a row the visible page holds; nothing else opens. */
export function openRow(
  ids: readonly string[],
  current: string,
): string | null {
  if (current === "" || !ids.includes(current)) return null;
  return current;
}
