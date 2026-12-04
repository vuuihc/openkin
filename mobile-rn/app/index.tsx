import { useEffect, useState } from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { pairing, type AppState } from "../src/auth/pairing";
import { t } from "../src/i18n";
import { bootHref } from "../src/screens/pairModel";
import { useTheme } from "../src/theme/useTheme";
import { wash } from "../src/theme/tokens";

/**
 * KIN-MOBILE-001 R2b — the boot decision.
 *
 * The first frame is decided from the Keychain alone (`bootRoute`): a stored
 * session lands on the list shell immediately, no session opens the pairing
 * entry. The node is never awaited here — the list route runs the
 * authoritative resume after the first frame, and that resume is what
 * discovers an expired token and lands on `/pair?reason=expired`. The mounted
 * flag keeps a late answer from navigating a screen that moved on
 * (AGENTS.md §11).
 */
export default function IndexScreen() {
  const { colors, scheme } = useTheme();
  const router = useRouter();
  const [state, setState] = useState<AppState | null>(null);

  useEffect(() => {
    let mounted = true;
    void pairing
      .bootRoute()
      .then((next) => {
        if (!mounted) return;
        setState(next);
        router.replace(bootHref(next));
      })
      .catch(() => {
        if (mounted) router.replace("/pair");
      });
    return () => {
      mounted = false;
    };
  }, [router]);

  return (
    <View
      style={[styles.container, { backgroundColor: colors.page }]}
      testID="boot-splash"
    >
      <View
        testID="boot-halo"
        style={[
          styles.halo,
          { backgroundColor: wash(colors.blue, scheme === "dark" ? 0.22 : 0.14) },
        ]}
      />
      <View
        style={[styles.mark, { backgroundColor: colors.blue }]}
        testID="boot-mark"
      >
        <Text style={[styles.markText, { color: colors.onBrand }]}>K</Text>
      </View>
      <Text style={[styles.title, { color: colors.text }]}>Kin</Text>
      <Text style={[styles.subtitle, { color: colors.muted }]}>
        {t("app.splashTagline")}
      </Text>
      <ActivityIndicator
        accessibilityLabel={state === null ? t("common.loading") : undefined}
        color={colors.blueInk}
        style={styles.spinner}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    alignItems: "center",
    flex: 1,
    justifyContent: "center",
    overflow: "hidden",
    paddingHorizontal: 32,
  },
  halo: {
    borderRadius: 180,
    height: 360,
    opacity: 0.2,
    position: "absolute",
    top: -96,
    width: 360,
  },
  mark: {
    alignItems: "center",
    borderRadius: 24,
    height: 88,
    justifyContent: "center",
    marginBottom: 20,
    width: 88,
  },
  markText: {
    fontSize: 48,
    fontWeight: "800",
  },
  spinner: {
    marginTop: 28,
  },
  subtitle: {
    fontSize: 15,
    marginTop: 8,
    textAlign: "center",
  },
  title: {
    fontSize: 34,
    fontWeight: "700",
    letterSpacing: 0.2,
  },
});
