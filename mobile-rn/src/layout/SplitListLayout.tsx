import { useMemo, type ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { Palette } from "../theme/tokens";
import { useTheme } from "../theme/useTheme";
import { splitFor } from "./split";
import { SplitSelectionProvider } from "./splitSelection";

export type SplitListLayoutProps = {
  width: number;
  selectedTaskId: string | null;
  emptyLabel: string;
  list: ReactNode;
  conversation: ReactNode;
};

export default function SplitListLayout({ width, selectedTaskId, emptyLabel, list, conversation }: SplitListLayoutProps) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const layout = splitFor(width);
  const split = layout.mode === "split";

  return (
    <View style={[styles.root, split && styles.row]} testID="list-layout">
      <SplitSelectionProvider value={split ? selectedTaskId : null}>
        <View
          style={[styles.listColumn, split ? { flexGrow: 0, flexShrink: 0, width: layout.listWidth } : styles.stackColumn]}
          testID={split ? "list-split-column" : "list-stack-column"}
        >
          {list}
        </View>
      </SplitSelectionProvider>
      {split ? (
        <>
          <View style={styles.divider} />
          <View key={selectedTaskId ?? "none"} style={styles.conversation} testID="list-split-conversation">
            {selectedTaskId !== null && conversation !== null ? (
              conversation
            ) : (
              <View style={styles.empty}>
                <Text style={styles.emptyText}>{emptyLabel}</Text>
              </View>
            )}
          </View>
        </>
      ) : null}
    </View>
  );
}

const makeStyles = (colors: Palette) =>
  StyleSheet.create({
    conversation: { flex: 1 },
    divider: { backgroundColor: colors.hairlineStrong, width: StyleSheet.hairlineWidth },
    empty: { alignItems: "center", flex: 1, justifyContent: "center", padding: 24 },
    emptyText: { color: colors.muted, fontSize: 15, textAlign: "center" },
    listColumn: { height: "100%", overflow: "hidden" },
    root: { backgroundColor: colors.bg, flex: 1 },
    row: { flexDirection: "row" },
    stackColumn: { flex: 1 },
  });
