import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { renderHook } from "@testing-library/react-native";
import { useColorScheme } from "react-native";
import { palette } from "./tokens";
import { useTheme } from "./useTheme";

jest.mock("react-native/Libraries/Utilities/useColorScheme", () => ({ __esModule: true, default: jest.fn() }));
const systemScheme = jest.mocked(useColorScheme) as jest.MockedFunction<() => ReturnType<typeof useColorScheme> | undefined>;

describe("KIN-MOBILE-002 R1a useTheme", () => {
  beforeEach(() => { systemScheme.mockReset(); });

  it.each([
    ["dark", "dark"],
    ["light", "light"],
    [null, "light"],
    [undefined, "light"],
  ] as const)("KIN-MOBILE-002 R1a theme: scheme %s resolves to %s", async (input, expected) => {
    systemScheme.mockReturnValue(input);
    const { result } = await renderHook(() => useTheme());
    expect(result.current.scheme).toBe(expected);
    expect(result.current.colors).toBe(palette[expected]);
    expect(result.current.spacing).toEqual({ xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 24, xxxl: 32 });
    expect(result.current.radius).toEqual({ bubble: 10, card: 12, sheet: 20, composer: 22 });
    expect(result.current.type.mono).toEqual({ fontSize: 12, fontWeight: "400", fontFamily: "Menlo" });
    expect(result.current.type.mono).not.toEqual(result.current.type.caption);
  });
});
