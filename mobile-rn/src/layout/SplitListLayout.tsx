import { useMemo } from "react";
import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import { splitFor } from "./split";
import { SplitSelectionProvider } from "./splitSelection";
import { useTheme } from "../theme/useTheme";
import type { Palette } from "../theme/tokens";

export type SplitListLayoutProps = {
  /** The window width in points, straight from the platform. */
  width: number;
  /** The task id in the URL, or null when no conversation is open. */
  selectedTaskId: string | null;
  /** The empty pane's sentence, already translated by the caller. */
  emptyLabel: string;
  /** The conversation list; rendered at 304pt in split mode. */
  list: ReactNode;
  /** The conversation for `selectedTaskId`; ignored while it is null. */
  conversation: ReactNode;
};

export default function SplitListLayout({
  width,
  selectedTaskId,
  emptyLabel,
  list,
  conversation,
}: SplitListLayoutProps) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const layout = splitFor(width);
  const split = layout.mode === "split";

  return (
    <View style={[styles.root, split && styles.row]} testID="list-layout">
      {/*
        The provider stays mounted in both modes with `null` below 768: the
        list column keeps one host tree, so crossing the boundary on rotation
        does not remount the list (and lose its scroll), and the phone stack
        is never marked. In split mode the list learns the id the right pane
        is keyed by, so the open row can show it (KIN-MOBILE-001 R3).
      */}
      <SplitSelectionProvider value={split ? selectedTaskId : null}>
        <View
          style={[
            styles.listColumn,
            split
              ? { flexGrow: 0, flexShrink: 0, width: layout.listWidth }
              : styles.stackColumn,
          ]}
          testID={split ? "list-split-column" : "list-stack-column"}
        >
          {list}
        </View>
      </SplitSelectionProvider>
      {split ? (
        <>
          <View style={styles.divider} />
          <View
            key={selectedTaskId ?? "none"}
            style={styles.conversation}
            testID="list-split-conversation"
          >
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

const makeStyles = (colors: Palette) => StyleSheet.create({
  conversation: {
    flex: 1,
  },
  divider: {
    backgroundColor: colors.hairlineStrong,
    width: StyleSheet.hairlineWidth,
  },
  empty: {
    alignItems: "center",
    flex: 1,
    justifyContent: "center",
    padding: 24,
  },
  emptyText: {
    color: colors.muted,
    fontSize: 15,
    textAlign: "center",
  },
  listColumn: {
    height: "100%",
    overflow: "hidden",
  },
  root: {
    backgroundColor: colors.bg,
    flex: 1,
  },
  stackColumn: {
    flex: 1,
  },
  row: {
    flexDirection: "row",
  },
});
