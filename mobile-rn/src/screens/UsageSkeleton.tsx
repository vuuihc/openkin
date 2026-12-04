
import { useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { useTheme } from "../theme/useTheme";
import type { Palette } from "../theme/tokens";

type Translate = (
  key: string,
  params?: Record<string, string | number>,
) => string;

const TILES = [0, 1, 2, 3];
const ROWS = [0, 1, 2];

export default function UsageSkeleton({ t }: { t: Translate }) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  return (
    <View
      accessible
      accessibilityLabel={t("usage.loading")}
      style={styles.wrap}
      testID="usage-skeleton"
    >
      <View style={styles.tiles}>
        {TILES.map((tile) => (
          <View key={tile} style={styles.tile} testID="usage-skeleton-tile" />
        ))}
      </View>
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={styles.rows}
        testID="usage-skeleton-rows"
      >
        {ROWS.map((row) => (
          <View key={row} style={styles.bar} testID="usage-skeleton-bar" />
        ))}
      </View>
    </View>
  );
}

const makeStyles = (colors: Palette) => StyleSheet.create({
  /** The settled provider row's box, minus its two lines of text. */
  bar: {
    backgroundColor: colors.fill,
    borderColor: colors.hairlineStrong,
    borderRadius: 12,
    borderWidth: 1,
    height: 56,
  },
  rows: {
    gap: 8,
  },
  /** `ProviderUsage`'s tile: 47% of the row, same radius and fill. */
  tile: {
    backgroundColor: colors.fill,
    borderRadius: 12,
    flexBasis: "47%",
    flexGrow: 1,
    height: 74,
  },
  tiles: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12,
  },
  wrap: {
    gap: 12,
  },
});
