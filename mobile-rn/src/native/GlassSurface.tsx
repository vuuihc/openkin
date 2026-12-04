
import { useEffect, useState } from "react";
import {
  AccessibilityInfo,
  Platform,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { BlurView } from "expo-blur";
import { glassFor, liquidGlassFor, type GlassSpec } from "./glass";
import { useTheme } from "../theme/useTheme";

export type GlassSurfaceProps = {
  style?: StyleProp<ViewStyle>;
  material?: "chrome" | "composer";
};

export function useReduceTransparency(): boolean {
  const [reduceTransparency, setReduceTransparency] = useState(false);

  useEffect(() => {
    let current = true;

    const answer = AccessibilityInfo.isReduceTransparencyEnabled?.();
    answer
      ?.then((enabled) => {
        if (current) setReduceTransparency(enabled);
      })
      .catch(() => {
      });

    const subscription = AccessibilityInfo.addEventListener(
      "reduceTransparencyChanged",
      (enabled: boolean) => {
        if (current) setReduceTransparency(enabled);
      },
    );

    return () => {
      current = false;
      subscription?.remove?.();
    };
  }, []);

  return reduceTransparency;
}

declare const require: (id: string) => unknown;

function loadLiquidGlass(): typeof import("./LiquidGlass").default {
  const loaded = require("./LiquidGlass") as {
    default: typeof import("./LiquidGlass").default;
  };
  return loaded.default;
}

export default function GlassSurface({
  style,
  material = "chrome",
}: GlassSurfaceProps) {
  const { scheme } = useTheme();
  const reduceTransparency = useReduceTransparency();
  const spec: GlassSpec =
    material === "composer"
      ? liquidGlassFor({
          reduceTransparency,
          platform: Platform.OS,
          version: Platform.Version,
          scheme,
        })
      : glassFor({ reduceTransparency, platform: Platform.OS, scheme });

  if (spec.kind === "liquid") {
    const LiquidGlass = loadLiquidGlass();
    return <LiquidGlass style={style} />;
  }

  if (spec.kind === "blur") {
    return (
      <BlurView
        intensity={spec.intensity}
        style={style}
        testID="glass-blur"
        tint={spec.tint}
      />
    );
  }

  return (
    <View
      style={[style, { backgroundColor: spec.color }]}
      testID="glass-opaque"
    />
  );
}
