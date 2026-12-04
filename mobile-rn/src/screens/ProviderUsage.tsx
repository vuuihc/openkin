
import { useEffect, useMemo, useRef } from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type ViewInstance,
} from "react-native";
import {
  cacheRateLabel,
  formatTokenCount,
  summarizeUsage,
} from "../../../ui/src/lib/usage";
import { focusNode } from "../a11y/focus";
import { agentColor } from "../theme/agentColor";
import { useTheme } from "../theme/useTheme";
import { tabular, wash, type Palette } from "../theme/tokens";
import {
  USAGE_WINDOWS,
  type ProviderEntry,
  type ProvidersReason,
  type ProvidersView,
  type UsageWindowDays,
} from "../providers/providersModel";
import {
  usageByAgent,
  type AgentUsage,
} from "../usage/usageByAgent";
import UsageSkeleton from "./UsageSkeleton";

type Translate = (
  key: string,
  params?: Record<string, string | number>,
) => string;

export type ProviderUsageScreenProps = {
  state: ProvidersView;
  t: Translate;
  onSelectWindow: (days: UsageWindowDays) => void;
  onRefresh?: () => void;
  onClose?: () => void;
  autoFocus?: boolean;
};

const WINDOW_LABEL_KEYS: Record<UsageWindowDays, string> = {
  7: "usage.thisWeek",
  30: "usage.days30",
  90: "usage.days90",
};

/** No usage in the window reads as an em dash, never as a zero (usage.ts:35-37). */
const NO_VALUE = "—";

function formatSpend(cost: number): string {
  if (cost < 0.01) return `$${cost.toFixed(4)}`;
  return `$${cost.toFixed(3)}`;
}

/** The catalogue sentence for a transport reason (never a raw code). */
function failureKey(reason: ProvidersReason): string {
  switch (reason) {
    case "expired":
      return "pairing.expired";
    case "rejected":
      return "pairing.rejected";
    case "offline":
      return "pairing.deviceOffline";
    default:
      return "pairing.unreachable";
  }
}

function AgentRow({
  colors,
  entry,
  styles,
  t,
}: {
  colors: Palette;
  entry: AgentUsage;
  styles: Styles;
  t: Translate;
}) {
  const tint = agentColor(colors, entry.agent);
  const percent = Math.round(entry.share * 100);
  const detail = `${percent}% · ${t("chat.progress.input")} ${formatTokenCount(
    entry.inputTokens,
  )} · ${t("chat.progress.output")} ${formatTokenCount(entry.outputTokens)}`;
  return (
    <View style={styles.agentRow} testID={`usage-agent:${entry.agent}`}>
      <View style={styles.agentHeading}>
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={[styles.identityDot, { backgroundColor: tint }]}
          testID={`usage-agent-dot:${entry.agent}`}
        />
        <Text style={styles.agentName}>{entry.agent}</Text>
        <Text style={styles.agentCost}>{formatSpend(entry.cost)}</Text>
      </View>
      <View
        style={styles.agentTrack}
        testID={`usage-agent-track:${entry.agent}`}
      >
        <View
          style={[
            styles.agentBar,
            { backgroundColor: tint, width: `${percent}%` },
          ]}
          testID={`usage-agent-bar:${entry.agent}`}
        />
      </View>
      <Text style={styles.agentDetail}>{detail}</Text>
    </View>
  );
}

function Tile({
  label,
  styles,
  testID,
  value,
}: {
  label: string;
  styles: Styles;
  testID: string;
  value: string;
}) {
  return (
    <View style={styles.tile} testID={`tile:${testID}`}>
      <Text style={styles.tileLabel}>{label}</Text>
      <Text style={styles.tileValue}>{value}</Text>
    </View>
  );
}

function ProviderRow({
  provider,
  styles,
  t,
}: {
  provider: ProviderEntry;
  styles: Styles;
  t: Translate;
}) {
  const name = provider.name || provider.model || provider.id;
  return (
    <View style={styles.provider} testID={`provider:${provider.id}`}>
      <View style={styles.providerHeading}>
        <Text style={styles.providerName}>{name}</Text>
        {provider.active ? (
          <Text style={styles.activeBadge}>
            {t("settings.provider.activeBadge")}
          </Text>
        ) : null}
      </View>
      <Text style={styles.providerSummary}>
        {`${provider.model} · ${provider.kind}`}
      </Text>
    </View>
  );
}

export default function ProviderUsage({
  state,
  t,
  onSelectWindow,
  onRefresh,
  onClose,
  autoFocus,
}: ProviderUsageScreenProps) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const titleRef = useRef<ViewInstance | null>(null);
  useEffect(() => {
    if (autoFocus) focusNode(titleRef);
  }, [autoFocus]);

  const totals = summarizeUsage(state.usage);
  const agents = useMemo(() => usageByAgent(state.usage), [state.usage]);
  // The model's two kinds of "nothing" (`providersModel.ts:252-258`).
  const deviceEmpty = state.status === "empty";
  const expired =
    state.status === "failed" && state.error?.reason === "expired";
  // The last good rows a failed or offline read kept (`providersModel.ts:222-229`).
  const hasData = state.providers.length > 0 || state.usage.length > 0;
  const showTiles =
    !deviceEmpty && !expired && (state.status === "ready" || hasData);
  const showSkeleton = state.status === "loading" && !hasData;

  const notice =
    state.status === "offline" && (hasData || state.error?.stale)
      ? t("settings.disconnected")
      : state.error?.stale
        ? t("agents.intervalFailed")
        : state.error
          ? t(failureKey(state.error.reason))
          : null;
  const canRetry =
    Boolean(onRefresh) &&
    (state.status === "failed" || state.status === "offline");

  return (
    <ScrollView
      contentContainerStyle={styles.content}
      style={styles.screen}
      testID="provider-usage-screen"
    >
      <View style={styles.header}>
        <Text
          accessibilityRole="header"
          ref={titleRef}
          style={styles.headerTitle}
          testID="usage-title"
        >
          {t("usage.title")}
        </Text>
        {onClose ? (
          <Pressable
            accessibilityLabel={t("app.close")}
            accessibilityRole="button"
            onPress={onClose}
            style={styles.control}
            testID="usage-close"
          >
            <Text style={styles.controlText}>{t("app.close")}</Text>
          </Pressable>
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
              <Text
                style={[
                  styles.windowText,
                  selected && styles.windowTextSelected,
                ]}
              >
                {label}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {showSkeleton ? <UsageSkeleton t={t} /> : null}

      {notice ? (
        <View style={styles.notice}>
          <Text accessibilityRole="alert" style={styles.noticeText}>
            {notice}
          </Text>
          {canRetry ? (
            <Pressable
              accessibilityLabel={t("pairing.retry")}
              accessibilityRole="button"
              onPress={onRefresh}
              style={styles.control}
              testID="usage-retry"
            >
              <Text style={styles.controlText}>{t("pairing.retry")}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {deviceEmpty ? (
        <View style={styles.empty}>
          <Text style={styles.emptyTitle}>{t("agents.emptyUsageDevice")}</Text>
          <Text style={styles.emptyHint}>{t("agents.emptyUsageHint")}</Text>
        </View>
      ) : null}

      {agents.length > 0 ? (
        <View style={styles.agents} testID="usage-agents">
          {agents.map((entry) => (
            <AgentRow
              colors={colors}
              entry={entry}
              key={entry.agent}
              styles={styles}
              t={t}
            />
          ))}
          <View style={styles.totalRule} />
          <Text style={styles.windowTotal} testID="usage-window-total">
            {`${t("usage.spend")} ${formatSpend(totals.cost)} · ${t(
              "usage.tokens",
            )} ${formatTokenCount(totals.tokens)}`}
          </Text>
        </View>
      ) : null}

      {showTiles ? (
        <>
          <View style={styles.tiles}>
            <Tile
              label={t("usage.spend")}
              styles={styles}
              testID="spend"
              value={totals.empty ? NO_VALUE : formatSpend(totals.cost)}
            />
            <Tile
              label={t("usage.tokens")}
              styles={styles}
              testID="tokens"
              value={totals.empty ? NO_VALUE : formatTokenCount(totals.tokens)}
            />
            <Tile
              label={t("usage.cacheHitRate")}
              styles={styles}
              testID="cache"
              value={
                totals.empty
                  ? NO_VALUE
                  : cacheRateLabel(
                      totals.cacheStatus,
                      totals.cacheEligible > 0
                        ? totals.cacheRead / totals.cacheEligible
                        : null,
                    )
              }
            />
            <Tile
              label={t("usage.tasks")}
              styles={styles}
              testID="tasks"
              value={totals.empty ? NO_VALUE : String(totals.tasks)}
            />
          </View>
          {state.status === "ready" && totals.empty ? (
            <Text style={styles.quiet}>{t("agents.emptyUsage")}</Text>
          ) : null}
        </>
      ) : null}

      {state.providers.length > 0 || state.providerListError ? (
        <View style={styles.providers}>
          {state.providers.map((provider) => (
            <ProviderRow
              key={provider.id}
              provider={provider}
              styles={styles}
              t={t}
            />
          ))}
          {state.providerListError ? (
            <Text
              accessibilityRole="alert"
              style={styles.providerNotice}
              testID="usage-provider-list-error"
            >
              {t("usage.providerListUnavailable")}
            </Text>
          ) : null}
        </View>
      ) : null}
    </ScrollView>
  );
}

const makeStyles = (colors: Palette) => StyleSheet.create({
  /** Every chip, the close control and the retry are ≥44pt (TASTE 11). */
  control: {
    alignItems: "center",
    borderColor: colors.hairlineStrong,
    borderRadius: 8,
    borderWidth: 1,
    justifyContent: "center",
    minHeight: 44,
    minWidth: 44,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  controlText: {
    color: colors.blueInk,
    fontSize: 15,
    fontWeight: "600",
  },
  activeBadge: {
    color: colors.blueInk,
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 0.6,
    textTransform: "uppercase",
  },
  /** The identity colour's proportional fill; the track is the quiet part. */
  agentBar: {
    borderRadius: 3,
    height: 6,
  },
  agentCost: {
    color: colors.text,
    fontSize: 15,
    fontWeight: "600",
    marginLeft: "auto",
    textAlign: "right",
    ...tabular,
  },
  agentDetail: {
    color: colors.muted,
    fontSize: 12,
  },
  agentHeading: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
  },
  agentName: {
    color: colors.text,
    flexShrink: 1,
    fontSize: 16,
    fontWeight: "600",
  },
  agentRow: {
    gap: 6,
  },
  /** One block per spending agent, closed by the window total. */
  agents: {
    gap: 14,
  },
  agentTrack: {
    backgroundColor: colors.fill,
    borderRadius: 3,
    height: 6,
    overflow: "hidden",
  },
  content: {
    gap: 12,
    padding: 16,
    paddingBottom: 32,
  },
  empty: {
    alignItems: "center",
    gap: 8,
    padding: 24,
  },
  emptyHint: {
    color: colors.muted,
    fontSize: 14,
    textAlign: "center",
  },
  emptyTitle: {
    color: colors.text,
    fontSize: 16,
    fontWeight: "600",
  },
  header: {
    alignItems: "center",
    flexDirection: "row",
    gap: 12,
    justifyContent: "space-between",
  },
  headerTitle: {
    color: colors.text,
    fontSize: 20,
    fontWeight: "700",
  },
  /** The 10pt decorative mark; the row's text carries the meaning. */
  identityDot: {
    borderRadius: 5,
    height: 10,
    width: 10,
  },
  notice: {
    alignItems: "center",
    backgroundColor: wash(colors.orange, 0.15),
    borderRadius: 8,
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
    padding: 12,
  },
  noticeText: {
    color: colors.orangeInk,
    flexShrink: 1,
    fontSize: 14,
  },
  provider: {
    borderColor: colors.hairlineStrong,
    borderRadius: 12,
    borderWidth: 1,
    gap: 4,
    padding: 12,
  },
  providerHeading: {
    alignItems: "center",
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  providerName: {
    color: colors.text,
    flexShrink: 1,
    fontSize: 16,
    fontWeight: "600",
  },
  providers: {
    gap: 8,
  },
  providerNotice: {
    color: colors.muted,
    fontSize: 14,
  },
  providerSummary: {
    color: colors.muted,
    fontFamily: "monospace",
    fontSize: 13,
  },
  quiet: {
    color: colors.muted,
    fontSize: 14,
  },
  screen: {
    flex: 1,
  },
  /** One inset track: three equal segments, the chosen one elevated (R6). */
  segmented: {
    backgroundColor: colors.fill,
    borderRadius: 8,
    flexDirection: "row",
    gap: 2,
    padding: 2,
  },
  totalRule: {
    backgroundColor: colors.hairline,
    height: 1,
  },
  tile: {
    backgroundColor: colors.fill,
    borderRadius: 12,
    flexBasis: "47%",
    flexGrow: 1,
    gap: 4,
    padding: 12,
  },
  tileLabel: {
    color: colors.muted,
    fontSize: 12,
    fontWeight: "600",
    letterSpacing: 0.6,
    textTransform: "uppercase",
  },
  tileValue: {
    color: colors.text,
    fontVariant: ["tabular-nums"],
    fontSize: 22,
    fontWeight: "700",
  },
  tiles: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 12,
  },
  /** A 44pt target even though the visible track is denser (TASTE 11). */
  window: {
    alignItems: "center",
    borderRadius: 6,
    flex: 1,
    justifyContent: "center",
    minHeight: 44,
    paddingHorizontal: 8,
    paddingVertical: 8,
    minWidth: 44,
  },
  windowSelected: {
    backgroundColor: colors.elevated,
  },
  windowText: {
    color: colors.muted,
    fontSize: 13,
  },
  windowTextSelected: {
    color: colors.text,
    fontWeight: "600",
  },
  windowTotal: {
    color: colors.muted,
    fontSize: 13,
    ...tabular,
  },
});

type Styles = ReturnType<typeof makeStyles>;
