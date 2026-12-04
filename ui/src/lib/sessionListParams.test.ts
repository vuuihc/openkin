import { describe, expect, it } from "vitest";
import { LIST_LIMIT, SEARCH_LIMIT, sessionListParams } from "./sessionListParams";

describe("sessionListParams", () => {
  it.each([
    [["", undefined, undefined, undefined], { limit: LIST_LIMIT }],
    [["   ", "", false, ""], { limit: LIST_LIMIT }],
    [["  note  ", undefined, undefined, undefined], { limit: SEARCH_LIMIT, q: "note" }],
    [["", "running", undefined, undefined], { limit: LIST_LIMIT, status: "running" }],
    [["note", "failed", undefined, undefined], { limit: SEARCH_LIMIT, q: "note", status: "failed" }],
    [["", "", false, "r1"], { limit: LIST_LIMIT, routineId: "r1" }],
    [["", "", true, undefined], { limit: LIST_LIMIT, archived: true }],
    [["note", "failed", true, undefined], { limit: SEARCH_LIMIT, q: "note", status: "failed", archived: true }],
    [
      ["note", "running", true, "r1"],
      { limit: SEARCH_LIMIT, q: "note", status: "running", archived: true, routineId: "r1" },
    ],
  ] as Array<[Parameters<typeof sessionListParams>, ReturnType<typeof sessionListParams>]>)("sessionListParams(%o)", (args, want) => {
    expect(sessionListParams(...args)).toEqual(want);
    expect(SEARCH_LIMIT).toBeGreaterThan(LIST_LIMIT);
  });
});
