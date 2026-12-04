import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { AccessibilityInfo, findNodeHandle } from "react-native";
import { focusNode } from "./focus";

jest.mock("react-native", () => ({ AccessibilityInfo: { setAccessibilityFocus: jest.fn() }, findNodeHandle: jest.fn() }));
const findHandle = jest.mocked(findNodeHandle);
const setFocus = jest.mocked(AccessibilityInfo.setAccessibilityFocus);

describe("KIN-MOBILE-001 R5 reader focus seam", () => {
  beforeEach(() => {
    findHandle.mockReset();
    setFocus.mockReset();
  });

  it("KIN-MOBILE-001 R5: a null ref or handleless node focuses nothing and returns false", () => {
    findHandle.mockReturnValue(undefined);
    for (const ref of [null, undefined, { current: null }, { current: { props: {} } }]) expect(focusNode(ref)).toBe(false);
    expect(findHandle).toHaveBeenCalledTimes(1);
    expect(setFocus).not.toHaveBeenCalled();
  });

  it("KIN-MOBILE-001 R5: a mounted node is focused through its handle", () => {
    findHandle.mockReturnValue(42);
    const ref = { current: { props: { testID: "result:approval:a1" } } };
    expect(focusNode(ref)).toBe(true);
    expect(findHandle).toHaveBeenCalledWith(ref.current);
    expect(setFocus).toHaveBeenCalledWith(42);
  });
});
