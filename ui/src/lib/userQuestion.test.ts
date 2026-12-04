import { describe, expect, it } from "vitest";
import { parseUserQuestionPayload } from "../api/client";

describe("parseUserQuestionPayload", () => {
  it("parses structured payload, camelCase multiSelect, null input, and coerces fields", () => {
    expect(
      parseUserQuestionPayload({
        question: "Which auth?",
        header: "Auth",
        multi_select: true,
        options: [{ label: "JWT", description: "stateless" }, { label: "Session" }, { label: "" }],
      }),
    ).toEqual({
      question: "Which auth?",
      header: "Auth",
      multi_select: true,
      options: [{ label: "JWT", description: "stateless" }, { label: "Session", description: undefined }],
    });

    expect(parseUserQuestionPayload(null)).toMatchObject({ question: "", options: [], multi_select: false });
    expect(parseUserQuestionPayload({ question: "Q?", multiSelect: true, options: [{ label: "A" }, { label: "B" }] })).toMatchObject({
      multi_select: true,
      options: [{ label: "A" }, { label: "B" }],
    });
    expect(parseUserQuestionPayload({ question: 42, header: 7, options: [{ label: 1, description: 2 }, "skip-me"] })).toMatchObject({
      question: "42",
      header: "7",
      options: [{ label: "1", description: "2" }],
    });
  });
});
