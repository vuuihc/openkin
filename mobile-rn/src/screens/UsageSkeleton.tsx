import { useMemo } from "react";
import { StyleSheet, View } from "react-native";
import type { Translate } from "../i18n";
import type { Palette } from "../theme/tokens";
import { useTheme } from "../theme/useTheme";

export default function UsageSkeleton({ t }: { t: Translate }) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  return (
    <View accessible accessibilityLabel={t("usage.loading")} style={styles.wrap} testID="usage-skeleton">
      <View style={styles.tiles}>
        {[0, 1, 2, 3].map((tile) => (
          <View key={tile} style={styles.tile} testID="usage-skeleton-tile" />
        ))}
      </View>
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.rows} testID="usage-skeleton-rows">
        {[0, 1, 2].map((row) => (
          <View key={row} style={styles.bar} testID="usage-skeleton-bar" />
        ))}
      </View>
    </View>
  );
}

const makeStyles = (colors: Palette) =>
  StyleSheet.create({
    bar: { backgroundColor: colors.fill, borderColor: colors.hairlineStrong, borderRadius: 12, borderWidth: 1, height: 56 },
    rows: { gap: 8 },
    tile: { backgroundColor: colors.fill, borderRadius: 12, flexBasis: "47%", flexGrow: 1, height: 74 },
    tiles: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
    wrap: { gap: 12 },
  });
