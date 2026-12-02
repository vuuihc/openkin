/**
 * KIN-START-003 §2/§3 — the 目标 sheet's content: online devices first, an
 * offline device disabled with its reason, the applied device/project marked
 * 当前, and one filled 「用这个目标」 that is the only thing that applies.
 *
 * Content only. `StartScreen` owns the one `StartSheet` shell (Modal, scrim,
 * grabber, drag) and mounts this body while the target sheet is open, so
 * closing by ×, scrim or drag discards the local selection with the mount.
 */

import { useEffect, useRef, useState, type ComponentRef } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { focusNode } from "../a11y/focus";
import { t as appT } from "../i18n";
import {
  orderDevicesForTarget,
  targetFor,
  type StartDevice,
  type StartProject,
  type StartReadState,
  type StartTarget,
} from "./startModel";
import { useTheme } from "../theme/useTheme";
import { type Palette } from "../theme/tokens";

type Translate = (
  key: string,
  params?: Record<string, string | number>,
) => string;

export type StartTargetSheetProps = {
  devices: readonly StartDevice[];
  target: StartTarget | null;
  read: StartReadState;
  onRetry: () => void;
  onApply: (next: StartTarget) => void;
  onClose: () => void;
};

export default function StartTargetSheet({
  devices,
  target,
  read,
  onRetry,
  onApply,
  onClose,
}: StartTargetSheetProps) {
  const t: Translate = appT;
  const { colors } = useTheme();
  const styles = makeStyles(colors);
  const titleRef = useRef<ComponentRef<typeof Text> | null>(null);
  const ordered = orderDevicesForTarget(devices);
  const [deviceId, setDeviceId] = useState(target?.deviceId ?? ordered[0]?.id ?? "");
  const [projectKey, setProjectKey] = useState(target?.projectKey ?? "");

  useEffect(() => {
    focusNode(titleRef);
  }, []);

  const device =
    ordered.find((item) => item.id === deviceId) ?? ordered[0] ?? undefined;
  const projects: StartProject[] = device?.projects ?? [];
  const project = projects.find((item) => item.key === projectKey) ?? null;
  const canApply =
    read !== "loading" &&
    read !== "failed" &&
    device !== undefined &&
    device.online &&
    project !== null;

  function selectDevice(next: StartDevice) {
    if (!next.online) return;
    setDeviceId(next.id);
    setProjectKey(next.id === target?.deviceId ? (target?.projectKey ?? "") : "");
  }

  function apply() {
    if (!canApply || device === undefined || project === null) return;
    const next = targetFor(devices, device.id, project.key);
    if (next !== null) onApply(next);
  }

  return (
    <View testID="start-target-sheet">
      <View style={styles.header}>
        <Text
          accessibilityRole="header"
          ref={titleRef}
          style={styles.title}
          testID="start-target-title"
        >
          {t("start.targetSheet")}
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

      {read === "loading" ? (
        <View style={styles.status}>
          <View style={styles.skeleton} testID="start-device-skeleton" />
          <Text style={styles.note}>{t("start.loadingDevices")}</Text>
        </View>
      ) : null}
      {read === "failed" ? (
        <View style={styles.status}>
          <Text style={styles.warn}>{t("start.deviceReadFailed")}</Text>
          <Pressable
            accessibilityRole="button"
            onPress={onRetry}
            style={styles.retry}
            testID="start-devices-retry"
          >
            <Text style={styles.retryText}>{t("common.retry")}</Text>
          </Pressable>
        </View>
      ) : null}
      {read === "offline" ? (
        <Text style={styles.note}>{t("start.devicesStale")}</Text>
      ) : null}

      <Text style={styles.section}>{t("start.devices")}</Text>
      {read === "ready" && ordered.length === 0 ? (
        <Text style={styles.note}>{t("start.noDevicesPaired")}</Text>
      ) : (
        <View testID="start-device-list">
          {ordered.map((item) => {
            const current = item.id === target?.deviceId;
            const label = [
              item.label,
              item.online ? t("start.online") : t("start.offlineUnavailable"),
              ...(current ? [t("start.current")] : []),
            ].join("，");
            return (
              <Pressable
                accessibilityLabel={label}
                accessibilityRole="button"
                accessibilityState={{
                  disabled: !item.online,
                  selected: current,
                }}
                disabled={!item.online}
                key={item.id}
                onPress={() => selectDevice(item)}
                style={({ pressed }) => [
                  styles.row,
                  item.id === device?.id && styles.rowSelected,
                  !item.online && styles.rowOffline,
                  pressed && styles.pressed,
                ]}
                testID={`start-device:${item.id}`}
              >
                <View style={styles.rowText}>
                  <Text style={item.online ? styles.rowLabel : styles.offlineLabel}>
                    {item.label}
                  </Text>
                  <Text style={styles.rowMeta}>
                    {item.online ? t("start.online") : t("start.offline")}
                  </Text>
                </View>
                {current ? (
                  <Text style={styles.current}>{t("start.current")}</Text>
                ) : null}
                {!item.online ? (
                  <View style={styles.offlinePill}>
                    <Text style={styles.offlinePillText}>
                      {t("start.offline")}
                    </Text>
                  </View>
                ) : null}
              </Pressable>
            );
          })}
        </View>
      )}

      <Text style={styles.section}>
        {t("start.projectsOf", { device: device?.label ?? "" })}
      </Text>
      {projects.length === 0 ? (
        <Text style={styles.note} testID="start-no-projects">
          {t("start.noProjects")}
        </Text>
      ) : (
        projects.map((item) => {
          const current =
            device?.id === target?.deviceId && item.key === target?.projectKey;
          return (
            <Pressable
              accessibilityLabel={`${item.label}${
                current ? `，${t("start.current")}` : ""
              }`}
              accessibilityRole="button"
              accessibilityState={{ selected: item.key === projectKey }}
              key={item.key}
              onPress={() => setProjectKey(item.key)}
              style={({ pressed }) => [
                styles.row,
                item.key === projectKey && styles.rowSelected,
                pressed && styles.pressed,
              ]}
              testID={`start-project:${item.key}`}
            >
              <View style={styles.rowText}>
                <Text style={styles.rowLabel}>{item.label}</Text>
              </View>
              {current ? (
                <Text style={styles.current}>{t("start.current")}</Text>
              ) : null}
            </Pressable>
          );
        })
      )}

      <Text style={styles.note}>{t("start.targetApplyHint")}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: !canApply }}
        disabled={!canApply}
        onPress={apply}
        style={({ pressed }) => [
          styles.apply,
          canApply ? styles.applyOn : styles.applyOff,
          pressed && canApply && styles.pressed,
        ]}
        testID="start-target-apply"
      >
        <Text style={canApply ? styles.applyText : styles.applyTextOff}>
          {t("start.applyTarget")}
        </Text>
      </Pressable>
    </View>
  );
}

const makeStyles = (colors: Palette) =>
  StyleSheet.create({
    apply: {
      alignItems: "center",
      borderRadius: 12,
      justifyContent: "center",
      marginTop: 12,
      minHeight: 52,
      paddingHorizontal: 16,
    },
    applyOff: { backgroundColor: colors.fillStrong, },
    applyOn: { backgroundColor: colors.blue, },
    applyText: { color: colors.onStatus, fontSize: 16, fontWeight: "600", },
    applyTextOff: { color: colors.muted, fontSize: 16, fontWeight: "600", },
    close: {
      alignItems: "center",
      justifyContent: "center",
      minHeight: 44,
      minWidth: 44,
    },
    closeText: { color: colors.muted, fontSize: 22, lineHeight: 26, },
    current: { color: colors.blueInk, fontSize: 12, fontWeight: "600", },
    header: {
      alignItems: "center",
      flexDirection: "row",
      gap: 8,
      justifyContent: "space-between",
      minHeight: 44,
    },
    note: {
      color: colors.muted,
      fontSize: 13,
      paddingVertical: 8,
    },
    offlineLabel: { color: colors.muted, fontSize: 15, },
    offlinePill: {
      borderColor: colors.hairlineStrong,
      borderRadius: 999,
      borderWidth: 1,
      paddingHorizontal: 10,
      paddingVertical: 3,
    },
    offlinePillText: { color: colors.muted, fontSize: 12, },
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
      justifyContent: "space-between",
      marginTop: 8,
      minHeight: 52,
      paddingHorizontal: 12,
      paddingVertical: 8,
    },
    rowLabel: { color: colors.text, fontSize: 15, fontWeight: "600", },
    rowMeta: { color: colors.muted, fontSize: 12, },
    rowOffline: { backgroundColor: colors.fill, },
    rowSelected: { backgroundColor: colors.fillStrong, },
    rowText: { flex: 1, gap: 2, },
    section: {
      color: colors.muted,
      fontSize: 12,
      letterSpacing: 0.6,
      paddingTop: 14,
      textTransform: "uppercase",
    },
    skeleton: {
      backgroundColor: colors.fillStrong,
      borderRadius: 10,
      height: 52,
      marginBottom: 8,
    },
    status: { paddingTop: 4, },
    title: { color: colors.text, flex: 1, fontSize: 18, fontWeight: "700", },
    warn: { color: colors.orangeInk, fontSize: 14, paddingVertical: 6, },
  });
