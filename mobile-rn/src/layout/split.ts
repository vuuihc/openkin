
/** The signed boundary: 767pt is a stack, 768pt is a split. */
export const SPLIT_MIN_WIDTH = 768;

/** The signed left column, the same 304px KIN-CONTINUE-007 measured. */
export const SPLIT_LIST_WIDTH = 304;

export type ListLayout =
  | { mode: "stack" }
  | { mode: "split"; listWidth: typeof SPLIT_LIST_WIDTH };

export function splitFor(width: number): ListLayout {
  if (width < SPLIT_MIN_WIDTH) return { mode: "stack" };
  return { mode: "split", listWidth: SPLIT_LIST_WIDTH };
}
