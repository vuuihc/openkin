import { useEffect, useMemo, useRef, useState, type ComponentRef } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { focusNode } from "../a11y/focus";
import { t } from "../i18n";
import { type Palette } from "../theme/tokens";
import { useTheme } from "../theme/useTheme";
import { orderDevicesForTarget, targetFor, type StartDevice, type StartReadState, type StartTarget } from "./startModel";
import { makeStartSheetStyles, StartSheetHeader, StartSheetStatus } from "./startSheetChrome";

export type StartTargetSheetProps = {
  devices: readonly StartDevice[];
  target: StartTarget | null;
  read: StartReadState;
  onRetry: () => void;
  onApply: (next: StartTarget) => void;
  onClose: () => void;
};

export default function StartTargetSheet({ devices, target, read, onRetry, onApply, onClose }: StartTargetSheetProps) {
  const { colors } = useTheme();
  const base = useMemo(() => makeStartSheetStyles(colors), [colors]);
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const titleRef = useRef<ComponentRef<typeof Text> | null>(null);
  const ordered = orderDevicesForTarget(devices);
  const [deviceId, setDeviceId] = useState(target?.deviceId ?? ordered[0]?.id ?? "");
  const [projectKey, setProjectKey] = useState(target?.projectKey ?? "");

  useEffect(() => {
    focusNode(titleRef);
  }, []);

  const device = ordered.find((item) => item.id === deviceId) ?? ordered[0];
  const projects = device?.projects ?? [];
  const project = projects.find((item) => item.key === projectKey) ?? null;
  const canApply = read !== "loading" && read !== "failed" && Boolean(device?.online) && project !== null;

  const selectDevice = (next: StartDevice) => {
    if (!next.online) return;
    setDeviceId(next.id);
    setProjectKey(next.id === target?.deviceId ? (target?.projectKey ?? "") : "");
  };

  const apply = () => {
    if (!canApply || !device || !project) return;
    const next = targetFor(devices, device.id, project.key);
    if (next !== null) onApply(next);
  };

  return (
    <View testID="start-target-sheet">
      <StartSheetHeader onClose={onClose} styles={base} t={t} title={t("start.targetSheet")} titleRef={titleRef} titleTestID="start-target-title" />
      <StartSheetStatus
        failedText={t("start.deviceReadFailed")}
        loadingSlot={
          <View style={base.status}>
            <View style={styles.skeleton} testID="start-device-skeleton" />
            <Text style={base.note}>{t("start.loadingDevices")}</Text>
          </View>
        }
        offlineText={t("start.devicesStale")}
        onRetry={onRetry}
        read={read}
        retryTestID="start-devices-retry"
        styles={base}
        t={t}
      />

      <Text style={[base.sectionTitle, styles.section]}>{t("start.devices")}</Text>
      {read === "ready" && ordered.length === 0 ? (
        <Text style={base.note}>{t("start.noDevicesPaired")}</Text>
      ) : (
        <View testID="start-device-list">
          {ordered.map((item) => {
            const current = item.id === target?.deviceId;
            const label = [item.label, item.online ? t("start.online") : t("start.offlineUnavailable"), ...(current ? [t("start.current")] : [])].join("，");
            return (
              <Pressable
                accessibilityLabel={label}
                accessibilityRole="button"
                accessibilityState={{ disabled: !item.online, selected: current }}
                disabled={!item.online}
                key={item.id}
                onPress={() => selectDevice(item)}
                style={({ pressed }) => [base.row, styles.rowBetween, item.id === device?.id && base.rowSelected, !item.online && styles.rowOffline, pressed && base.pressed]}
                testID={`start-device:${item.id}`}
              >
                <View style={styles.rowText}>
                  <Text style={item.online ? base.rowLabel : styles.offlineLabel}>{item.label}</Text>
                  <Text style={styles.rowMeta}>{item.online ? t("start.online") : t("start.offline")}</Text>
                </View>
                {current ? <Text style={base.current}>{t("start.current")}</Text> : null}
                {!item.online ? (
                  <View style={styles.offlinePill}>
                    <Text style={styles.offlinePillText}>{t("start.offline")}</Text>
                  </View>
                ) : null}
              </Pressable>
            );
          })}
        </View>
      )}

      <Text style={[base.sectionTitle, styles.section]}>{t("start.projectsOf", { device: device?.label ?? "" })}</Text>
      {projects.length === 0 ? (
        <Text style={base.note} testID="start-no-projects">{t("start.noProjects")}</Text>
      ) : (
        projects.map((item) => {
          const current = device?.id === target?.deviceId && item.key === target?.projectKey;
          return (
            <Pressable
              accessibilityLabel={`${item.label}${current ? `，${t("start.current")}` : ""}`}
              accessibilityRole="button"
              accessibilityState={{ selected: item.key === projectKey }}
              key={item.key}
              onPress={() => setProjectKey(item.key)}
              style={({ pressed }) => [base.row, styles.rowBetween, item.key === projectKey && base.rowSelected, pressed && base.pressed]}
              testID={`start-project:${item.key}`}
            >
              <View style={styles.rowText}>
                <Text style={base.rowLabel}>{item.label}</Text>
              </View>
              {current ? <Text style={base.current}>{t("start.current")}</Text> : null}
            </Pressable>
          );
        })
      )}

      <Text style={base.note}>{t("start.targetApplyHint")}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: !canApply }}
        disabled={!canApply}
        onPress={apply}
        style={({ pressed }) => [base.primary, styles.applyMargin, !canApply && base.primaryOff, pressed && canApply && base.pressed]}
        testID="start-target-apply"
      >
        <Text style={canApply ? base.primaryText : base.primaryTextOff}>{t("start.applyTarget")}</Text>
      </Pressable>
    </View>
  );
}

const makeStyles = (colors: Palette) =>
  StyleSheet.create({
    applyMargin: { marginTop: 12 },
    offlineLabel: { color: colors.muted, fontSize: 15 },
    offlinePill: { borderColor: colors.hairlineStrong, borderRadius: 999, borderWidth: 1, paddingHorizontal: 10, paddingVertical: 3 },
    offlinePillText: { color: colors.muted, fontSize: 12 },
    rowBetween: { justifyContent: "space-between" },
    rowMeta: { color: colors.muted, fontSize: 12 },
    rowOffline: { backgroundColor: colors.fill },
    rowText: { flex: 1, gap: 2 },
    section: { paddingTop: 14 },
    skeleton: { backgroundColor: colors.fillStrong, borderRadius: 10, height: 52, marginBottom: 8 },
  });
