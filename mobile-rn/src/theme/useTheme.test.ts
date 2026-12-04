import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { renderHook } from "@testing-library/react-native";
import { useColorScheme } from "react-native";
import { palette, type Scheme } from "./tokens";
import { useTheme } from "./useTheme";

jest.mock("react-native/Libraries/Utilities/useColorScheme", () => ({
  __esModule: true,
  default: jest.fn(),
}));

const systemScheme = jest.mocked(useColorScheme) as jest.MockedFunction<
  () => ReturnType<typeof useColorScheme> | undefined
>;

type RGB = [number, number, number];

/** A palette value as three channels: the two spellings R1a ports. */
function channels(value: string): RGB {
  const hex = /^#([0-9a-f]{6})$/i.exec(value);
  if (hex) {
    const n = parseInt(hex[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const rgb = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(value);
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  throw new Error(`${value} is not a colour this check can measure`);
}

function channel(c: number): number {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
}

function luminance([r, g, b]: RGB): number {
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** WCAG 2.x contrast, 1–21. */
function contrast(a: RGB, b: RGB): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe("KIN-MOBILE-002 R1a theme", () => {
  beforeEach(() => {
    systemScheme.mockReset();
  });

  it("KIN-MOBILE-002 R1a theme: dark resolves to the dark palette", async () => {
    systemScheme.mockReturnValue("dark");

    const { result } = await renderHook(() => useTheme());

    expect(result.current.scheme).toBe("dark");
    expect(result.current.colors).toBe(palette.dark);
    expect(result.current.spacing).toEqual({ xs: 4, sm: 8, md: 12, lg: 16, xl: 20, xxl: 24, xxxl: 32 });
    expect(result.current.radius).toEqual({ bubble: 10, card: 12, sheet: 20, composer: 22 });
  });

  it("KIN-MOBILE-002 R1a theme: light resolves to the light palette", async () => {
    systemScheme.mockReturnValue("light");

    const { result } = await renderHook(() => useTheme());

    expect(result.current.scheme).toBe("light");
    expect(result.current.colors).toBe(palette.light);
  });

  it("KIN-MOBILE-002 R1a theme: mono is a monospace role", async () => {
    systemScheme.mockReturnValue("dark");

    const { result } = await renderHook(() => useTheme());

    expect(result.current.type.mono).toEqual({
      fontSize: 12,
      fontWeight: "400",
      fontFamily: "Menlo",
    });
    expect(result.current.type.mono).not.toEqual(result.current.type.caption);
  });

  it("KIN-MOBILE-002 R1a theme: no system preference resolves to light", async () => {
    for (const none of [null, undefined]) {
      systemScheme.mockReturnValue(none);
      const { result } = await renderHook(() => useTheme());
      expect(result.current.scheme).toBe("light");
      expect(result.current.colors).toBe(palette.light);
    }
  });

  it("KIN-MOBILE-002 R1a theme: every ink step clears 4.5:1 on its background", () => {
    const expected: Record<Scheme, { text: number; muted: number }> = {
      dark: { text: 16.0, muted: 6.1 },
      light: { text: 17.0, muted: 6.6 },
    };
    for (const scheme of ["dark", "light"] as const) {
      const colors = palette[scheme];
      for (const role of ["text", "secondary", "muted"] as const) {
        const ratio = contrast(channels(colors[role]), channels(colors.bg));
        expect({ scheme, role, passes: ratio >= 4.5 }).toEqual({ scheme, role, passes: true });
      }
      expect(contrast(channels(colors.text), channels(colors.bg))).toBeCloseTo(
        expected[scheme].text,
        1,
      );
      expect(contrast(channels(colors.muted), channels(colors.bg))).toBeCloseTo(
        expected[scheme].muted,
        1,
      );
    }
  });
});
