import { useEffect, useState } from "react";
import { AccessibilityInfo, Platform, View, type StyleProp, type ViewStyle } from "react-native";
import { BlurView } from "expo-blur";
import { useTheme } from "../theme/useTheme";
import { glassFor, liquidGlassFor } from "./glass";

export type GlassSurfaceProps = { style?: StyleProp<ViewStyle>; material?: "chrome" | "composer" };

export function useReduceTransparency(): boolean {
  const [reduceTransparency, setReduceTransparency] = useState(false);
  useEffect(() => {
    let current = true;
    AccessibilityInfo.isReduceTransparencyEnabled?.()?.then((enabled) => {
      if (current) setReduceTransparency(enabled);
    }).catch(() => {});
    const sub = AccessibilityInfo.addEventListener("reduceTransparencyChanged", (enabled: boolean) => {
      if (current) setReduceTransparency(enabled);
    });
    return () => {
      current = false;
      sub?.remove?.();
    };
  }, []);
  return reduceTransparency;
}

declare const require: (id: string) => unknown;

export default function GlassSurface({ style, material = "chrome" }: GlassSurfaceProps) {
  const { scheme } = useTheme();
  const reduceTransparency = useReduceTransparency();
  const spec =
    material === "composer"
      ? liquidGlassFor({ reduceTransparency, platform: Platform.OS, version: Platform.Version, scheme })
      : glassFor({ reduceTransparency, platform: Platform.OS, scheme });

  if (spec.kind === "liquid") {
    const LiquidGlass = (require("./LiquidGlass") as { default: typeof import("./LiquidGlass").default }).default;
    return <LiquidGlass style={style} />;
  }
  if (spec.kind === "blur") return <BlurView intensity={spec.intensity} style={style} testID="glass-blur" tint={spec.tint} />;
  return <View style={[style, { backgroundColor: spec.color }]} testID="glass-opaque" />;
}
