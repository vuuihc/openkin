import type { ComponentRef, ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import type { Translate } from "../i18n";
import { RetryButton } from "../screens/ui";
import { type Palette } from "../theme/tokens";
import type { StartReadState } from "./startModel";

export function StartSheetHeader({
  title,
  titleRef,
  titleTestID,
  onClose,
  styles,
  t,
}: {
  title: string;
  titleRef: React.RefObject<ComponentRef<typeof Text> | null>;
  titleTestID: string;
  onClose: () => void;
  styles: StartSheetStyles;
  t: Translate;
}) {
  return (
    <View style={styles.header}>
      <Text accessibilityRole="header" ref={titleRef} style={styles.title} testID={titleTestID}>
        {title}
      </Text>
      <Pressable
        accessibilityLabel={t("app.close")}
        accessibilityRole="button"
        onPress={onClose}
        style={styles.close}
        testID="start-sheet-close"
      >
        <Text style={styles.closeText}>{"×"}</Text>
      </Pressable>
    </View>
  );
}

export function StartSheetStatus({
  read,
  failedText,
  offlineText,
  retryTestID,
  onRetry,
  loadingSlot,
  styles,
  t,
}: {
  read: StartReadState;
  failedText: string;
  offlineText: string;
  retryTestID: string;
  onRetry: () => void;
  loadingSlot?: ReactNode;
  styles: StartSheetStyles;
  t: Translate;
}) {
  return (
    <>
      {read === "loading" ? loadingSlot : null}
      {read === "failed" ? (
        <View style={styles.status}>
          <Text style={styles.warn}>{failedText}</Text>
          <RetryButton label={t("common.retry")} onPress={onRetry} style={styles.retry} testID={retryTestID} textStyle={styles.retryText} />
        </View>
      ) : null}
      {read === "offline" ? <Text style={styles.note}>{offlineText}</Text> : null}
    </>
  );
}

export const makeStartSheetStyles = (colors: Palette) =>
  StyleSheet.create({
    close: { alignItems: "center", justifyContent: "center", minHeight: 44, minWidth: 44 },
    closeText: { color: colors.muted, fontSize: 22, lineHeight: 26 },
    current: { color: colors.blueInk, fontSize: 12, fontWeight: "600" },
    header: { alignItems: "center", flexDirection: "row", gap: 8, justifyContent: "space-between", minHeight: 44 },
    note: { color: colors.muted, fontSize: 13, paddingVertical: 6 },
    pressed: { opacity: 0.85 },
    primary: { alignItems: "center", backgroundColor: colors.blue, borderRadius: 12, justifyContent: "center", marginTop: 8, minHeight: 52, paddingHorizontal: 16 },
    primaryOff: { backgroundColor: colors.fillStrong },
    primaryText: { color: colors.onStatus, fontSize: 16, fontWeight: "600" },
    primaryTextOff: { color: colors.muted, fontSize: 16, fontWeight: "600" },
    retry: { alignItems: "center", justifyContent: "center", minHeight: 44, minWidth: 44, paddingHorizontal: 8 },
    retryText: { color: colors.blueInk, fontSize: 15, fontWeight: "600" },
    row: { alignItems: "center", borderRadius: 10, flexDirection: "row", gap: 8, marginTop: 8, minHeight: 52, paddingHorizontal: 12, paddingVertical: 8 },
    rowLabel: { color: colors.text, fontSize: 15, fontWeight: "600" },
    rowSelected: { backgroundColor: colors.fillStrong },
    sectionTitle: { color: colors.muted, fontSize: 12, letterSpacing: 0.6, textTransform: "uppercase" },
    status: { paddingTop: 4 },
    title: { color: colors.text, flex: 1, fontSize: 18, fontWeight: "700" },
    warn: { color: colors.orangeInk, fontSize: 14, paddingVertical: 6 },
  });

export type StartSheetStyles = ReturnType<typeof makeStartSheetStyles>;
