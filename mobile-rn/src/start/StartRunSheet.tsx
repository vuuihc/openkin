/**
 * KIN-START-003 §4/§5/§6 — the run-settings sheet's content: Agent, model and
 * permission on three 44pt rows. Tapping a row lays that row's options over
 * the same sheet as a second layer; the sheet's body keeps one fixed height,
 * so the card never grows and the three rows stay mounted underneath.
 *
 * Content only; `StartScreen` owns the one `StartSheet` shell and mounts this
 * body while the sheet is open.
 */

import { useEffect, useRef, useState, type ComponentRef } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { focusNode } from "../a11y/focus";
import { t as appT } from "../i18n";
import {
  permissionLabelKey,
  runSettingsForAgent,
  type RunSettings,
  type StartDevice,
  type StartReadState,
} from "./startModel";
import { useTheme } from "../theme/useTheme";
import { radius, type Palette } from "../theme/tokens";

type Translate = (
  key: string,
  params?: Record<string, string | number>,
) => string;

/** Fixed body height: a second layer overlays it, it never resizes the card. */
export const RUN_SHEET_BODY_HEIGHT = 380;

type RowKey = "agent" | "model" | "permission";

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
  const agentRowRef = useRef<ComponentRef<typeof View> | null>(null);
  const modelRowRef = useRef<ComponentRef<typeof View> | null>(null);
  const permissionRowRef = useRef<ComponentRef<typeof View> | null>(null);
  const rowRefs = {
    agent: agentRowRef,
    model: modelRowRef,
    permission: permissionRowRef,
  };
  const firstOptionRef = useRef<ComponentRef<typeof View> | null>(null);
  const [layer, setLayer] = useState<RowKey | null>(null);

  useEffect(() => {
    focusNode(titleRef);
  }, []);

  useEffect(() => {
    if (layer !== null) focusNode(firstOptionRef);
  }, [layer]);

  /**
   * KIN-START-003 §4/§5: while a layer is open the sheet's dismissals close
   * that layer and return focus to the row that opened it; the sheet stays.
   * Returns false when there was no layer, so the shell closes normally.
   */
  function dismissLayer(): boolean {
    if (layer === null) return false;
    setLayer(null);
    focusNode(rowRefs[layer]);
    return true;
  }

  useEffect(() => {
    registerDismiss?.(dismissLayer);
    return () => registerDismiss?.(null);
  }, [layer, registerDismiss]);

  const agent =
    device?.agents.find((item) => item.id === settings?.agentId) ??
    device?.agents[0] ??
    null;
  const disabled = agent === null;

  const rows: {
    key: RowKey;
    label: string;
    value: string;
    options: { id: string; label: string }[];
  }[] = [
    {
      key: "agent",
      label: t("start.agent"),
      value: agent?.label ?? t("start.noAgents"),
      options: (device?.agents ?? []).map((item) => ({
        id: item.id,
        label: item.label,
      })),
    },
    {
      key: "model",
      label: t("start.model"),
      value: settings?.model || agent?.defaultModel || t("start.defaultModel"),
      options: (agent?.models ?? []).map((item) => ({ id: item, label: item })),
    },
    {
      key: "permission",
      label: t("start.permission"),
      value: t(
        permissionLabelKey(settings?.permissionMode ?? agent?.defaultPermission),
      ),
      options: (agent?.permissionModes ?? []).map((item) => ({
        id: item,
        label: t(permissionLabelKey(item)),
      })),
    },
  ];
  const open = rows.find((row) => row.key === layer) ?? null;

  function pick(row: RowKey, id: string) {
    if (settings === null || agent === null) return;
    if (row === "agent") {
      const next = device?.agents.find((item) => item.id === id);
      if (!next) return;
      onChange(runSettingsForAgent(next, settings));
    } else if (row === "model") {
      onChange({ ...settings, model: id });
    } else {
      onChange({ ...settings, permissionMode: id });
    }
    setLayer(null);
    focusNode(rowRefs[row]);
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
            if (!dismissLayer()) onClose();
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

      <View
        style={[styles.body, { height: RUN_SHEET_BODY_HEIGHT }]}
        testID="start-run-sheet-body"
      >
        {rows.map((row) => (
          <Pressable
            accessibilityLabel={`${row.label}: ${row.value}`}
            accessibilityRole="button"
            accessibilityState={{ disabled }}
            disabled={disabled}
            key={row.key}
            onPress={() => setLayer(row.key)}
            ref={rowRefs[row.key]}
            style={({ pressed }) => [
              styles.row,
              disabled && styles.rowDisabled,
              pressed && styles.pressed,
            ]}
            testID={`start-row-${row.key}`}
          >
            <Text style={styles.rowLabel}>{row.label}</Text>
            <Text numberOfLines={1} style={styles.rowValue}>
              {read === "loading"
                ? `${row.value} · ${t("start.loading")}`
                : row.value}
            </Text>
            <Text style={styles.chevron}>{">"}</Text>
          </Pressable>
        ))}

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

        {open !== null ? (
          <ScrollView
            contentContainerStyle={styles.layerBody}
            style={styles.layer}
            testID="start-run-layer"
          >
            <Text style={styles.layerTitle}>{open.label}</Text>
            {open.options.length === 0 ? (
              <Text style={styles.note}>{t("start.optionsEmpty")}</Text>
            ) : (
              open.options.map((option, index) => {
                const selected =
                  open.key === "agent"
                    ? option.id === settings?.agentId
                    : open.key === "model"
                      ? option.id === settings?.model
                      : option.id === settings?.permissionMode;
                return (
                  <Pressable
                    accessibilityLabel={`${option.label}，${
                      selected ? t("start.selected") : t("start.notSelected")
                    }`}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    key={option.id}
                    onPress={() => pick(open.key, option.id)}
                    ref={index === 0 ? firstOptionRef : undefined}
                    style={({ pressed }) => [
                      styles.row,
                      selected && styles.rowSelected,
                      pressed && styles.pressed,
                    ]}
                    testID={`start-option:${option.id}`}
                  >
                    <Text style={styles.rowLabel}>{option.label}</Text>
                    {selected ? (
                      <Text style={styles.current}>{t("start.current")}</Text>
                    ) : null}
                  </Pressable>
                );
              })
            )}
          </ScrollView>
        ) : null}
      </View>
    </View>
  );
}

const makeStyles = (colors: Palette) =>
  StyleSheet.create({
    body: { position: "relative", },
    chevron: { color: colors.muted, fontSize: 16, },
    close: {
      alignItems: "center",
      justifyContent: "center",
      minHeight: 44,
      minWidth: 44,
    },
    closeText: { color: colors.muted, fontSize: 22, lineHeight: 26, },
    current: { color: colors.blueInk, fontSize: 12, fontWeight: "600", },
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
    layer: {
      backgroundColor: colors.panel,
      borderRadius: radius.card,
      bottom: 0,
      left: 0,
      position: "absolute",
      right: 0,
      top: 0,
    },
    layerBody: { paddingBottom: 12, paddingHorizontal: 4, },
    layerTitle: {
      color: colors.muted,
      fontSize: 12,
      letterSpacing: 0.6,
      paddingHorizontal: 8,
      paddingVertical: 10,
      textTransform: "uppercase",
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
    row: {
      alignItems: "center",
      borderRadius: 10,
      flexDirection: "row",
      gap: 8,
      marginTop: 8,
      minHeight: 52,
      paddingHorizontal: 12,
      paddingVertical: 8,
    },
    rowDisabled: { opacity: 0.6, },
    rowLabel: { color: colors.text, fontSize: 15, fontWeight: "600", },
    rowSelected: { backgroundColor: colors.fillStrong, },
    rowValue: { color: colors.muted, flex: 1, fontSize: 15, textAlign: "right", },
    status: { paddingTop: 4, },
    title: { color: colors.text, flex: 1, fontSize: 18, fontWeight: "700", },
    warn: { color: colors.orangeInk, fontSize: 14, paddingVertical: 6, },
  });
