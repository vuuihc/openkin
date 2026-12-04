/**
 * KIN-CONTINUE-001 §5 — the open conversation's run settings on the new-chat
 * sheet's three rows; a pick edits the next prompt only.
 */

import { useCallback, useEffect, useRef, type ComponentRef } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { focusNode } from "../a11y/focus";
import StartSheet from "../start/StartSheet";
import RunSettingsRows, {
  type RunSettingsRowSpec,
} from "../start/RunSettingsRows";
import {
  permissionLabelKey,
  pickRunSettings,
  type RunSettings,
  type StartDevice,
} from "../start/startModel";
import { useTheme } from "../theme/useTheme";
import { type Palette } from "../theme/tokens";

type Translate = (
  key: string,
  params?: Record<string, string | number>,
) => string;

export type ThreadRunSheetProps = {
  visible: boolean;
  /** The displayed values: the reader's pick, else the task's own. */
  settings: RunSettings | null;
  /** The machine that runs this task, with the agents it offers. */
  device: StartDevice | undefined;
  onChange: (next: RunSettings) => void;
  onClose: () => void;
  t: Translate;
};

export default function ThreadRunSheet({
  visible,
  settings,
  device,
  onChange,
  onClose,
  t,
}: ThreadRunSheetProps) {
  const { colors } = useTheme();
  const styles = makeStyles(colors);
  const titleRef = useRef<ComponentRef<typeof Text> | null>(null);
  // × and the shell's drag/back close the open layer before the sheet.
  const layerDismiss = useRef<(() => boolean) | null>(null);
  const registerLayerDismiss = useCallback(
    (dismiss: (() => boolean) | null) => {
      layerDismiss.current = dismiss;
    },
    [],
  );

  useEffect(() => {
    if (visible) focusNode(titleRef);
  }, [visible]);

  const agent =
    device?.agents.find((item) => item.id === settings?.agentId) ?? null;
  const agentOptions = (device?.agents ?? []).map((item) => ({
    id: item.id,
    label: item.label,
  }));
  const modelOptions = (agent?.models ?? []).map((item) => ({
    id: item,
    label: item,
  }));
  const permissionOptions = (agent?.permissionModes ?? []).map((item) => ({
    id: item,
    label: t(permissionLabelKey(item)),
  }));

  const rows: RunSettingsRowSpec[] = [
    {
      key: "agent",
      label: t("start.agent"),
      value: agent?.label ?? settings?.agentId ?? t("start.loading"),
      options: agentOptions,
      selectedId: settings?.agentId ?? "",
      readOnly: agentOptions.length === 0,
    },
    {
      key: "model",
      label: t("start.model"),
      value: settings?.model || agent?.defaultModel || t("start.defaultModel"),
      options: modelOptions,
      selectedId: settings?.model ?? "",
      readOnly: modelOptions.length === 0,
    },
    {
      key: "permission",
      label: t("start.permission"),
      value: t(
        permissionLabelKey(settings?.permissionMode ?? agent?.defaultPermission),
      ),
      options: permissionOptions,
      selectedId: settings?.permissionMode ?? "",
      readOnly: permissionOptions.length === 0,
    },
  ];
  const switchable = rows.some((row) => !row.readOnly);

  function pick(row: "agent" | "model" | "permission", id: string) {
    // A new agent's catalogue decides what still exists; no silent carry-over.
    const next = pickRunSettings(device, settings, row, id);
    if (next !== null) onChange(next);
  }

  return (
    <StartSheet
      dismiss={() => layerDismiss.current?.() ?? false}
      onClose={onClose}
      t={t}
      visible={visible}
    >
      <View testID="thread-run-sheet">
        <View style={styles.header}>
          <Text
            accessibilityRole="header"
            ref={titleRef}
            style={styles.title}
            testID="thread-run-title"
          >
            {t("chat.runSettingsEntry")}
          </Text>
          <Pressable
            accessibilityLabel={t("app.close")}
            accessibilityRole="button"
            onPress={() => {
              if (!(layerDismiss.current?.() ?? false)) onClose();
            }}
            style={styles.close}
            testID="thread-run-close"
          >
            <Text style={styles.closeText}>{"×"}</Text>
          </Pressable>
        </View>

        <RunSettingsRows
          onPick={pick}
          read={settings === null ? "loading" : "ready"}
          registerDismiss={registerLayerDismiss}
          rows={rows}
          testIDPrefix="thread"
        >
          <Text style={styles.note}>{t("chat.runSettingsHint")}</Text>
          {switchable ? null : (
            <Text style={styles.note} testID="thread-run-readonly-reason">
              {t("chat.runSettingsUnavailable")}
            </Text>
          )}
        </RunSettingsRows>
      </View>
    </StartSheet>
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
    header: {
      alignItems: "center",
      flexDirection: "row",
      gap: 8,
      justifyContent: "space-between",
      minHeight: 44,
    },
    note: { color: colors.muted, fontSize: 13, paddingVertical: 6, },
    title: { color: colors.text, flex: 1, fontSize: 18, fontWeight: "700", },
  });
