import { describe, expect, it } from "vitest";
import { dropSessionCache, taskIdFromPathname, touchSessionCache } from "./sessionCache";

describe("sessionCache", () => {
  it("promotes/inserts/caps/drops cache ids and parses task pathnames", () => {
    expect(touchSessionCache(["a", "b", "c"], "b")).toEqual(["b", "a", "c"]);
    expect(touchSessionCache(["1", "2", "3", "4", "5", "6", "7", "8"], "9", 8)).toEqual(["9", "1", "2", "3", "4", "5", "6", "7"]);
    expect(touchSessionCache(["a"], "")).toEqual(["a"]);
    expect(dropSessionCache(["a", "b"], "a")).toEqual(["b"]);

    expect([
      taskIdFromPathname("/tasks/abc"),
      taskIdFromPathname("/tasks/abc/"),
      taskIdFromPathname("/tasks/a%2Fb"),
      taskIdFromPathname("/tasks"),
      taskIdFromPathname("/new"),
    ]).toEqual(["abc", "abc", "a/b", null, null]);
  });
});
