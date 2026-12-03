/**
 * KIN-START-002 — the phone's full-screen draft: target, prompt, one
 * run-settings sheet entry, send. D3: session-only; D5/D6: nothing is created
 * before send and a failure keeps the draft.
 */

import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  AccessibilityInfo,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  type PressableInstance,
} from "react-native";
import {
  SafeAreaInsetsContext,
  type EdgeInsets,
} from "react-native-safe-area-context";
import { focusNode } from "../a11y/focus";
import { createTask } from "../api/transport";
import { readSession, secureStoreBackend, type Session } from "../auth/tokenStore";
import { t as appT } from "../i18n";
import { headerTopInset } from "../native/insets";
import {
  blockedReason,
  canSend,
  createTaskBody,
  defaultSettings,
  defaultTarget,
  permissionLabelKey,
  settingsFor,
  readStartHandoffState,
  sharedStartDraft,
  startReadState,
  subscribeStartHandoff,
  targetFor,
  type RunSettings,
  type StartDevice,
  type StartDraftMemory,
  type StartReadState,
  type StartTarget,
} from "../start/startModel";
import { useTheme } from "../theme/useTheme";
import { type Palette } from "../theme/tokens";
import StartSheet from "../start/StartSheet";
import StartRunSheet from "../start/StartRunSheet";
import StartTargetSheet from "../start/StartTargetSheet";

const NO_INSETS: EdgeInsets = { top: 0, right: 0, bottom: 0, left: 0 };

/** Every wait is bounded; a dead node must not leave the draft sending forever. */
export const START_SEND_TIMEOUT_MS = 15_000;

type SheetMode = null | "settings" | "target";

export type StartScreenProps = {
  deviceId?: string;
  devices?: readonly StartDevice[];
  draft?: StartDraftMemory;
  onClose: () => void;
  onCreated: (taskId: string) => void;
  readSessionImpl?: () => Promise<Session | null>;
  fetchImpl?: typeof fetch;
  /** KIN-START-003 read seams; omitted means the draft follows the live handoff. */
  deviceRead?: StartReadState;
  runRead?: StartReadState;
  onRetryDevices?: () => void;
  onRetryRunSettings?: () => void;
};

async function readStoredSession(): Promise<Session | null> {
  return readSession(await secureStoreBackend());
}

function initialTarget(
  devices: readonly StartDevice[],
  deviceId: string | undefined,
  remembered: { deviceId: string; projectKey: string } | null,
): StartTarget | null {
  if (deviceId !== undefined && deviceId !== "") {
    const device = devices.find((item) => item.id === deviceId);
    if (device) {
      // The list's device heading names only the device. A project this
      // session already applied on that device is the reader's target; the
      // device's first project is only the fallback.
      const kept =
        remembered !== null &&
        remembered.deviceId === device.id &&
        device.projects.some((item) => item.key === remembered.projectKey)
          ? remembered.projectKey
          : device.projects[0]?.key ?? "";
      return targetFor(devices, device.id, kept);
    }
  }
  if (remembered !== null && remembered.deviceId !== "") {
    const kept = targetFor(devices, remembered.deviceId, remembered.projectKey);
    if (kept !== null) return kept;
  }
  return defaultTarget(devices);
}

export default function StartScreen({
  deviceId,
  devices: injected,
  draft,
  onClose,
  onCreated,
  readSessionImpl,
  fetchImpl,
  deviceRead,
  runRead,
  onRetryDevices,
  onRetryRunSettings,
}: StartScreenProps) {
  const insets = useContext(SafeAreaInsetsContext) ?? NO_INSETS;
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const memory = draft ?? sharedStartDraft;
  // Both sheets read the live handoff: the list writes it on open and on
  // every later read, so they see the read the list is in right now.
  const handoff = useSyncExternalStore(
    subscribeStartHandoff,
    readStartHandoffState,
    readStartHandoffState,
  );
  const devices = useMemo(
    () => (injected ?? handoff.devices) as readonly StartDevice[],
    [injected, handoff.devices],
  );
  const storeRead = startReadState(handoff.status);
  const deviceReadState = deviceRead ?? storeRead;
  const runReadState = runRead ?? storeRead;
  const remembered = useRef(memory.read()).current;
  const [target, setTarget] = useState<StartTarget | null>(() =>
    initialTarget(devices, deviceId, remembered),
  );
  const [settings, setSettings] = useState<RunSettings | null>(() => {
    const start = initialTarget(devices, deviceId, remembered);
    const device = devices.find((item) => item.id === start?.deviceId);
    const kept =
      remembered !== null && remembered.agentId !== ""
        ? {
            agentId: remembered.agentId,
            model: remembered.model,
            permissionMode: remembered.permissionMode,
          }
        : null;
    return settingsFor(device, kept) ?? (device ? defaultSettings(device) : null);
  });
  const [prompt, setPrompt] = useState(remembered?.prompt ?? "");
  const [sheet, setSheet] = useState<SheetMode>(null);
  const [recomputed, setRecomputed] = useState(false);
  const [announcement, setAnnouncement] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [sessionFailed, setSessionFailed] = useState(false);
  const mounted = useRef(true);
  const attempt = useRef(0);
  const sendRef = useRef<PressableInstance | null>(null);
  const targetRef = useRef<PressableInstance | null>(null);
  const runRef = useRef<PressableInstance | null>(null);
  // The run sheet's layer-first dismiss, registered while it is mounted. The
  // sheet shell asks it before closing so a second layer closes alone.
  const runDismiss = useRef<(() => boolean) | null>(null);
  const gateRunDismiss = useCallback(() => runDismiss.current?.() ?? false, []);
  const registerRunDismiss = useCallback(
    (next: (() => boolean) | null) => {
      runDismiss.current = next;
    },
    [],
  );

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    let live = true;
    const read = readSessionImpl ?? readStoredSession;
    void read()
      .then((next) => {
        if (!live || !mounted.current) return;
        setSession(next);
        setSessionFailed(next === null);
      })
      .catch(() => {
        if (!live || !mounted.current) return;
        setSessionFailed(true);
      });
    return () => {
      live = false;
    };
  }, [readSessionImpl]);

  useEffect(() => {
    memory.write({
      deviceId: target?.deviceId ?? "",
      projectKey: target?.projectKey ?? "",
      prompt,
      agentId: settings?.agentId ?? "",
      model: settings?.model ?? "",
      permissionMode: settings?.permissionMode ?? "",
    });
  }, [memory, target, prompt, settings]);

  const device = devices.find((item) => item.id === target?.deviceId);
  const agent = device?.agents.find((item) => item.id === settings?.agentId);
  const reason =
    devices.length === 0
      ? "start.loadingDevices"
      : target === null
        ? "start.noDevice"
        : blockedReason(target, settings);
  const ready = canSend(prompt, target, settings, sending) && session !== null;
  const failed = error !== null || sessionFailed;

  useEffect(() => {
    if (error === null) return;
    focusNode(sendRef);
  }, [error]);

  const submit = useCallback(() => {
    if (!canSend(prompt, target, settings, sending)) return;
    if (session === null || target === null || settings === null) return;
    const mine = ++attempt.current;
    setSending(true);
    setError(null);
    void createTask(session.origin, createTaskBody(prompt, target, settings), {
      session,
      fetchImpl,
      timeoutMs: START_SEND_TIMEOUT_MS,
    }).then((result) => {
      if (!mounted.current || attempt.current !== mine) return;
      setSending(false);
      if (result.ok) {
        memory.clear();
        onCreated(result.data.id);
        return;
      }
      setError(
        result.reason === "expired" ? "pairing.expired" : "start.sendFailed",
      );
    });
  }, [fetchImpl, memory, onCreated, prompt, sending, session, settings, target]);

  const closeSheet = useCallback(() => {
    const closed = sheet;
    setSheet(null);
    // Esc and every close control return reader focus to the row that opened
    // the sheet; a sheet that was never open moves nothing.
    if (closed === "target") focusNode(targetRef);
    if (closed === "settings") focusNode(runRef);
  }, [sheet]);

  const applyTarget = useCallback(
    (next: StartTarget) => {
      const nextDevice = devices.find((item) => item.id === next.deviceId);
      setTarget(next);
      // KIN-START-003 §6: the three values converge on the new device's
      // defaults; the reader's old model is not carried across devices.
      setSettings(nextDevice ? defaultSettings(nextDevice) : null);
      setRecomputed(true);
      setAnnouncement(appT("start.targetUpdated"));
      AccessibilityInfo.announceForAccessibility(appT("start.targetUpdated"));
      setSheet(null);
      focusNode(targetRef);
    },
    [devices],
  );

  const changeSettings = useCallback((next: RunSettings) => {
    setSettings(next);
    setRecomputed(false);
  }, []);

  const agentLabel = agent?.label ?? settings?.agentId ?? appT("start.noAgents");
  const modelLabel = settings?.model || appT("start.defaultModel");
  const permissionLabel = appT(permissionLabelKey(settings?.permissionMode));
  const targetLabel =
    target === null
      ? appT("start.target")
      : target.projectKey === ""
        ? `${target.deviceLabel} · ${appT("start.noProjects")}`
        : `${target.deviceLabel} · ${target.projectLabel}`;

  return (
    // KIN-START-002 §3: the keyboard box wraps the prompt and the footer, so
    // typing lifts the whole draft (send included) above the keyboard. Same
    // shape as the conversation (ConversationView.tsx:1301) and pairing
    // (app/pair.tsx:276) surfaces: iOS pads, Android shrinks.
    <KeyboardAvoidingView
      behavior={Platform.OS === "ios" ? "padding" : "height"}
      keyboardVerticalOffset={0}
      style={styles.screen}
      testID="start-screen"
    >
      <View
        style={[styles.header, { paddingTop: headerTopInset(insets.top) }]}
      >
        <Pressable
          accessibilityLabel={appT("start.back")}
          accessibilityRole="button"
          onPress={onClose}
          style={styles.back}
          testID="start-back"
        >
          <Text style={styles.backText}>{"‹"}</Text>
        </Pressable>
        <Text accessibilityRole="header" style={styles.title}>
          {appT("start.title")}
        </Text>
      </View>

      <Pressable
        accessibilityLabel={targetLabel}
        accessibilityRole="button"
        onPress={() => setSheet("target")}
        ref={targetRef}
        style={({ pressed }) => [styles.target, pressed && styles.pressed]}
        testID="start-target"
      >
        <View style={styles.targetText}>
          <Text style={styles.targetLabel}>{targetLabel}</Text>
        </View>
        <Text style={styles.chevron}>{">"}</Text>
      </Pressable>
      {announcement !== null ? (
        <Text
          accessibilityLiveRegion="polite"
          style={styles.announcement}
          testID="start-announce"
        >
          {announcement}
        </Text>
      ) : null}

      <ScrollView
        contentContainerStyle={styles.body}
        keyboardShouldPersistTaps="handled"
      >
        <TextInput
          accessibilityLabel={appT("start.promptLabel")}
          multiline
          onChangeText={setPrompt}
          placeholder={appT("start.promptPlaceholder")}
          placeholderTextColor={colors.muted}
          style={styles.prompt}
          testID="start-prompt"
          textAlignVertical="top"
          value={prompt}
        />
        <Text style={styles.hint}>{appT("start.createHint")}</Text>
      </ScrollView>

      {failed || reason !== null ? (
        <Text accessibilityRole="alert" style={styles.reason} testID="start-reason">
          {failed
            ? appT(error ?? "pairing.unreachable")
            : appT(reason!)}
        </Text>
      ) : null}

      <View style={styles.footer}>
        <Pressable
          accessibilityLabel={`${appT("start.runSettings")}: ${agentLabel} · ${modelLabel} · ${permissionLabel}`}
          accessibilityRole="button"
          onPress={() => setSheet("settings")}
          ref={runRef}
          style={({ pressed }) => [
            styles.runSettings,
            pressed && styles.pressed,
          ]}
          testID="start-run-settings"
        >
          <Text numberOfLines={1} style={styles.runText}>
            {agentLabel} · {modelLabel} · {permissionLabel}
          </Text>
          <Text style={styles.chevron}>{">"}</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: !ready }}
          disabled={!ready}
          onPress={submit}
          ref={sendRef}
          style={({ pressed }) => [
            styles.send,
            ready ? styles.sendReady : styles.sendOff,
            pressed && ready && styles.sendPressed,
          ]}
          testID="start-send"
        >
          <Text style={ready ? styles.sendText : styles.sendTextOff}>
            {sending
              ? appT("start.sending")
              : error !== null
                ? appT("common.retry")
                : appT("start.send")}
          </Text>
        </Pressable>
      </View>

      <StartSheet
        dismiss={gateRunDismiss}
        onClose={closeSheet}
        t={appT}
        visible={sheet !== null}
      >
        {sheet === "target" ? (
          <StartTargetSheet
            devices={devices}
            onApply={applyTarget}
            onClose={closeSheet}
            onRetry={() => onRetryDevices?.()}
            read={deviceReadState}
            target={target}
          />
        ) : null}
        {sheet === "settings" ? (
          <StartRunSheet
            device={device}
            onChange={changeSettings}
            onClose={closeSheet}
            onDone={closeSheet}
            onRetry={() => onRetryRunSettings?.()}
            read={runReadState}
            recomputed={recomputed}
            registerDismiss={registerRunDismiss}
            settings={settings}
          />
        ) : null}
      </StartSheet>
    </KeyboardAvoidingView>
  );
}

const makeStyles = (colors: Palette) =>
  StyleSheet.create({
    announcement: {
      color: colors.greenInk,
      fontSize: 13,
      paddingHorizontal: 16,
      paddingVertical: 6,
    },
    back: {
      alignItems: "center",
      justifyContent: "center",
      minHeight: 44,
      minWidth: 44,
    },
    backText: { color: colors.blueInk, fontSize: 24, lineHeight: 28, },
    body: { flexGrow: 1, gap: 8, padding: 16, },
    chevron: { color: colors.muted, fontSize: 16, },
    footer: {
      alignItems: "center",
      borderTopColor: colors.hairline,
      borderTopWidth: StyleSheet.hairlineWidth,
      flexDirection: "row",
      gap: 12,
      padding: 12,
    },
    header: {
      alignItems: "center",
      backgroundColor: colors.page,
      borderBottomColor: colors.hairline,
      borderBottomWidth: StyleSheet.hairlineWidth,
      flexDirection: "row",
      gap: 8,
      minHeight: 56,
      paddingHorizontal: 8,
      paddingVertical: 6,
    },
    hint: { color: colors.muted, fontSize: 13, },
    prompt: {
      backgroundColor: colors.fill,
      borderRadius: 12,
      color: colors.text,
      fontSize: 16,
      minHeight: 140,
      padding: 12,
    },
    pressed: { backgroundColor: colors.fillStrong, },
    reason: {
      backgroundColor: colors.fill,
      color: colors.orangeInk,
      fontSize: 14,
      paddingHorizontal: 16,
      paddingVertical: 10,
    },
    runSettings: {
      alignItems: "center",
      flex: 1,
      flexDirection: "row",
      gap: 8,
      justifyContent: "space-between",
      minHeight: 44,
      paddingHorizontal: 12,
    },
    runText: { color: colors.text, flex: 1, fontSize: 14, },
    screen: { backgroundColor: colors.page, flex: 1, },
    send: {
      alignItems: "center",
      borderRadius: 999,
      justifyContent: "center",
      minHeight: 44,
      minWidth: 88,
      paddingHorizontal: 20,
    },
    sendOff: { backgroundColor: colors.fillStrong, },
    sendPressed: { opacity: 0.85, },
    sendReady: { backgroundColor: colors.blue, },
    sendText: { color: colors.onStatus, fontSize: 16, fontWeight: "600", },
    sendTextOff: { color: colors.muted, fontSize: 16, fontWeight: "600", },
    sheetNote: {
      color: colors.muted,
      fontSize: 13,
      paddingHorizontal: 12,
      paddingVertical: 12,
    },
    sheetRow: { justifyContent: "center", minHeight: 44, paddingHorizontal: 12, },
    sheetRowText: { color: colors.text, fontSize: 16, },
    target: {
      alignItems: "center",
      borderBottomColor: colors.hairline,
      borderBottomWidth: StyleSheet.hairlineWidth,
      flexDirection: "row",
      gap: 8,
      minHeight: 44,
      paddingHorizontal: 16,
      paddingVertical: 8,
    },
    targetLabel: { color: colors.text, fontSize: 16, fontWeight: "600", },
    targetText: { flex: 1, gap: 2, },
    title: { color: colors.text, fontSize: 17, fontWeight: "600", },
  });
