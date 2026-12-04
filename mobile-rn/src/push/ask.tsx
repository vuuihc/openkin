import { useMemo } from "react";
import { Modal, Pressable, StyleSheet, Text, View } from "react-native";
import type { Translate } from "../i18n";
import { radius, scrim, spacing, type, type Palette } from "../theme/tokens";
import { useTheme } from "../theme/useTheme";

export type PushAskStatus = "undetermined" | "denied" | "failed";

export type PushAskSheetProps = {
  visible: boolean;
  status: PushAskStatus;
  busy?: boolean;
  t: Translate;
  onEnable: () => void;
  onDismiss: () => void;
  onOpenSettings: () => void;
};

export default function PushAskSheet({ visible, status, busy = false, t, onEnable, onDismiss, onOpenSettings }: PushAskSheetProps) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const primary =
    status === "denied"
      ? { label: t("settings.push.openSettings"), action: onOpenSettings }
      : { label: t(busy ? "settings.push.enabling" : "settings.push.enable"), action: onEnable };
  const message = t(status === "denied" ? "settings.push.denied" : status === "failed" ? "settings.push.failed" : "settings.push.prompt");

  return (
    <Modal animationType="fade" onRequestClose={onDismiss} testID="push-ask" transparent visible={visible}>
      <View style={styles.root}>
        <Pressable accessibilityLabel={t("app.close")} accessibilityRole="button" onPress={onDismiss} style={styles.scrim} testID="push-ask-scrim" />
        <View accessibilityViewIsModal style={styles.card} testID="push-ask-card">
          <Text style={styles.heading}>{t("settings.push.heading")}</Text>
          <Text style={styles.message}>{message}</Text>
          <Pressable accessibilityRole="button" disabled={busy} onPress={primary.action} style={[styles.primary, busy && styles.primaryBusy]} testID="push-ask-primary">
            <Text style={styles.primaryLabel}>{primary.label}</Text>
          </Pressable>
          <Pressable accessibilityRole="button" onPress={onDismiss} style={styles.dismiss} testID="push-ask-dismiss">
            <Text style={styles.dismissLabel}>{t("app.close")}</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const makeStyles = (colors: Palette) =>
  StyleSheet.create({
    card: { backgroundColor: colors.panel, borderTopLeftRadius: radius.sheet, borderTopRightRadius: radius.sheet, paddingBottom: spacing.xxl, paddingHorizontal: spacing.xl, paddingTop: spacing.xl },
    dismiss: { alignItems: "center", justifyContent: "center", marginTop: spacing.sm, minHeight: 44, minWidth: 44, paddingHorizontal: spacing.lg },
    dismissLabel: { ...type.body, color: colors.secondary },
    heading: { ...type.navTitle, color: colors.text },
    message: { ...type.body, color: colors.secondary, marginTop: spacing.sm },
    primary: { alignItems: "center", backgroundColor: colors.blue, borderRadius: radius.card, justifyContent: "center", marginTop: spacing.xl, minHeight: 44, minWidth: 44, paddingHorizontal: spacing.lg },
    primaryBusy: { opacity: 0.6 },
    primaryLabel: { ...type.navTitle, color: colors.onBrand },
    root: { flex: 1, justifyContent: "flex-end" },
    scrim: { backgroundColor: scrim, bottom: 0, left: 0, position: "absolute", right: 0, top: 0 },
  });
