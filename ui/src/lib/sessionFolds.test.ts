// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { readSessionFolds, setSessionFold } from "./sessionFolds";

describe("sessionFolds", () => {
  beforeEach(() => localStorage.clear());

  it("persists per-bucket folds and drops corrupt or non-boolean entries", () => {
    expect(readSessionFolds()).toEqual({});
    setSessionFold("mac-1::/work/alpha", false);
    setSessionFold("mac-1::imported\u0000mac-1", true);
    setSessionFold("mac-1::/work/alpha", true);
    expect(readSessionFolds()).toEqual({ "mac-1::/work/alpha": true, "mac-1::imported\u0000mac-1": true });

    localStorage.setItem("kin_session_folds", "{not json");
    expect(readSessionFolds()).toEqual({});
    localStorage.setItem("kin_session_folds", JSON.stringify({ a: "yes", b: 1, c: false }));
    expect(readSessionFolds()).toEqual({ c: false });
  });
});
