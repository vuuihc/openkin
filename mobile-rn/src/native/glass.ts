
import { palette, type Scheme } from "../theme/tokens";

/** The shapes a glass surface can take. */
export type GlassSpec =
  | { kind: "liquid" }
  | {
      kind: "blur";
      intensity: number;
      tint: "systemMaterialLight" | "systemMaterialDark";
    }
  | { kind: "opaque"; color: string };

export const GLASS_FALLBACK: Record<Scheme, string> = {
  light: palette.light.elevated,
  dark: palette.dark.elevated,
};

/** The blur that leaves the conversation readable behind the sheet's text. */
const GLASS_INTENSITY = 60;

export function glassFor(opts: {
  reduceTransparency: boolean;
  platform: string;
  scheme: Scheme;
}): GlassSpec {
  if (opts.reduceTransparency || opts.platform === "android") {
    return { kind: "opaque", color: GLASS_FALLBACK[opts.scheme] };
  }
  return {
    kind: "blur",
    intensity: GLASS_INTENSITY,
    tint: opts.scheme === "dark" ? "systemMaterialDark" : "systemMaterialLight",
  };
}

const LIQUID_GLASS_IOS_MAJOR = 26;

export function liquidGlassFor(opts: {
  reduceTransparency: boolean;
  platform: string;
  version: string | number;
  scheme: Scheme;
}): GlassSpec {
  const major = Number.parseInt(String(opts.version), 10);
  if (
    !opts.reduceTransparency &&
    opts.platform === "ios" &&
    Number.isFinite(major) &&
    major >= LIQUID_GLASS_IOS_MAJOR
  ) {
    return { kind: "liquid" };
  }
  return glassFor(opts);
}
