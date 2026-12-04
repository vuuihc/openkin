import { useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { focusNode } from "../a11y/focus";
import { t } from "../i18n";
import { radius, type Palette } from "../theme/tokens";
import { useTheme } from "../theme/useTheme";
import { permissionLabelKey, runSettingsForAgent, type RunSettings, type StartDevice, type StartReadState } from "./startModel";
import { makeStartSheetStyles, StartSheetHeader, StartSheetStatus } from "./startSheetChrome";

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
  const { colors } = useTheme();
  const base = useMemo(() => makeStartSheetStyles(colors), [colors]);
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const titleRef = useRef<ComponentRef<typeof Text> | null>(null);
  const rowRefs = {
    agent: useRef<ComponentRef<typeof View> | null>(null),
    model: useRef<ComponentRef<typeof View> | null>(null),
    permission: useRef<ComponentRef<typeof View> | null>(null),
  };
  const firstOptionRef = useRef<ComponentRef<typeof View> | null>(null);
  const [layer, setLayer] = useState<RowKey | null>(null);

  useEffect(() => {
    focusNode(titleRef);
  }, []);
  useEffect(() => {
    if (layer !== null) focusNode(firstOptionRef);
  }, [layer]);

  const dismissLayer = (): boolean => {
    if (layer === null) return false;
    setLayer(null);
    focusNode(rowRefs[layer]);
    return true;
  };
  useEffect(() => {
    registerDismiss?.(dismissLayer);
    return () => registerDismiss?.(null);
  }, [layer, registerDismiss]);

  const agent = device?.agents.find((item) => item.id === settings?.agentId) ?? device?.agents[0] ?? null;
  const disabled = agent === null;
  const rows: { key: RowKey; label: string; value: string; options: { id: string; label: string }[] }[] = [
    {
      key: "agent",
      label: t("start.agent"),
      value: agent?.label ?? t("start.noAgents"),
      options: (device?.agents ?? []).map((item) => ({ id: item.id, label: item.label })),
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
      value: t(permissionLabelKey(settings?.permissionMode ?? agent?.defaultPermission)),
      options: (agent?.permissionModes ?? []).map((item) => ({ id: item, label: t(permissionLabelKey(item)) })),
    },
  ];
  const open = rows.find((row) => row.key === layer) ?? null;

  const pick = (row: RowKey, id: string) => {
    if (settings === null || agent === null) return;
    if (row === "agent") {
      const next = device?.agents.find((item) => item.id === id);
      if (!next) return;
      onChange(runSettingsForAgent(next, settings));
    } else {
      onChange(row === "model" ? { ...settings, model: id } : { ...settings, permissionMode: id });
    }
    setLayer(null);
    focusNode(rowRefs[row]);
  };

  return (
    <View testID="start-run-sheet">
      <StartSheetHeader
        onClose={() => {
          if (!dismissLayer()) onClose();
        }}
        styles={base}
        t={t}
        title={t("start.runSettings")}
        titleRef={titleRef}
        titleTestID="start-run-title"
      />
      <StartSheetStatus
        failedText={t("start.refreshFailed")}
        offlineText={t("start.stale")}
        onRetry={onRetry}
        read={read}
        retryTestID="start-run-retry"
        styles={base}
        t={t}
      />

      <View style={[styles.body, { height: RUN_SHEET_BODY_HEIGHT }]} testID="start-run-sheet-body">
        {rows.map((row) => (
          <Pressable
            accessibilityLabel={`${row.label}: ${row.value}`}
            accessibilityRole="button"
            accessibilityState={{ disabled }}
            disabled={disabled}
            key={row.key}
            onPress={() => setLayer(row.key)}
            ref={rowRefs[row.key]}
            style={({ pressed }) => [base.row, disabled && styles.rowDisabled, pressed && base.pressed]}
            testID={`start-row-${row.key}`}
          >
            <Text style={base.rowLabel}>{row.label}</Text>
            <Text numberOfLines={1} style={styles.rowValue}>
              {read === "loading" ? `${row.value} · ${t("start.loading")}` : row.value}
            </Text>
            <Text style={styles.chevron}>{">"}</Text>
          </Pressable>
        ))}
        {disabled ? <Text style={base.note} testID="start-run-disabled-reason">{t("start.noAgents")}</Text> : null}
        {recomputed ? <Text style={base.note} testID="start-run-recomputed">{t("start.defaultsApplied")}</Text> : null}
        <Text style={base.note}>{t("start.runSettingsHint")}</Text>

        <Pressable accessibilityRole="button" onPress={onDone} style={({ pressed }) => [base.primary, pressed && base.pressed]} testID="start-run-done">
          <Text style={base.primaryText}>{t("start.done")}</Text>
        </Pressable>

        {open !== null ? (
          <ScrollView contentContainerStyle={styles.layerBody} style={styles.layer} testID="start-run-layer">
            <Text style={[base.sectionTitle, styles.layerTitle]}>{open.label}</Text>
            {open.options.length === 0 ? (
              <Text style={base.note}>{t("start.optionsEmpty")}</Text>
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
                    accessibilityLabel={`${option.label}，${selected ? t("start.selected") : t("start.notSelected")}`}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                    key={option.id}
                    onPress={() => pick(open.key, option.id)}
                    ref={index === 0 ? firstOptionRef : undefined}
                    style={({ pressed }) => [base.row, selected && base.rowSelected, pressed && base.pressed]}
                    testID={`start-option:${option.id}`}
                  >
                    <Text style={base.rowLabel}>{option.label}</Text>
                    {selected ? <Text style={base.current}>{t("start.current")}</Text> : null}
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
    body: { position: "relative" },
    chevron: { color: colors.muted, fontSize: 16 },
    layer: { backgroundColor: colors.panel, borderRadius: radius.card, bottom: 0, left: 0, position: "absolute", right: 0, top: 0 },
    layerBody: { paddingBottom: 12, paddingHorizontal: 4 },
    layerTitle: { paddingHorizontal: 8, paddingVertical: 10 },
    rowDisabled: { opacity: 0.6 },
    rowValue: { color: colors.muted, flex: 1, fontSize: 15, textAlign: "right" },
  });
