/**
 * KIN-START-002 — the phone's full-screen new-conversation draft: target,
 * prompt, and the footer's one run-settings entry with send. Devices and their
 * agents come from the list's grouping and the node's machine answer; the run
 * settings open in one bottom sheet (`StartSheet`).
 *
 * The draft lives in this app session only (D3). Nothing is created before
 * send (D5); a failure keeps the draft with one reason and the same send (D6).
 */

import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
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
  readStartHandoff,
  sharedStartDraft,
  targetFor,
  type RunSettings,
  type StartDevice,
  type StartDraftMemory,
  type StartTarget,
} from "../start/startModel";
import { useTheme } from "../theme/useTheme";
import { type Palette } from "../theme/tokens";
import StartSheet from "../start/StartSheet";

const NO_INSETS: EdgeInsets = { top: 0, right: 0, bottom: 0, left: 0 };

/** Every wait is bounded; a dead node must not leave the draft sending forever. */
export const START_SEND_TIMEOUT_MS = 15_000;

type SheetMode = null | "settings";

export type StartScreenProps = {
  /** The device a per-device entry preselects. */
  deviceId?: string;
  /** Tests inject the device list; production reads the list's handoff. */
  devices?: readonly StartDevice[];
  /** Tests inject a fresh draft; production keeps the app's one draft. */
  draft?: StartDraftMemory;
  onClose: () => void;
  onCreated: (taskId: string) => void;
  /** Tests inject the Keychain read; production reads the paired session. */
  readSessionImpl?: () => Promise<Session | null>;
  /** Tests inject a recording fetch. */
  fetchImpl?: typeof fetch;
};

async function readStoredSession(): Promise<Session | null> {
  return readSession(await secureStoreBackend());
}

/** The first project of the device a per-device entry names. */
function initialTarget(
  devices: readonly StartDevice[],
  deviceId: string | undefined,
  remembered: { deviceId: string; projectKey: string } | null,
): StartTarget | null {
  if (deviceId !== undefined && deviceId !== "") {
    const device = devices.find((item) => item.id === deviceId);
    if (device) {
      const project = device.projects[0];
      return targetFor(devices, device.id, project?.key ?? "");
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
}: StartScreenProps) {
  const insets = useContext(SafeAreaInsetsContext) ?? NO_INSETS;
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const memory = draft ?? sharedStartDraft;
  const devices = useMemo(
    () => (injected ?? readStartHandoff()) as readonly StartDevice[],
    [injected],
  );
  // Read once: the mount's starting point, not a re-seed on every write.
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
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [sessionFailed, setSessionFailed] = useState(false);
  const mounted = useRef(true);
  // A late answer from a replaced attempt is dropped (AGENTS.md rule 11).
  const attempt = useRef(0);
  const sendRef = useRef<PressableInstance | null>(null);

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

  // The app session's draft, written on every change. Success clears it.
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

  // A failed send puts the reader back on the button that now says retry.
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
    <View style={styles.screen} testID="start-screen">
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

      <View
        accessibilityLabel={targetLabel}
        style={styles.target}
        testID="start-target"
      >
        <View style={styles.targetText}>
          <Text style={styles.targetLabel}>{targetLabel}</Text>
        </View>
      </View>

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
        onClose={() => setSheet(null)}
        t={appT}
        visible={sheet !== null}
      >
        {sheet === "settings" ? (
              <>
                <View style={styles.sheetRow} testID="start-row-agent">
                  <Text style={styles.sheetRowText}>
                    {appT("start.agent")} · {agentLabel}
                  </Text>
                </View>
                <View style={styles.sheetRow} testID="start-row-model">
                  <Text style={styles.sheetRowText}>
                    {appT("start.model")} · {modelLabel}
                  </Text>
                </View>
                <View style={styles.sheetRow} testID="start-row-permission">
                  <Text style={styles.sheetRowText}>
                    {appT("start.permission")} · {permissionLabel}
                  </Text>
                </View>
                <Text style={styles.sheetNote}>
                  {appT("start.runSettingsHint")}
                </Text>
              </>
            ) : null}
      </StartSheet>
    </View>
  );
}

const makeStyles = (colors: Palette) =>
  StyleSheet.create({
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
