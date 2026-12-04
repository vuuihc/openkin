// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { DEFAULT_LANG_TAG, getLocale, setLocale } from "./index";

describe("document language", () => {
  it("starts on the default locale's tag", () => {
    expect(getLocale()).toBe("zh");
    expect(document.documentElement.lang).toBe(DEFAULT_LANG_TAG);
  });

  it("follows a locale switch, and back", () => {
    setLocale("en");
    expect(document.documentElement.lang).toBe("en");
    setLocale("zh");
    expect(document.documentElement.lang).toBe("zh-Hans");
  });
});
