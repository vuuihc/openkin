import { describe, expect, it } from "vitest";
import { isImeKeyEvent } from "./ime";

describe("isImeKeyEvent", () => {
  it.each([
    [{ isComposing: true }, true],
    [{ isComposing: false, keyCode: 229 }, true],
    [{ isComposing: false, keyCode: 13 }, false],
    [null, false],
    [undefined, false],
  ])("isImeKeyEvent(%o) -> %s", (ev, want) => {
    expect(isImeKeyEvent(ev)).toBe(want);
  });
});
