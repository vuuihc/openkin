import type { ReactNode } from "react";
import { Platform, Pressable, StyleSheet, Text, View, type StyleProp, type TextStyle, type ViewStyle } from "react-native";
import type { Palette } from "../theme/tokens";

export const MONO = Platform.select({ ios: "Menlo", default: "monospace" });

export function StatusDot({ size, color, testID }: { size: number; color: string; testID?: string }) {
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ backgroundColor: color, borderRadius: size / 2, height: size, width: size }}
      testID={testID}
    />
  );
}

export function RetryButton({
  label,
  onPress,
  testID,
  accessibilityLabel,
  style,
  textStyle,
}: {
  label: string;
  onPress: () => void;
  testID?: string;
  accessibilityLabel?: string;
  style?: StyleProp<ViewStyle>;
  textStyle?: StyleProp<TextStyle>;
}) {
  return (
    <Pressable
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="button"
      onPress={onPress}
      style={[base.touch, style]}
      testID={testID}
    >
      <Text style={textStyle}>{label}</Text>
    </Pressable>
  );
}

export function EmptyState({
  colors,
  title,
  hints,
  children,
}: {
  colors: Palette;
  title: string;
  hints?: ReadonlyArray<string | null | undefined>;
  children?: ReactNode;
}) {
  return (
    <View style={base.empty}>
      <Text style={[base.emptyTitle, { color: colors.text }]}>{title}</Text>
      {hints?.map((hint, i) =>
        hint ? (
          <Text key={i} style={[base.emptyHint, { color: colors.muted }]}>
            {hint}
          </Text>
        ) : null,
      )}
      {children}
    </View>
  );
}

const base = StyleSheet.create({
  empty: { alignItems: "center", gap: 8, padding: 24 },
  emptyHint: { fontSize: 14, textAlign: "center" },
  emptyTitle: { fontSize: 16, fontWeight: "600" },
  touch: { alignItems: "center", justifyContent: "center", minHeight: 44, minWidth: 44 },
});
