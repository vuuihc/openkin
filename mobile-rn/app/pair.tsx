import { useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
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
import {
  SafeAreaInsetsContext,
  type EdgeInsets,
} from "react-native-safe-area-context";
import { pairing, type AppState } from "../src/auth/pairing";
import { hubSignIn } from "../src/auth/hubSignIn";
import { normalizeHubOrigin, type HubReason, type HubStatus } from "../src/auth/hub";
import { t } from "../src/i18n";
import { pairView } from "../src/screens/pairModel";
import { useTheme } from "../src/theme/useTheme";
import { radius, type Palette } from "../src/theme/tokens";

const FRESH: AppState = {
  route: "pairing",
  reason: "none",
  origin: null,
  tasks: [],
  display: null,
};

/** A screen rendered without a provider has no notch to clear. */
const NO_INSETS: EdgeInsets = { top: 0, right: 0, bottom: 0, left: 0 };

/** Every Hub refusal has a sentence; the transport reasons keep their names. */
const HUB_REASON_KEYS: Record<HubReason, string> = {
  expired: "pairing.expired",
  // `rejected` on this screen is the Hub refusing a sign-in, not a dead
  // pairing link.
  rejected: "pairing.hubRejected",
  offline: "pairing.deviceOffline",
  // A Hub is not a node: keep the shared generic sentence for its silence.
  unreachable: "pairing.unreachable",
  insecure: "pairing.hubInsecure",
  "no-accounts": "pairing.hubNoAccounts",
};

/**
 * R-rn-hub-signin — the pairing screen now offers a Hub first.
 *
 * One primary action at a time: the Hub address, then the methods
 * `/api/auth/status` listed, then (secondary) the single-node pairing link the
 * app has always accepted. A browser sign-in leaves the app; its callback is
 * completed by the root layout and the same singleton, so this screen only
 * shows the waiting note. Typed values are never cleared by a failure.
 */
export default function PairScreen() {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const router = useRouter();
  const params = useLocalSearchParams<{
    reason?: string | string[];
    hub?: string | string[];
  }>();
  const initialHub = typeof params.hub === "string" ? params.hub : "";

  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<AppState>(() => ({
    ...FRESH,
    reason: params.reason === "expired" ? "expired" : "none",
  }));

  const [hubTyped, setHubTyped] = useState(initialHub);
  const [hubStatus, setHubStatus] = useState<HubStatus | null>(null);
  const [hubBusy, setHubBusy] = useState(false);
  // The plaintext origin whose warning is on screen, awaiting the person's
  // decision. Null means no card; it is never set from a request.
  const [plaintextOrigin, setPlaintextOrigin] = useState<string | null>(null);
  // The exact origin the person confirmed with 仍然继续. A confirmation is
  // consent for that origin only, and an edit clears it (ADR 0037 §2).
  const confirmed = useRef<string | null>(null);
  const [hubReason, setHubReason] = useState<HubReason | null>(
    // The boot reason arrives in the URL; a Hub-first screen must show it
    // even when the node-pairing section below stays collapsed.
    params.reason === "expired" ? "expired" : null,
  );
  const [hubErrorCode, setHubErrorCode] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  // The signed screen's segment, not a route: switching never clears a typed
  // address, email, password or node link.
  const [segment, setSegment] = useState<"hub" | "node">("hub");
  const [revealed, setRevealed] = useState(false);

  // The Hub flow and the node flow own separate generations: interleaving
  // them must not leave either `hubBusy` or `busy` stuck true.
  const hubFlow = useRef(0);
  const nodeFlow = useRef(0);
  const inputRef = useRef<TextInputInstance>(null);
  const insets = useContext(SafeAreaInsetsContext) ?? NO_INSETS;

  useEffect(
    () => () => {
      hubFlow.current += 1;
      nodeFlow.current += 1;
    },
    [],
  );

  // A connect link can land while this screen is already mounted; the route
  // replaces its params rather than remounting, so sync the field here.
  useEffect(() => {
    if (typeof params.hub === "string" && params.hub !== "") {
      setHubTyped(params.hub);
      setHubStatus(null);
      setHubReason(null);
      setHubErrorCode(null);
      // A different address is a different consent.
      confirmed.current = null;
      setPlaintextOrigin(null);
    }
  }, [params.hub]);

  const reportFailure = useCallback((code: string | undefined) => {
    setHubErrorCode(code ?? null);
  }, []);

  const runProbe = useCallback(
    async (raw: string, allowInsecure: boolean) => {
      const my = ++hubFlow.current;
      setHubBusy(true);
      setHubReason(null);
      setHubErrorCode(null);
      try {
        const result = allowInsecure
          ? await hubSignIn.probe(raw, { allowInsecure: true })
          : await hubSignIn.probe(raw);
        if (my !== hubFlow.current) return;
        if (result.ok) {
          setHubTyped(result.origin);
          setHubStatus(result.status);
          if (result.status.providers.length === 0 || result.status.needsBootstrap) {
            setHubReason("no-accounts");
          }
        } else {
          setHubReason(result.reason);
        }
      } catch {
        if (my === hubFlow.current) setHubReason("unreachable");
      } finally {
        if (my === hubFlow.current) setHubBusy(false);
      }
    },
    [],
  );

  /**
   * The decision is local, never a probe: `/api/auth/status` is itself a
   * request that would send any stale `kin_session` cookie in cleartext before
   * consent (ADR 0037 §3).
   */
  const probe = useCallback(() => {
    if (hubBusy || hubTyped.trim() === "") return;
    if (normalizeHubOrigin(hubTyped) !== null) {
      setPlaintextOrigin(null);
      void runProbe(hubTyped, false);
      return;
    }
    const plaintext = normalizeHubOrigin(hubTyped, { allowInsecure: true });
    if (plaintext === null) {
      // Not a Hub address at all: no request, the refusal sentence the
      // normalizer has always produced.
      setHubErrorCode(null);
      setHubReason("insecure");
      return;
    }
    if (confirmed.current === plaintext) {
      void runProbe(plaintext, true);
      return;
    }
    setPlaintextOrigin(plaintext);
  }, [hubBusy, hubTyped, runProbe]);

  const confirmPlaintext = useCallback(() => {
    const origin = plaintextOrigin;
    if (origin === null || hubBusy) return;
    confirmed.current = origin;
    setPlaintextOrigin(null);
    void runProbe(origin, true);
  }, [hubBusy, plaintextOrigin, runProbe]);

  const signIn = useCallback(async () => {
    const origin = hubStatus?.origin ?? hubTyped;
    if (
      hubBusy ||
      origin.trim() === "" ||
      email.trim() === "" ||
      password === ""
    ) {
      return;
    }
    const my = ++hubFlow.current;
    setHubBusy(true);
    setHubReason(null);
    setHubErrorCode(null);
    try {
      const result =
        confirmed.current === origin
          ? await hubSignIn.signInWithPassword(origin, email.trim(), password, {
              allowInsecure: true,
            })
          : await hubSignIn.signInWithPassword(origin, email.trim(), password);
      if (my !== hubFlow.current) return;
      if (result.ok) {
        // A Hub session replaces whatever node token retired earlier; the
        // list route's boot read must not bounce back to /pair?reason=expired.
        pairing.clearRetired();
        router.replace("/list");
        return;
      }
      setHubReason(result.reason);
      reportFailure(result.errorCode);
    } catch {
      if (my === hubFlow.current) setHubReason("unreachable");
    } finally {
      if (my === hubFlow.current) setHubBusy(false);
    }
  }, [email, hubBusy, hubStatus, hubTyped, password, reportFailure, router]);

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
      if (myFlow === nodeFlow.current) {
        setState({ ...FRESH, reason: "rejected" });
      }
    } finally {
      if (myFlow === nodeFlow.current) setBusy(false);
    }
    inputRef.current?.focus();
  }, [busy, typed, router]);

  const nodeView = pairView(state, { busy, typed });
  const errorKey = hubErrorCode ? `account.errors.${hubErrorCode}` : "";
  const localizedError = errorKey ? t(errorKey) : "";
  const reasonKey =
    localizedError && localizedError !== errorKey
      ? localizedError
      : hubReason
        ? t(HUB_REASON_KEYS[hubReason])
        : null;
  const needsOwner = hubStatus?.needsBootstrap === true;
  const passwordListed =
    hubStatus !== null &&
    !needsOwner &&
    hubStatus.providers.some((provider) => provider.kind === "password");
  const oidcOnly =
    hubStatus !== null &&
    !needsOwner &&
    !passwordListed &&
    hubStatus.providers.some((provider) => provider.kind === "oidc");

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === "ios" ? "padding" : undefined}
      style={styles.container}
      testID="pair-root"
    >
      <ScrollView
        contentContainerStyle={[
          styles.form,
          {
            paddingTop: 24 + insets.top,
            paddingBottom: 24 + insets.bottom,
          },
        ]}
      >
        <Text style={styles.title}>{t("pairing.pairTitle")}</Text>
        <Text style={styles.hint}>{t("pairing.pairSubtitle")}</Text>

        {/*
          The signed two-option segment replaces the old text toggle. It is
          state, not a route: switching never clears a typed address, email,
          password or node link.
        */}
        <View style={styles.segment} testID="pair-segment">
          {(["hub", "node"] as const).map((option) => {
            const selected = segment === option;
            return (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected }}
                key={option}
                onPress={() => setSegment(option)}
                style={styles.segmentTouch}
                testID={`pair-segment-${option}`}
              >
                <View
                  style={[
                    styles.segmentCapsule,
                    selected && styles.segmentCapsuleSelected,
                  ]}
                  testID={`pair-segment-${option}-capsule`}
                >
                  <Text
                    style={[
                      styles.segmentText,
                      selected && styles.segmentTextSelected,
                    ]}
                  >
                    {t(
                      option === "hub"
                        ? "pairing.hubAccountSegment"
                        : "pairing.nodeSegment",
                    )}
                  </Text>
                </View>
              </Pressable>
            );
          })}
        </View>

        {segment === "hub" ? (
          <>
            <View style={styles.field} testID="pair-field-address">
              <Text style={styles.fieldLabel} testID="pair-label-address">
                {t("pairing.hubAddressLabel")}
              </Text>
              <TextInput
                accessibilityLabel={t("pairing.hubPlaceholder")}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                onChangeText={(value) => {
                  setHubTyped(value);
                  // A refused sign-in belongs to the address it was tried on.
                  setHubErrorCode(null);
                  setHubReason(null);
                  // A confirmation belongs to the exact address it was given
                  // for: any edit drops it, and the warning asks again.
                  confirmed.current = null;
                  setPlaintextOrigin(null);
                  // A changed address is a different Hub: the methods listed
                  // for the previous one do not apply.
                  if (hubStatus !== null && value !== hubStatus.origin) {
                    setHubStatus(null);
                  }
                }}
                onSubmitEditing={() => {
                  void probe();
                }}
                placeholder={t("pairing.hubPlaceholder")}
                placeholderTextColor={colors.muted}
                returnKeyType="go"
                style={styles.input}
                testID="pair-address"
                value={hubTyped}
              />
            </View>
            {plaintextOrigin !== null ? (
              <View
                accessibilityRole="alert"
                style={styles.warning}
                testID="pair-insecure-card"
              >
                <Text style={styles.warningTitle}>
                  {t("pairing.hubPlaintextTitle")}
                </Text>
                <Text style={styles.warningBody}>
                  {t("pairing.hubPlaintextBody")}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  disabled={hubBusy}
                  onPress={confirmPlaintext}
                  style={[styles.primary, hubBusy && styles.primaryDisabled]}
                  testID="pair-insecure-confirm"
                >
                  <Text style={styles.primaryText}>
                    {t("pairing.hubPlaintextConfirm")}
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => setPlaintextOrigin(null)}
                  style={styles.secondaryAction}
                  testID="pair-insecure-cancel"
                >
                  <Text style={styles.secondaryText}>
                    {t("pairing.hubPlaintextCancel")}
                  </Text>
                </Pressable>
              </View>
            ) : null}
            {/*
              One primary action at a time: while the warning is up, 仍然继续
              is the only one, and the address button returns if it is
              cancelled.
            */}
            {hubStatus === null ? (
              plaintextOrigin === null ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityState={{ busy: hubBusy, disabled: hubBusy }}
                  disabled={hubBusy}
                  onPress={() => {
                    void probe();
                  }}
                  style={[styles.primary, hubBusy && styles.primaryDisabled]}
                  testID="pair-continue"
                >
                  <Text style={styles.primaryText}>
                    {t(hubBusy ? "pairing.hubChecking" : "pairing.hubContinue")}
                  </Text>
                </Pressable>
              ) : null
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
                    <Text style={styles.secondaryText}>
                      {t("pairing.hubBack")}
                    </Text>
                  </Pressable>
                </View>

                {passwordListed ? (
                  <>
                    <Text style={styles.hint}>
                      {t("pairing.hubPasswordHint")}
                    </Text>
                    <View style={styles.field} testID="pair-field-email">
                      <Text style={styles.fieldLabel} testID="pair-label-email">
                        {t("pairing.emailFieldLabel")}
                      </Text>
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
                      />
                    </View>
                    <View style={styles.field} testID="pair-field-password">
                      <Text
                        style={styles.fieldLabel}
                        testID="pair-label-password"
                      >
                        {t("pairing.passwordFieldLabel")}
                      </Text>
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
                          accessibilityLabel={t(
                            revealed
                              ? "pairing.hidePassword"
                              : "pairing.showPassword",
                          )}
                          accessibilityRole="button"
                          onPress={() => setRevealed((shown) => !shown)}
                          style={styles.reveal}
                          testID="pair-reveal"
                        >
                          <Text style={styles.revealText}>
                            {t(
                              revealed
                                ? "pairing.hidePassword"
                                : "pairing.showPassword",
                            )}
                          </Text>
                        </Pressable>
                      </View>
                    </View>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityState={{
                        busy: hubBusy,
                        disabled:
                          hubBusy || email.trim() === "" || password === "",
                      }}
                      disabled={
                        hubBusy || email.trim() === "" || password === ""
                      }
                      onPress={() => {
                        void signIn();
                      }}
                      style={[
                        styles.primary,
                        (hubBusy || email.trim() === "" || password === "") &&
                          styles.primaryDisabled,
                      ]}
                      testID="pair-sign-in"
                    >
                      <Text style={styles.primaryText}>
                        {t(
                          hubBusy
                            ? "pairing.hubSigningIn"
                            : "pairing.hubSignIn",
                        )}
                      </Text>
                    </Pressable>
                  </>
                ) : null}

                {oidcOnly ? (
                  <Text accessibilityRole="alert" style={styles.hint}>
                    {t("pairing.hubOidcPending")}
                  </Text>
                ) : null}
                {needsOwner ? (
                  <Text accessibilityRole="alert" style={styles.reason}>
                    {t("pairing.hubNeedsOwner")}
                  </Text>
                ) : null}
              </View>
            )}

            {reasonKey !== null &&
            !(needsOwner && hubReason === "no-accounts") ? (
              <Text accessibilityRole="alert" style={styles.reason}>
                {reasonKey}
              </Text>
            ) : null}
          </>
        ) : (
          <View style={styles.section}>
            <Text style={styles.subtitle}>{t("pairing.hubNodeTitle")}</Text>
            <Text style={styles.hint}>{t("pairing.hint")}</Text>
            <View style={styles.field} testID="pair-field-node">
              <Text style={styles.fieldLabel} testID="pair-label-node">
                {t("pairing.nodeLinkLabel")}
              </Text>
              <TextInput
                accessibilityLabel={t("pairing.hint")}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                onChangeText={setTyped}
                onSubmitEditing={() => {
                  void submitNode();
                }}
                placeholder={t("pairing.placeholder")}
                placeholderTextColor={colors.muted}
                ref={inputRef}
                returnKeyType="go"
                style={styles.input}
                testID="pair-node-link"
                value={typed}
              />
            </View>
            {nodeView.bodyKey !== null ? (
              <Text accessibilityRole="alert" style={styles.reason}>
                {t(nodeView.bodyKey)}
              </Text>
            ) : null}
            <Pressable
              accessibilityLabel={t(nodeView.actionKey)}
              accessibilityRole="button"
              accessibilityState={{ busy, disabled: !nodeView.canSubmit }}
              disabled={!nodeView.canSubmit}
              onPress={() => {
                void submitNode();
              }}
              style={[
                styles.primary,
                !nodeView.canSubmit && styles.primaryDisabled,
              ]}
              testID="pair-submit"
            >
              <Text style={styles.primaryText}>{t(nodeView.actionKey)}</Text>
            </Pressable>
            {/*
              R-rn-qr-pair — the node prints this link as a QR in --lan /
              --tailscale mode. Scanning is the secondary way in; the paste box
              above stays the fallback and keeps what was typed.
            */}
            <Pressable
              accessibilityRole="button"
              onPress={() => router.push("/scan")}
              style={styles.secondaryAction}
            >
              <Text style={styles.secondaryText}>{t("scan.open")}</Text>
            </Pressable>
          </View>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const makeStyles = (colors: Palette) => StyleSheet.create({
  container: {
    backgroundColor: colors.bg,
    flex: 1,
  },
  form: {
    alignSelf: "center",
    flexGrow: 1,
    gap: 12,
    maxWidth: 420,
    padding: 24,
    width: "100%",
  },
  section: {
    gap: 10,
  },
  title: {
    color: colors.text,
    fontSize: 28,
    fontWeight: "700",
  },
  subtitle: {
    color: colors.text,
    fontSize: 18,
    fontWeight: "600",
  },
  hint: {
    color: colors.secondary,
    fontSize: 15,
  },
  field: {
    gap: 6,
  },
  fieldLabel: {
    color: colors.secondary,
    fontSize: 13,
    fontWeight: "500",
  },
  input: {
    borderColor: colors.hairlineStrong,
    borderRadius: radius.bubble,
    borderWidth: 1,
    color: colors.text,
    fontSize: 16,
    minHeight: 44,
    paddingHorizontal: 12,
  },
  passwordRow: {
    position: "relative",
  },
  passwordInput: {
    paddingRight: 64,
  },
  reveal: {
    alignItems: "center",
    bottom: 0,
    justifyContent: "center",
    minHeight: 44,
    minWidth: 44,
    paddingHorizontal: 8,
    position: "absolute",
    right: 4,
    top: 0,
  },
  revealText: {
    color: colors.blueInk,
    fontSize: 13,
  },
  segment: {
    backgroundColor: colors.fill,
    borderRadius: 8,
    flexDirection: "row",
    padding: 2,
  },
  segmentTouch: {
    flex: 1,
    justifyContent: "center",
    minHeight: 44,
  },
  segmentCapsule: {
    alignItems: "center",
    borderRadius: 7,
    height: 32,
    justifyContent: "center",
  },
  segmentCapsuleSelected: {
    backgroundColor: colors.elevated,
  },
  segmentText: {
    color: colors.muted,
    fontSize: 13,
  },
  segmentTextSelected: {
    color: colors.text,
    fontWeight: "600",
  },
  reason: {
    color: colors.redInk,
    fontSize: 15,
  },
  warning: {
    backgroundColor: colors.fill,
    borderColor: colors.orangeInk,
    borderRadius: 8,
    borderWidth: 1,
    gap: 10,
    padding: 12,
  },
  warningTitle: {
    color: colors.orangeInk,
    fontSize: 16,
    fontWeight: "600",
  },
  warningBody: {
    color: colors.secondary,
    fontSize: 15,
  },
  primary: {
    alignItems: "center",
    backgroundColor: colors.blue,
    borderRadius: radius.card,
    justifyContent: "center",
    minHeight: 48,
    paddingHorizontal: 16,
  },
  primaryDisabled: {
    opacity: 0.5,
  },
  primaryText: {
    color: colors.onBrand,
    fontSize: 17,
    fontWeight: "600",
  },
  secondaryAction: {
    justifyContent: "center",
    minHeight: 44,
  },
  secondaryText: {
    color: colors.blueInk,
    fontSize: 16,
  },
  originRow: {
    gap: 4,
  },
  origin: {
    color: colors.text,
    fontSize: 15,
    fontWeight: "600",
  },
});
