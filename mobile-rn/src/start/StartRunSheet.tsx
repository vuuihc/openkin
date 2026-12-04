/**
 * KIN-START-003 §4/§5/§6 — the run-settings sheet's content: Agent, model and
 * permission on three 44pt rows. Tapping a row lays that row's options over
 * the same sheet as a second layer; the sheet's body keeps one fixed height,
 * so the card never grows and the three rows stay mounted underneath.
 *
 * The rows and their layer are `RunSettingsRows`, shared with the
 * conversation's own run sheet; this body owns the start sheet's header,
 * read status, notes and Done.
 */

import { useCallback, useEffect, useRef, type ComponentRef } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { focusNode } from "../a11y/focus";
import { t as appT } from "../i18n";
import RunSettingsRows from "./RunSettingsRows";
import {
  permissionLabelKey,
  pickRunSettings,
  type RunSettings,
  type StartDevice,
  type StartReadState,
} from "./startModel";
import { useTheme } from "../theme/useTheme";
import { type Palette } from "../theme/tokens";

type Translate = (
  key: string,
  params?: Record<string, string | number>,
) => string;

export type StartRunSheetProps = {
  device: StartDevice | undefined;
  settings: RunSettings | null;
  read: StartReadState;
  recomputed: boolean;
  onChange: (next: RunSettings) => void;
  onRetry: () => void;
  onDone: () => void;
  onClose: () => void;
  /**
   * Hands the sheet shell this body's layer-first dismiss. The shell calls it
   * before closing, so ×, drag and Android back close the open layer only.
   */
  registerDismiss?: (dismiss: (() => boolean) | null) => void;
};

export default function StartRunSheet({
  device,
  settings,
  read,
  recomputed,
  onChange,
  onRetry,
  onDone,
  onClose,
  registerDismiss,
}: StartRunSheetProps) {
  const t: Translate = appT;
  const { colors } = useTheme();
  const styles = makeStyles(colors);
  const titleRef = useRef<ComponentRef<typeof Text> | null>(null);
  // The open layer's dismiss, kept beside the registration so this body's own ×
  // closes a layer before the sheet, exactly as drag and Android back do.
  const layerDismiss = useRef<(() => boolean) | null>(null);
  const registerLayerDismiss = useCallback(
    (dismiss: (() => boolean) | null) => {
      layerDismiss.current = dismiss;
      registerDismiss?.(dismiss);
    },
    [registerDismiss],
  );

  useEffect(() => {
    focusNode(titleRef);
  }, []);

  const agent =
    device?.agents.find((item) => item.id === settings?.agentId) ??
    device?.agents[0] ??
    null;
  const disabled = agent === null;

  const rows = [
    {
      key: "agent" as const,
      label: t("start.agent"),
      value: agent?.label ?? t("start.noAgents"),
      options: (device?.agents ?? []).map((item) => ({
        id: item.id,
        label: item.label,
      })),
      selectedId: settings?.agentId ?? "",
    },
    {
      key: "model" as const,
      label: t("start.model"),
      value: settings?.model || agent?.defaultModel || t("start.defaultModel"),
      options: (agent?.models ?? []).map((item) => ({ id: item, label: item })),
      selectedId: settings?.model ?? "",
    },
    {
      key: "permission" as const,
      label: t("start.permission"),
      value: t(
        permissionLabelKey(settings?.permissionMode ?? agent?.defaultPermission),
      ),
      options: (agent?.permissionModes ?? []).map((item) => ({
        id: item,
        label: t(permissionLabelKey(item)),
      })),
      selectedId: settings?.permissionMode ?? "",
    },
  ];

  function pick(row: "agent" | "model" | "permission", id: string) {
    if (settings === null || agent === null) return;
    const next = pickRunSettings(device, settings, row, id);
    if (next !== null) onChange(next);
  }

  return (
    <View testID="start-run-sheet">
      <View style={styles.header}>
        <Text
          accessibilityRole="header"
          ref={titleRef}
          style={styles.title}
          testID="start-run-title"
        >
          {t("start.runSettings")}
        </Text>
        <Pressable
          accessibilityLabel={t("app.close")}
          accessibilityRole="button"
          onPress={() => {
            if (!(layerDismiss.current?.() ?? false)) onClose();
          }}
          style={styles.close}
          testID="start-sheet-close"
        >
          <Text style={styles.closeText}>{"×"}</Text>
        </Pressable>
      </View>

      {read === "failed" ? (
        <View style={styles.status}>
          <Text style={styles.warn}>{t("start.refreshFailed")}</Text>
          <Pressable
            accessibilityRole="button"
            onPress={onRetry}
            style={styles.retry}
            testID="start-run-retry"
          >
            <Text style={styles.retryText}>{t("common.retry")}</Text>
          </Pressable>
        </View>
      ) : null}
      {read === "offline" ? (
        <Text style={styles.note}>{t("start.stale")}</Text>
      ) : null}

      <RunSettingsRows
        disabled={disabled}
        onPick={pick}
        read={read}
        registerDismiss={registerLayerDismiss}
        rows={rows}
      >
        {disabled ? (
          <Text style={styles.note} testID="start-run-disabled-reason">
            {t("start.noAgents")}
          </Text>
        ) : null}
        {recomputed ? (
          <Text style={styles.note} testID="start-run-recomputed">
            {t("start.defaultsApplied")}
          </Text>
        ) : null}
        <Text style={styles.note}>{t("start.runSettingsHint")}</Text>

        <Pressable
          accessibilityRole="button"
          onPress={onDone}
          style={({ pressed }) => [styles.done, pressed && styles.pressed]}
          testID="start-run-done"
        >
          <Text style={styles.doneText}>{t("start.done")}</Text>
        </Pressable>
      </RunSettingsRows>
    </View>
  );
}

const makeStyles = (colors: Palette) =>
  StyleSheet.create({
    close: {
      alignItems: "center",
      justifyContent: "center",
      minHeight: 44,
      minWidth: 44,
    },
    closeText: { color: colors.muted, fontSize: 22, lineHeight: 26, },
    done: {
      alignItems: "center",
      backgroundColor: colors.blue,
      borderRadius: 12,
      justifyContent: "center",
      marginTop: 8,
      minHeight: 52,
      paddingHorizontal: 16,
    },
    doneText: { color: colors.onStatus, fontSize: 16, fontWeight: "600", },
    header: {
      alignItems: "center",
      flexDirection: "row",
      gap: 8,
      justifyContent: "space-between",
      minHeight: 44,
    },
    note: { color: colors.muted, fontSize: 13, paddingVertical: 6, },
    pressed: { opacity: 0.85, },
    retry: {
      alignItems: "center",
      justifyContent: "center",
      minHeight: 44,
      minWidth: 44,
      paddingHorizontal: 8,
    },
    retryText: { color: colors.blueInk, fontSize: 15, fontWeight: "600", },
    status: { paddingTop: 4, },
    title: { color: colors.text, flex: 1, fontSize: 18, fontWeight: "700", },
    warn: { color: colors.orangeInk, fontSize: 14, paddingVertical: 6, },
  });
