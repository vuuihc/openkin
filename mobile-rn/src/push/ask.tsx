/**
 * KIN-MOBILE-001 §8 / R7 — the one-time notification ask.
 *
 * Presentational only: it draws the sheet, the signed `settings.push.*` copy,
 * the one primary action and the dismiss. It never reads the Keychain, never
 * touches a notification module, and never asks the system for anything — the
 * container (`askGate.tsx`) owns those, and the system dialog may only follow
 * the person's tap on the primary control (TASTE: never prompt on load).
 *
 * Three honest states: `undetermined` offers 开启通知; `denied` opens system
 * settings because iOS will not show its dialog again; `failed` retries. The
 * card is modal to assistive tech and every action meets 44pt.
 */

import { useMemo } from "react";
import { Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { useTheme } from "../theme/useTheme";
import { radius, scrim, spacing, type } from "../theme/tokens";
import type { Palette } from "../theme/tokens";

type Translate = (
  key: string,
  params?: Record<string, string | number>,
) => string;

export type PushAskStatus = "undetermined" | "denied" | "failed";

export type PushAskSheetProps = {
  visible: boolean;
  status: PushAskStatus;
  /** A registration is in flight; the primary reports it and stops accepting taps. */
  busy?: boolean;
  t: Translate;
  onEnable: () => void;
  onDismiss: () => void;
  onOpenSettings: () => void;
};

export default function PushAskSheet({
  visible,
  status,
  busy = false,
  t,
  onEnable,
  onDismiss,
  onOpenSettings,
}: PushAskSheetProps) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);

  // One primary action at a time: a denied permission cannot be asked again,
  // so it is offered settings; everything else is the ask (or its retry).
  const primary =
    status === "denied"
      ? { label: t("settings.push.openSettings"), action: onOpenSettings }
      : {
          label: busy ? t("settings.push.enabling") : t("settings.push.enable"),
          action: onEnable,
        };
  const message =
    status === "denied"
      ? t("settings.push.denied")
      : status === "failed"
        ? t("settings.push.failed")
        : t("settings.push.prompt");

  return (
    <Modal
      animationType="fade"
      onRequestClose={onDismiss}
      testID="push-ask"
      transparent
      visible={visible}
    >
      <View style={styles.root}>
        <Pressable
          accessibilityLabel={t("app.close")}
          accessibilityRole="button"
          onPress={onDismiss}
          style={styles.scrim}
          testID="push-ask-scrim"
        />
        <View
          accessibilityViewIsModal
          style={styles.card}
          testID="push-ask-card"
        >
          <Text style={styles.heading}>{t("settings.push.heading")}</Text>
          <Text style={styles.message}>{message}</Text>
          <Pressable
            accessibilityRole="button"
            disabled={busy}
            onPress={primary.action}
            style={[styles.primary, busy ? styles.primaryBusy : null]}
            testID="push-ask-primary"
          >
            <Text style={styles.primaryLabel}>{primary.label}</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            onPress={onDismiss}
            style={styles.dismiss}
            testID="push-ask-dismiss"
          >
            <Text style={styles.dismissLabel}>{t("app.close")}</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const makeStyles = (colors: Palette) =>
  StyleSheet.create({
    root: {
      flex: 1,
      justifyContent: "flex-end",
    },
    scrim: {
      backgroundColor: scrim,
      bottom: 0,
      left: 0,
      position: "absolute",
      right: 0,
      top: 0,
    },
    card: {
      backgroundColor: colors.panel,
      borderTopLeftRadius: radius.sheet,
      borderTopRightRadius: radius.sheet,
      paddingBottom: spacing.xxl,
      paddingHorizontal: spacing.xl,
      paddingTop: spacing.xl,
    },
    heading: {
      ...type.navTitle,
      color: colors.text,
    },
    message: {
      ...type.body,
      color: colors.secondary,
      marginTop: spacing.sm,
    },
    primary: {
      alignItems: "center",
      backgroundColor: colors.blue,
      borderRadius: radius.card,
      justifyContent: "center",
      marginTop: spacing.xl,
      minHeight: 44,
      minWidth: 44,
      paddingHorizontal: spacing.lg,
    },
    primaryBusy: {
      opacity: 0.6,
    },
    primaryLabel: {
      ...type.navTitle,
      color: colors.onBrand,
    },
    dismiss: {
      alignItems: "center",
      justifyContent: "center",
      marginTop: spacing.sm,
      minHeight: 44,
      minWidth: 44,
      paddingHorizontal: spacing.lg,
    },
    dismissLabel: {
      ...type.body,
      color: colors.secondary,
    },
  });
