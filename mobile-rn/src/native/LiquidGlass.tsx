
import { GlassView } from "expo-glass-effect";
import type { StyleProp, ViewStyle } from "react-native";

export type LiquidGlassProps = {
  /** Where the layer sits; the capsule clips it to its own radius. */
  style?: StyleProp<ViewStyle>;
};

export default function LiquidGlass({ style }: LiquidGlassProps) {
  return (
    <GlassView
      glassEffectStyle="regular"
      style={style}
      testID="glass-liquid"
    />
  );
}
