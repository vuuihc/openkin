/**
 * KIN-START-003 §4/§5/§6 — the three run-settings rows and their second layer,
 * shared by both sheets; a row's options overlay a fixed-height body.
 */

import { useEffect, useRef, useState, type ComponentRef, type ReactNode } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { focusNode } from "../a11y/focus";
import { t as appT } from "../i18n";
import type { StartReadState } from "./startModel";
import { useTheme } from "../theme/useTheme";
import { radius, type Palette } from "../theme/tokens";

type Translate = (
  key: string,
  params?: Record<string, string | number>,
) => string;

/** Fixed body height: a second layer overlays it, it never resizes the card. */
export const RUN_SHEET_BODY_HEIGHT = 380;

export type RunSettingsRowKey = "agent" | "model" | "permission";

export type RunSettingsRowSpec = {
  key: RunSettingsRowKey;
  label: string;
  value: string;
  options: { id: string; label: string }[];
  /** The id the layer marks as the current one; "" when nothing matches. */
  selectedId: string;
  /** No catalogue: a read-only fact, never a disabled button. */
  readOnly?: boolean;
};

export type RunSettingsRowsProps = {
  rows: readonly RunSettingsRowSpec[];
  onPick: (row: RunSettingsRowKey, id: string) => void;
  /** `start` keeps the signed start-sheet ids; the conversation passes `thread`. */
  testIDPrefix?: string;
  disabled?: boolean;
  read?: StartReadState;
  /** The layer-first dismiss, before the sheet closes. */
  registerDismiss?: (dismiss: (() => boolean) | null) => void;
  /** Rendered under the rows, inside the fixed body (notes, hint, Done). */
  children?: ReactNode;
};

export default function RunSettingsRows({
  rows,
  onPick,
  testIDPrefix = "start",
  disabled = false,
  read = "ready",
  registerDismiss,
  children,
}: RunSettingsRowsProps) {
  const t: Translate = appT;
  const { colors } = useTheme();
  const styles = makeStyles(colors);
  const agentRowRef = useRef<ComponentRef<typeof View> | null>(null);
  const modelRowRef = useRef<ComponentRef<typeof View> | null>(null);
  const permissionRowRef = useRef<ComponentRef<typeof View> | null>(null);
  const rowRefs = {
    agent: agentRowRef,
    model: modelRowRef,
    permission: permissionRowRef,
  };
  const firstOptionRef = useRef<ComponentRef<typeof View> | null>(null);
  const [layer, setLayer] = useState<RunSettingsRowKey | null>(null);

  useEffect(() => {
    if (layer !== null) focusNode(firstOptionRef);
  }, [layer]);

  /** Close the open layer and refocus its row; false when none was open. */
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

  const open = rows.find((row) => row.key === layer) ?? null;

  function pick(row: RunSettingsRowKey, id: string) {
    onPick(row, id);
    setLayer(null);
    focusNode(rowRefs[row]);
  }

  return (
    <View
      style={[styles.body, { height: RUN_SHEET_BODY_HEIGHT }]}
      testID={`${testIDPrefix}-run-sheet-body`}
    >
      {rows.map((row) =>
        row.readOnly ? (
          <View
            accessibilityLabel={`${row.label}: ${row.value}`}
            key={row.key}
            ref={rowRefs[row.key]}
            style={styles.row}
            testID={`${testIDPrefix}-row-${row.key}`}
          >
            <Text style={styles.rowLabel}>{row.label}</Text>
            <Text numberOfLines={1} style={styles.rowValue}>
              {row.value}
            </Text>
          </View>
        ) : (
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
            testID={`${testIDPrefix}-row-${row.key}`}
          >
            <Text style={styles.rowLabel}>{row.label}</Text>
            <Text numberOfLines={1} style={styles.rowValue}>
              {read === "loading"
                ? `${row.value} · ${t("start.loading")}`
                : row.value}
            </Text>
            <Text style={styles.chevron}>{">"}</Text>
          </Pressable>
        ),
      )}

      {children}

      {open !== null ? (
        <ScrollView
          contentContainerStyle={styles.layerBody}
          style={styles.layer}
          testID={`${testIDPrefix}-run-layer`}
        >
          <Text style={styles.layerTitle}>{open.label}</Text>
          {open.options.length === 0 ? (
            <Text style={styles.note}>{t("start.optionsEmpty")}</Text>
          ) : (
            open.options.map((option, index) => {
              const selected = option.id === open.selectedId;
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
                  testID={`${testIDPrefix}-option:${option.id}`}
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
  );
}

const makeStyles = (colors: Palette) =>
  StyleSheet.create({
    body: { position: "relative", },
    chevron: { color: colors.muted, fontSize: 16, },
    current: { color: colors.blueInk, fontSize: 12, fontWeight: "600", },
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
  });
