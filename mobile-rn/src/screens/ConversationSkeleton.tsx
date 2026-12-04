import { useMemo } from "react";
import { StyleSheet, View } from "react-native";
import type { Translate } from "../i18n";
import type { Palette } from "../theme/tokens";
import { useTheme } from "../theme/useTheme";

const BODY_WIDTHS = ["92%", "78%", "86%", "90%", "54%"] as const;

export default function ConversationSkeleton({ t }: { t: Translate }) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  return (
    <View accessible accessibilityLabel={t("common.loading")} testID="conversation-skeleton">
      {BODY_WIDTHS.map((width, bar) => (
        <View key={bar} style={[styles.bodyBar, { width }]} testID="conversation-skeleton-bar" />
      ))}
      <View style={styles.toolRow} testID="conversation-skeleton-tool" />
    </View>
  );
}

const makeStyles = (colors: Palette) =>
  StyleSheet.create({
    bodyBar: { backgroundColor: colors.fillStrong, borderRadius: 4, height: 14, marginHorizontal: 16, marginVertical: 6 },
    toolRow: { backgroundColor: colors.fillStrong, borderRadius: 4, marginHorizontal: 16, marginVertical: 6, minHeight: 44, width: "60%" },
  });
