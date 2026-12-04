import { useEffect, useMemo, useRef } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View, type ViewInstance } from "react-native";
import { cacheRateLabel, formatTokenCount, summarizeUsage } from "../../../ui/src/lib/usage";
import { focusNode } from "../a11y/focus";
import { transportReasonKey } from "../api/transport";
import type { Translate } from "../i18n";
import { USAGE_WINDOWS, type ProvidersView, type UsageWindowDays } from "../providers/providersModel";
import { agentColor } from "../theme/agentColor";
import { tabular, wash, type Palette } from "../theme/tokens";
import { useTheme } from "../theme/useTheme";
import { usageByAgent } from "../usage/usageByAgent";
import UsageSkeleton from "./UsageSkeleton";
import { EmptyState, RetryButton, StatusDot } from "./ui";

export type ProviderUsageScreenProps = {
  state: ProvidersView;
  t: Translate;
  onSelectWindow: (days: UsageWindowDays) => void;
  onRefresh?: () => void;
  onClose?: () => void;
  autoFocus?: boolean;
};

const WINDOW_LABEL_KEYS: Record<UsageWindowDays, string> = { 7: "usage.thisWeek", 30: "usage.days30", 90: "usage.days90" };
const NO_VALUE = "—";
const formatSpend = (cost: number): string => `$${cost.toFixed(cost < 0.01 ? 4 : 3)}`;

export default function ProviderUsage({ state, t, onSelectWindow, onRefresh, onClose, autoFocus }: ProviderUsageScreenProps) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const titleRef = useRef<ViewInstance | null>(null);
  useEffect(() => {
    if (autoFocus) focusNode(titleRef);
  }, [autoFocus]);

  const totals = summarizeUsage(state.usage);
  const agents = useMemo(() => usageByAgent(state.usage), [state.usage]);
  const deviceEmpty = state.status === "empty";
  const expired = state.status === "failed" && state.error?.reason === "expired";
  const hasData = state.providers.length > 0 || state.usage.length > 0;
  const showTiles = !deviceEmpty && !expired && (state.status === "ready" || hasData);
  const notice =
    state.status === "offline" && (hasData || state.error?.stale)
      ? t("settings.disconnected")
      : state.error?.stale
        ? t("agents.intervalFailed")
        : state.error
          ? t(transportReasonKey(state.error.reason))
          : null;
  const canRetry = Boolean(onRefresh) && (state.status === "failed" || state.status === "offline");

  const tileRows: [string, string, string][] = [
    ["spend", t("usage.spend"), totals.empty ? NO_VALUE : formatSpend(totals.cost)],
    ["tokens", t("usage.tokens"), totals.empty ? NO_VALUE : formatTokenCount(totals.tokens)],
    [
      "cache",
      t("usage.cacheHitRate"),
      totals.empty
        ? NO_VALUE
        : cacheRateLabel(totals.cacheStatus, totals.cacheEligible > 0 ? totals.cacheRead / totals.cacheEligible : null),
    ],
    ["tasks", t("usage.tasks"), totals.empty ? NO_VALUE : String(totals.tasks)],
  ];

  return (
    <ScrollView contentContainerStyle={styles.content} style={styles.screen} testID="provider-usage-screen">
      <View style={styles.header}>
        <Text accessibilityRole="header" ref={titleRef} style={styles.headerTitle} testID="usage-title">{t("usage.title")}</Text>
        {onClose ? (
          <RetryButton accessibilityLabel={t("app.close")} label={t("app.close")} onPress={onClose} style={styles.control} testID="usage-close" textStyle={styles.controlText} />
        ) : null}
      </View>

      <View style={styles.segmented} testID="usage-window-control">
        {USAGE_WINDOWS.map((days) => {
          const selected = state.days === days;
          const label = t(WINDOW_LABEL_KEYS[days]);
          return (
            <Pressable
              accessibilityLabel={label}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              key={days}
              onPress={() => onSelectWindow(days)}
              style={[styles.window, selected && styles.windowSelected]}
              testID={`usage-window:${days}`}
            >
              <Text style={[styles.windowText, selected && styles.windowTextSelected]}>{label}</Text>
            </Pressable>
          );
        })}
      </View>

      {state.status === "loading" && !hasData ? <UsageSkeleton t={t} /> : null}

      {notice ? (
        <View style={styles.notice}>
          <Text accessibilityRole="alert" style={styles.noticeText}>{notice}</Text>
          {canRetry && onRefresh ? (
            <RetryButton accessibilityLabel={t("pairing.retry")} label={t("pairing.retry")} onPress={onRefresh} style={styles.control} testID="usage-retry" textStyle={styles.controlText} />
          ) : null}
        </View>
      ) : null}

      {deviceEmpty ? <EmptyState colors={colors} hints={[t("agents.emptyUsageHint")]} title={t("agents.emptyUsageDevice")} /> : null}

      {agents.length > 0 ? (
        <View style={styles.agents} testID="usage-agents">
          {agents.map((entry) => {
            const tint = agentColor(colors, entry.agent);
            const percent = Math.round(entry.share * 100);
            return (
              <View key={entry.agent} style={styles.agentRow} testID={`usage-agent:${entry.agent}`}>
                <View style={styles.agentHeading}>
                  <StatusDot color={tint} size={10} testID={`usage-agent-dot:${entry.agent}`} />
                  <Text style={styles.agentName}>{entry.agent}</Text>
                  <Text style={styles.agentCost}>{formatSpend(entry.cost)}</Text>
                </View>
                <View style={styles.agentTrack} testID={`usage-agent-track:${entry.agent}`}>
                  <View style={[styles.agentBar, { backgroundColor: tint, width: `${percent}%` }]} testID={`usage-agent-bar:${entry.agent}`} />
                </View>
                <Text style={styles.agentDetail}>
                  {`${percent}% · ${t("chat.progress.input")} ${formatTokenCount(entry.inputTokens)} · ${t("chat.progress.output")} ${formatTokenCount(entry.outputTokens)}`}
                </Text>
              </View>
            );
          })}
          <View style={styles.totalRule} />
          <Text style={styles.windowTotal} testID="usage-window-total">
            {`${t("usage.spend")} ${formatSpend(totals.cost)} · ${t("usage.tokens")} ${formatTokenCount(totals.tokens)}`}
          </Text>
        </View>
      ) : null}

      {showTiles ? (
        <>
          <View style={styles.tiles}>
            {tileRows.map(([id, label, value]) => (
              <View key={id} style={styles.tile} testID={`tile:${id}`}>
                <Text style={styles.tileLabel}>{label}</Text>
                <Text style={styles.tileValue}>{value}</Text>
              </View>
            ))}
          </View>
          {state.status === "ready" && totals.empty ? <Text style={styles.quiet}>{t("agents.emptyUsage")}</Text> : null}
        </>
      ) : null}

      {state.providers.length > 0 || state.providerListError ? (
        <View style={styles.providers}>
          {state.providers.map((provider) => (
            <View key={provider.id} style={styles.provider} testID={`provider:${provider.id}`}>
              <View style={styles.providerHeading}>
                <Text style={styles.providerName}>{provider.name || provider.model || provider.id}</Text>
                {provider.active ? <Text style={styles.activeBadge}>{t("settings.provider.activeBadge")}</Text> : null}
              </View>
              <Text style={styles.providerSummary}>{`${provider.model} · ${provider.kind}`}</Text>
            </View>
          ))}
          {state.providerListError ? (
            <Text accessibilityRole="alert" style={styles.providerNotice} testID="usage-provider-list-error">
              {t("usage.providerListUnavailable")}
            </Text>
          ) : null}
        </View>
      ) : null}
    </ScrollView>
  );
}

const makeStyles = (colors: Palette) =>
  StyleSheet.create({
    activeBadge: { color: colors.blueInk, fontSize: 12, fontWeight: "700", letterSpacing: 0.6, textTransform: "uppercase" },
    agentBar: { borderRadius: 3, height: 6 },
    agentCost: { color: colors.text, fontSize: 15, fontWeight: "600", marginLeft: "auto", textAlign: "right", ...tabular },
    agentDetail: { color: colors.muted, fontSize: 12 },
    agentHeading: { alignItems: "center", flexDirection: "row", gap: 8 },
    agentName: { color: colors.text, flexShrink: 1, fontSize: 16, fontWeight: "600" },
    agentRow: { gap: 6 },
    agents: { gap: 14 },
    agentTrack: { backgroundColor: colors.fill, borderRadius: 3, height: 6, overflow: "hidden" },
    content: { gap: 12, padding: 16, paddingBottom: 32 },
    control: { alignItems: "center", borderColor: colors.hairlineStrong, borderRadius: 8, borderWidth: 1, justifyContent: "center", minHeight: 44, minWidth: 44, paddingHorizontal: 12, paddingVertical: 8 },
    controlText: { color: colors.blueInk, fontSize: 15, fontWeight: "600" },
    header: { alignItems: "center", flexDirection: "row", gap: 12, justifyContent: "space-between" },
    headerTitle: { color: colors.text, fontSize: 20, fontWeight: "700" },
    notice: { alignItems: "center", backgroundColor: wash(colors.orange, 0.15), borderRadius: 8, flexDirection: "row", flexWrap: "wrap", gap: 8, padding: 12 },
    noticeText: { color: colors.orangeInk, flexShrink: 1, fontSize: 14 },
    provider: { borderColor: colors.hairlineStrong, borderRadius: 12, borderWidth: 1, gap: 4, padding: 12 },
    providerHeading: { alignItems: "center", flexDirection: "row", flexWrap: "wrap", gap: 8 },
    providerName: { color: colors.text, flexShrink: 1, fontSize: 16, fontWeight: "600" },
    providerNotice: { color: colors.muted, fontSize: 14 },
    providers: { gap: 8 },
    providerSummary: { color: colors.muted, fontFamily: "monospace", fontSize: 13 },
    quiet: { color: colors.muted, fontSize: 14 },
    screen: { flex: 1 },
    segmented: { backgroundColor: colors.fill, borderRadius: 8, flexDirection: "row", gap: 2, padding: 2 },
    tile: { backgroundColor: colors.fill, borderRadius: 12, flexBasis: "47%", flexGrow: 1, gap: 4, padding: 12 },
    tileLabel: { color: colors.muted, fontSize: 12, fontWeight: "600", letterSpacing: 0.6, textTransform: "uppercase" },
    tiles: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
    tileValue: { color: colors.text, fontSize: 22, fontVariant: ["tabular-nums"], fontWeight: "700" },
    totalRule: { backgroundColor: colors.hairline, height: 1 },
    window: { alignItems: "center", borderRadius: 6, flex: 1, justifyContent: "center", minHeight: 44, minWidth: 44, paddingHorizontal: 8, paddingVertical: 8 },
    windowSelected: { backgroundColor: colors.elevated },
    windowText: { color: colors.muted, fontSize: 13 },
    windowTextSelected: { color: colors.text, fontWeight: "600" },
    windowTotal: { color: colors.muted, fontSize: 13, ...tabular },
  });
