
export type MarkShape = "dot" | "triangle" | "square" | "none";

export type MarkTone = "blue" | "orange" | "red" | "grey";

export type RowMark = { shape: MarkShape; tone: MarkTone };

/** The raw task status a row carries, or null when it has none. */
export type MarkableRow = {
  status: string | null;
  pending: number;
};

export function rowMark(row: Pick<MarkableRow, "status" | "pending">): RowMark {
  if (row.pending > 0) return { shape: "triangle", tone: "orange" };
  switch (row.status) {
    case "running":
      return { shape: "dot", tone: "blue" };
    case "failed":
      return { shape: "square", tone: "red" };
    case "canceled":
      return { shape: "square", tone: "grey" };
    case "succeeded":
      return { shape: "dot", tone: "grey" };
    default:
      return { shape: "none", tone: "grey" };
  }
}
