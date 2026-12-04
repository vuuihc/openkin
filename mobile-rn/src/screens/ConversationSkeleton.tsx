
import { useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { useTheme } from "../theme/useTheme";
import type { Palette } from "../theme/tokens";

/** The rhythm of an answer: long lines with one short line to close it. */
const BODY_WIDTHS = ["92%", "78%", "86%", "90%", "54%"] as const;

type ConversationSkeletonProps = {
  t: (key: string, params?: Record<string, string | number>) => string;
};

export default function ConversationSkeleton({
  t,
}: ConversationSkeletonProps) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  return (
    <View
      accessible
      accessibilityLabel={t("common.loading")}
      testID="conversation-skeleton"
    >
      {BODY_WIDTHS.map((width, bar) => (
        <View
          key={bar}
          style={[styles.bodyBar, { width }]}
          testID="conversation-skeleton-bar"
        />
      ))}
      <View style={styles.toolRow} testID="conversation-skeleton-tool" />
    </View>
  );
}

const makeStyles = (colors: Palette) => StyleSheet.create({
  bodyBar: {
    backgroundColor: colors.fillStrong,
    borderRadius: 4,
    height: 14,
    // The transcript's own horizontal rhythm, so the shape holds its place.
    marginHorizontal: 16,
    marginVertical: 6,
  },
  toolRow: {
    // Slightly darker than the body, as a real tool row reads above prose.
    backgroundColor: colors.fillStrong,
    borderRadius: 4,
    marginHorizontal: 16,
    marginVertical: 6,
    // The signed touch floor the real tool row takes (KIN-MOBILE-001).
    minHeight: 44,
    width: "60%",
  },
});
