import { useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  type TextInputInstance,
  View,
} from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { pairing, type AppState } from "../src/auth/pairing";
import { hubSignIn } from "../src/auth/hubSignIn";
import { normalizeHubOrigin, type HubReason, type HubStatus } from "../src/auth/hub";
import { t } from "../src/i18n";
import { NO_INSETS } from "../src/native/insets";
import { pairView } from "../src/screens/pairModel";
import { radius, type Palette } from "../src/theme/tokens";
import { useTheme } from "../src/theme/useTheme";

const FRESH: AppState = { route: "pairing", reason: "none", origin: null, tasks: [], display: null };

const HUB_REASON_KEYS: Record<HubReason, string> = {
  expired: "pairing.expired",
  rejected: "pairing.hubRejected",
  offline: "pairing.deviceOffline",
  unreachable: "pairing.unreachable",
  insecure: "pairing.hubInsecure",
  "no-accounts": "pairing.hubNoAccounts",
};

export default function PairScreen() {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const router = useRouter();
  const params = useLocalSearchParams<{ reason?: string | string[]; hub?: string | string[] }>();
  const initialHub = typeof params.hub === "string" ? params.hub : "";

  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<AppState>(() => ({ ...FRESH, reason: params.reason === "expired" ? "expired" : "none" }));
  const [hubTyped, setHubTyped] = useState(initialHub);
  const [hubStatus, setHubStatus] = useState<HubStatus | null>(null);
  const [hubBusy, setHubBusy] = useState(false);
  const [plaintextOrigin, setPlaintextOrigin] = useState<string | null>(null);
  const confirmed = useRef<string | null>(null);
  const [hubReason, setHubReason] = useState<HubReason | null>(params.reason === "expired" ? "expired" : null);
  const [hubErrorCode, setHubErrorCode] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [segment, setSegment] = useState<"hub" | "node">("hub");
  const [revealed, setRevealed] = useState(false);

  const hubFlow = useRef(0);
  const nodeFlow = useRef(0);
  const inputRef = useRef<TextInputInstance>(null);
  const insets = useContext(SafeAreaInsetsContext) ?? NO_INSETS;

  useEffect(() => () => {
    hubFlow.current += 1;
    nodeFlow.current += 1;
  }, []);

  useEffect(() => {
    if (typeof params.hub === "string" && params.hub !== "") {
      setHubTyped(params.hub);
      setHubStatus(null);
      setHubReason(null);
      setHubErrorCode(null);
      confirmed.current = null;
      setPlaintextOrigin(null);
    }
  }, [params.hub]);

  const runProbe = useCallback(async (raw: string, allowInsecure: boolean) => {
    const my = ++hubFlow.current;
    setHubBusy(true);
    setHubReason(null);
    setHubErrorCode(null);
    try {
      const result = allowInsecure ? await hubSignIn.probe(raw, { allowInsecure: true }) : await hubSignIn.probe(raw);
      if (my !== hubFlow.current) return;
      if (result.ok) {
        setHubTyped(result.origin);
        setHubStatus(result.status);
        if (result.status.providers.length === 0 || result.status.needsBootstrap) setHubReason("no-accounts");
      } else {
        setHubReason(result.reason);
      }
    } catch {
      if (my === hubFlow.current) setHubReason("unreachable");
    } finally {
      if (my === hubFlow.current) setHubBusy(false);
    }
  }, []);

  const probe = useCallback(() => {
    if (hubBusy || hubTyped.trim() === "") return;
    if (normalizeHubOrigin(hubTyped) !== null) {
      setPlaintextOrigin(null);
      void runProbe(hubTyped, false);
      return;
    }
    const plaintext = normalizeHubOrigin(hubTyped, { allowInsecure: true });
    if (plaintext === null) {
      setHubErrorCode(null);
      setHubReason("insecure");
      return;
    }
    if (confirmed.current === plaintext) void runProbe(plaintext, true);
    else setPlaintextOrigin(plaintext);
  }, [hubBusy, hubTyped, runProbe]);

  const confirmPlaintext = useCallback(() => {
    if (plaintextOrigin === null || hubBusy) return;
    confirmed.current = plaintextOrigin;
    setPlaintextOrigin(null);
    void runProbe(plaintextOrigin, true);
  }, [hubBusy, plaintextOrigin, runProbe]);

  const signIn = useCallback(async () => {
    const origin = hubStatus?.origin ?? hubTyped;
    if (hubBusy || origin.trim() === "" || email.trim() === "" || password === "") return;
    const my = ++hubFlow.current;
    setHubBusy(true);
    setHubReason(null);
    setHubErrorCode(null);
    try {
      const result =
        confirmed.current === origin
          ? await hubSignIn.signInWithPassword(origin, email.trim(), password, { allowInsecure: true })
          : await hubSignIn.signInWithPassword(origin, email.trim(), password);
      if (my !== hubFlow.current) return;
      if (result.ok) {
        pairing.clearRetired();
        router.replace("/list");
        return;
      }
      setHubReason(result.reason);
      setHubErrorCode(result.errorCode ?? null);
    } catch {
      if (my === hubFlow.current) setHubReason("unreachable");
    } finally {
      if (my === hubFlow.current) setHubBusy(false);
    }
  }, [email, hubBusy, hubStatus, hubTyped, password, router]);

  const submitNode = useCallback(async () => {
    if (busy || typed.trim() === "") return;
    const myFlow = ++nodeFlow.current;
    setBusy(true);
    try {
      const next = await pairing.pairWithLink(typed);
      if (myFlow !== nodeFlow.current) return;
      setState(next);
      if (next.route === "list") {
        router.replace("/list");
        return;
      }
    } catch {
      if (myFlow === nodeFlow.current) setState({ ...FRESH, reason: "rejected" });
    } finally {
      if (myFlow === nodeFlow.current) setBusy(false);
    }
    inputRef.current?.focus();
  }, [busy, typed, router]);

  const nodeView = pairView(state, { busy, typed });
  const errorKey = hubErrorCode ? `account.errors.${hubErrorCode}` : "";
  const localizedError = errorKey ? t(errorKey) : "";
  const reasonText =
    localizedError && localizedError !== errorKey ? localizedError : hubReason ? t(HUB_REASON_KEYS[hubReason]) : null;
  const needsOwner = hubStatus?.needsBootstrap === true;
  const passwordListed = hubStatus !== null && !needsOwner && hubStatus.providers.some((p) => p.kind === "password");
  const oidcOnly = hubStatus !== null && !needsOwner && !passwordListed && hubStatus.providers.some((p) => p.kind === "oidc");
  const signInDisabled = hubBusy || email.trim() === "" || password === "";

  const field = (name: string, label: string, input: ReactNode) => (
    <View style={styles.field} testID={`pair-field-${name}`}>
      <Text style={styles.fieldLabel} testID={`pair-label-${name}`}>{label}</Text>
      {input}
    </View>
  );

  const primary = (label: string, onPress: () => void, testID: string, disabled: boolean, isBusy: boolean, a11yLabel?: string) => (
    <Pressable
      accessibilityLabel={a11yLabel}
      accessibilityRole="button"
      accessibilityState={{ busy: isBusy, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={[styles.primary, disabled && styles.primaryDisabled]}
      testID={testID}
    >
      <Text style={styles.primaryText}>{label}</Text>
    </Pressable>
  );

  return (
    <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={styles.container} testID="pair-root">
      <ScrollView contentContainerStyle={[styles.form, { paddingTop: 24 + insets.top, paddingBottom: 24 + insets.bottom }]}>
        <Text style={styles.title}>{t("pairing.pairTitle")}</Text>
        <Text style={styles.hint}>{t("pairing.pairSubtitle")}</Text>

        <View style={styles.segment} testID="pair-segment">
          {(["hub", "node"] as const).map((option) => {
            const selected = segment === option;
            return (
              <Pressable accessibilityRole="button" accessibilityState={{ selected }} key={option} onPress={() => setSegment(option)} style={styles.segmentTouch} testID={`pair-segment-${option}`}>
                <View style={[styles.segmentCapsule, selected && styles.segmentCapsuleSelected]} testID={`pair-segment-${option}-capsule`}>
                  <Text style={[styles.segmentText, selected && styles.segmentTextSelected]}>
                    {t(option === "hub" ? "pairing.hubAccountSegment" : "pairing.nodeSegment")}
                  </Text>
                </View>
              </Pressable>
            );
          })}
        </View>

        {segment === "hub" ? (
          <>
            {field(
              "address",
              t("pairing.hubAddressLabel"),
              <TextInput
                accessibilityLabel={t("pairing.hubPlaceholder")}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                onChangeText={(value) => {
                  setHubTyped(value);
                  setHubErrorCode(null);
                  setHubReason(null);
                  confirmed.current = null;
                  setPlaintextOrigin(null);
                  if (hubStatus !== null && value !== hubStatus.origin) setHubStatus(null);
                }}
                onSubmitEditing={() => void probe()}
                placeholder={t("pairing.hubPlaceholder")}
                placeholderTextColor={colors.muted}
                returnKeyType="go"
                style={styles.input}
                testID="pair-address"
                value={hubTyped}
              />,
            )}
            {plaintextOrigin !== null ? (
              <View accessibilityRole="alert" style={styles.warning} testID="pair-insecure-card">
                <Text style={styles.warningTitle}>{t("pairing.hubPlaintextTitle")}</Text>
                <Text style={styles.warningBody}>{t("pairing.hubPlaintextBody")}</Text>
                {primary(t("pairing.hubPlaintextConfirm"), confirmPlaintext, "pair-insecure-confirm", hubBusy, false)}
                <Pressable accessibilityRole="button" onPress={() => setPlaintextOrigin(null)} style={styles.secondaryAction} testID="pair-insecure-cancel">
                  <Text style={styles.secondaryText}>{t("pairing.hubPlaintextCancel")}</Text>
                </Pressable>
              </View>
            ) : null}
            {hubStatus === null ? (
              plaintextOrigin === null
                ? primary(t(hubBusy ? "pairing.hubChecking" : "pairing.hubContinue"), () => void probe(), "pair-continue", hubBusy, hubBusy)
                : null
            ) : (
              <View style={styles.section}>
                <View style={styles.originRow}>
                  <Text style={styles.origin}>{hubStatus.origin}</Text>
                  <Pressable
                    accessibilityRole="button"
                    onPress={() => {
                      setHubStatus(null);
                      setHubReason(null);
                      setHubErrorCode(null);
                    }}
                    style={styles.secondaryAction}
                  >
                    <Text style={styles.secondaryText}>{t("pairing.hubBack")}</Text>
                  </Pressable>
                </View>

                {passwordListed ? (
                  <>
                    <Text style={styles.hint}>{t("pairing.hubPasswordHint")}</Text>
                    {field(
                      "email",
                      t("pairing.emailFieldLabel"),
                      <TextInput
                        accessibilityLabel={t("account.emailLabel")}
                        autoCapitalize="none"
                        autoCorrect={false}
                        keyboardType="email-address"
                        onChangeText={setEmail}
                        placeholder={t("account.emailPlaceholder")}
                        placeholderTextColor={colors.muted}
                        style={styles.input}
                        testID="pair-email"
                        textContentType="username"
                        value={email}
                      />,
                    )}
                    {field(
                      "password",
                      t("pairing.passwordFieldLabel"),
                      <View style={styles.passwordRow}>
                        <TextInput
                          accessibilityLabel={t("account.passwordLabel")}
                          autoCapitalize="none"
                          autoCorrect={false}
                          onChangeText={setPassword}
                          placeholder={t("account.passwordLabel")}
                          placeholderTextColor={colors.muted}
                          secureTextEntry={!revealed}
                          style={[styles.input, styles.passwordInput]}
                          testID="pair-password"
                          textContentType="password"
                          value={password}
                        />
                        <Pressable
                          accessibilityLabel={t(revealed ? "pairing.hidePassword" : "pairing.showPassword")}
                          accessibilityRole="button"
                          onPress={() => setRevealed((shown) => !shown)}
                          style={styles.reveal}
                          testID="pair-reveal"
                        >
                          <Text style={styles.revealText}>{t(revealed ? "pairing.hidePassword" : "pairing.showPassword")}</Text>
                        </Pressable>
                      </View>,
                    )}
                    {primary(t(hubBusy ? "pairing.hubSigningIn" : "pairing.hubSignIn"), () => void signIn(), "pair-sign-in", signInDisabled, hubBusy)}
                  </>
                ) : null}
                {oidcOnly ? <Text accessibilityRole="alert" style={styles.hint}>{t("pairing.hubOidcPending")}</Text> : null}
                {needsOwner ? <Text accessibilityRole="alert" style={styles.reason}>{t("pairing.hubNeedsOwner")}</Text> : null}
              </View>
            )}
            {reasonText !== null && !(needsOwner && hubReason === "no-accounts") ? (
              <Text accessibilityRole="alert" style={styles.reason}>{reasonText}</Text>
            ) : null}
          </>
        ) : (
          <View style={styles.section}>
            <Text style={styles.subtitle}>{t("pairing.hubNodeTitle")}</Text>
            <Text style={styles.hint}>{t("pairing.hint")}</Text>
            {field(
              "node",
              t("pairing.nodeLinkLabel"),
              <TextInput
                accessibilityLabel={t("pairing.hint")}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                onChangeText={setTyped}
                onSubmitEditing={() => void submitNode()}
                placeholder={t("pairing.placeholder")}
                placeholderTextColor={colors.muted}
                ref={inputRef}
                returnKeyType="go"
                style={styles.input}
                testID="pair-node-link"
                value={typed}
              />,
            )}
            {nodeView.bodyKey !== null ? <Text accessibilityRole="alert" style={styles.reason}>{t(nodeView.bodyKey)}</Text> : null}
            {primary(t(nodeView.actionKey), () => void submitNode(), "pair-submit", !nodeView.canSubmit, busy, t(nodeView.actionKey))}
            <Pressable accessibilityRole="button" onPress={() => router.push("/scan")} style={styles.secondaryAction}>
              <Text style={styles.secondaryText}>{t("scan.open")}</Text>
            </Pressable>
          </View>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const makeStyles = (colors: Palette) =>
  StyleSheet.create({
    container: { backgroundColor: colors.bg, flex: 1 },
    field: { gap: 6 },
    fieldLabel: { color: colors.secondary, fontSize: 13, fontWeight: "500" },
    form: { alignSelf: "center", flexGrow: 1, gap: 12, maxWidth: 420, padding: 24, width: "100%" },
    hint: { color: colors.secondary, fontSize: 15 },
    input: { borderColor: colors.hairlineStrong, borderRadius: radius.bubble, borderWidth: 1, color: colors.text, fontSize: 16, minHeight: 44, paddingHorizontal: 12 },
    origin: { color: colors.text, fontSize: 15, fontWeight: "600" },
    originRow: { gap: 4 },
    passwordInput: { paddingRight: 64 },
    passwordRow: { position: "relative" },
    primary: { alignItems: "center", backgroundColor: colors.blue, borderRadius: radius.card, justifyContent: "center", minHeight: 48, paddingHorizontal: 16 },
    primaryDisabled: { opacity: 0.5 },
    primaryText: { color: colors.onBrand, fontSize: 17, fontWeight: "600" },
    reason: { color: colors.redInk, fontSize: 15 },
    reveal: { alignItems: "center", bottom: 0, justifyContent: "center", minHeight: 44, minWidth: 44, paddingHorizontal: 8, position: "absolute", right: 4, top: 0 },
    revealText: { color: colors.blueInk, fontSize: 13 },
    secondaryAction: { justifyContent: "center", minHeight: 44 },
    secondaryText: { color: colors.blueInk, fontSize: 16 },
    section: { gap: 10 },
    segment: { backgroundColor: colors.fill, borderRadius: 8, flexDirection: "row", padding: 2 },
    segmentCapsule: { alignItems: "center", borderRadius: 7, height: 32, justifyContent: "center" },
    segmentCapsuleSelected: { backgroundColor: colors.elevated },
    segmentText: { color: colors.muted, fontSize: 13 },
    segmentTextSelected: { color: colors.text, fontWeight: "600" },
    segmentTouch: { flex: 1, justifyContent: "center", minHeight: 44 },
    subtitle: { color: colors.text, fontSize: 18, fontWeight: "600" },
    title: { color: colors.text, fontSize: 28, fontWeight: "700" },
    warning: { backgroundColor: colors.fill, borderColor: colors.orangeInk, borderRadius: 8, borderWidth: 1, gap: 10, padding: 12 },
    warningBody: { color: colors.secondary, fontSize: 15 },
    warningTitle: { color: colors.orangeInk, fontSize: 16, fontWeight: "600" },
  });
