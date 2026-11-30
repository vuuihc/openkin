import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { AppState, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { CameraView, useCameraPermissions } from "expo-camera";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { scanDeadline } from "../auth/pairingScan";
import { useTheme } from "../theme/useTheme";
import { radius, type Palette } from "../theme/tokens";

export type ScanSheetProps = {
  busy: boolean;
  failureKey: string | null;
  onClose(): void;
  onOpenSettings(): Promise<void> | void;
  onScanned(raw: string): void;
  onRetry(): void;
  t: (key: string) => string;
};

/** KIN-MOBILE-001 R2: the camera lives only on the pushed scan route. */
export default function ScanSheet({
  busy, failureKey, onClose, onOpenSettings, onScanned, onRetry, t,
}: ScanSheetProps) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const [permission, requestPermission, getPermission] = useCameraPermissions({ get: false });
  const [asking, setAsking] = useState(false);
  const [mountError, setMountError] = useState(false);
  const [ready, setReady] = useState(false);
  const visit = useRef(0);
  const insets = useContext(SafeAreaInsetsContext);
  const granted = permission?.granted === true;
  const denied = permission?.status === "denied";
  const canAsk = permission === null || permission.canAskAgain;

  useEffect(() => {
    const my = ++visit.current;
    const refresh = () => {
      void scanDeadline(getPermission()).catch(() => {
        if (visit.current === my) setMountError(true);
      });
    };
    refresh();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") refresh();
    });
    return () => { visit.current += 1; subscription.remove(); };
  }, [getPermission]);

  // Expo's native simulator can mount without either ready or mountError.
  // Bound startup too: a preview that never starts is an unavailable camera.
  useEffect(() => {
    if (!granted || ready || mountError) return;
    const timer = setTimeout(() => setMountError(true), 8_000);
    return () => clearTimeout(timer);
  }, [granted, ready, mountError]);

  const allow = useCallback(async () => {
    if (asking) return;
    const my = visit.current;
    setAsking(true);
    try { await scanDeadline(requestPermission()); }
    catch { if (visit.current === my) setMountError(true); }
    finally { if (visit.current === my) setAsking(false); }
  }, [asking, requestPermission]);

  const settings = async () => {
    const my = visit.current;
    try { await scanDeadline(Promise.resolve(onOpenSettings())); }
    catch { if (visit.current === my) setMountError(true); }
  };

  const button = (key: string, press: () => void, id: string, primary = false, disabled = false) => (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled, busy: disabled && asking }}
      disabled={disabled}
      onPress={press}
      style={[primary ? styles.action : styles.secondaryAction, disabled && styles.dimmed]}
      testID={id}
    >
      <Text style={primary ? styles.actionText : styles.secondaryText}>{t(key)}</Text>
    </Pressable>
  );

  return (
    <ScrollView
      accessibilityViewIsModal
      contentContainerStyle={[styles.root, {
        paddingTop: 16 + (insets?.top ?? 0), paddingBottom: 16 + (insets?.bottom ?? 0),
      }]}
      style={styles.container}
      testID="scan-sheet"
    >
      <View style={styles.header}>
        <Text accessibilityRole="header" style={styles.title}>{t("scan.title")}</Text>
        {button("app.close", onClose, "scan-close")}
      </View>
      {mountError ? (
        <>
          <Text accessibilityRole="alert" style={styles.reason}>{t("scan.unavailable")}</Text>
          {button("scan.paste", onClose, "scan-paste", true)}
        </>
      ) : !granted ? (
        <>
          <Text style={styles.hint}>{t("scan.hint")}</Text>
          {denied ? <Text accessibilityRole="alert" style={styles.reason}>{t("scan.denied")}</Text> : null}
          {canAsk
            ? button(asking ? "scan.allowing" : "scan.allow", () => { void allow(); }, "scan-allow", true, permission === null || asking)
            : button("scan.openSettings", () => { void settings(); }, "scan-settings", true)}
          {button("scan.paste", onClose, "scan-paste")}
        </>
      ) : (
        <>
          <View style={styles.frame} testID="scan-frame">
            <CameraView
              barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
              onBarcodeScanned={busy || failureKey !== null ? undefined : (event) => onScanned(event.data)}
              onCameraReady={() => setReady(true)}
              onMountError={() => setMountError(true)}
              style={StyleSheet.absoluteFill}
              testID="camera-view"
            />
          </View>
          <Text style={styles.hint}>{t(busy ? "scan.pairing" : "scan.hint")}</Text>
          {failureKey !== null ? (
            <>
              <Text accessibilityRole="alert" style={styles.reason}>{t(failureKey)}</Text>
              {button("scan.retry", onRetry, "scan-retry", true)}
            </>
          ) : null}
          {button("scan.paste", onClose, "scan-paste")}
        </>
      )}
    </ScrollView>
  );
}

const makeStyles = (colors: Palette) => StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg },
  root: { flexGrow: 1, gap: 12, paddingHorizontal: 24 },
  header: { alignItems: "center", flexDirection: "row", gap: 12, justifyContent: "space-between" },
  title: { color: colors.text, flexShrink: 1, fontSize: 22, fontWeight: "600" },
  frame: {
    backgroundColor: colors.elevated, borderColor: colors.hairlineStrong,
    borderRadius: radius.card, borderWidth: 1, flex: 1, minHeight: 220, overflow: "hidden",
  },
  hint: { color: colors.secondary, fontSize: 16 },
  reason: { color: colors.redInk, fontSize: 16 },
  action: {
    alignItems: "center", backgroundColor: colors.green, borderRadius: 8,
    justifyContent: "center", minHeight: 44, minWidth: 44, paddingHorizontal: 16,
  },
  dimmed: { opacity: 0.5 },
  actionText: { color: colors.onStatus, fontSize: 16, fontWeight: "600" },
  secondaryAction: { justifyContent: "center", minHeight: 44, minWidth: 44 },
  secondaryText: { color: colors.greenInk, fontSize: 16 },
});
