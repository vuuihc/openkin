import { useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ViewInstance,
} from "react-native";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { shouldShowGenericThinking, type ChatItem, type NoteStep, type ToolStep, type Turn } from "../../../ui/src/components/chat/transcriptProjection";
import { agentAvatarMeta } from "../../../ui/src/lib/agentMention";
import { formatTokenCount } from "../../../ui/src/lib/usage";
import type { Approval } from "../../../ui/src/api/contract";
import { focusNode } from "../a11y/focus";
import { transportReasonKey } from "../api/transport";
import type { Translate } from "../i18n";
import { glassFor } from "../native/glass";
import GlassSurface, { useReduceTransparency } from "../native/GlassSurface";
import { composerBottomInset, HEADER_ROW_HEIGHT, headerTopInset, headerTotalHeight, NO_INSETS } from "../native/insets";
import { canRetry } from "../native/reconnect";
import type { ProvidersView, UsageWindowDays } from "../providers/providersModel";
import { agentColor } from "../theme/agentColor";
import { radius, type Palette } from "../theme/tokens";
import { useTheme } from "../theme/useTheme";
import { sharedDraftMemory, type DraftMemory } from "../thread/draftMemory";
import { initialFollow, onContentGrew, onDragStart as followOnDragStart, onScroll as followOnScroll, type FollowState } from "../thread/follow";
import { sharedReadingMemory, type ReadingMemory, type ReadingPlace } from "../thread/readingMemory";
import type { SendOutcome, ThreadState } from "../thread/threadModel";
import { lastAgentTurnIndex, roundEndedUncleanly, spineFor, type SpineContext, type SpineTone } from "../thread/turnSpine";
import { approvalDecisionTitle, ApprovalsSection, type ApprovalsSectionProps } from "./Approvals";
import ConversationSkeleton from "./ConversationSkeleton";
import { MessageBody } from "./MarkdownBody";
import ProviderUsageSheet from "./ProviderUsageSheet";
import { MONO, RetryButton, StatusDot } from "./ui";

export const BACK_SIZE = 44;
export type HeaderStatusKey = "sessions.statusSucceeded" | "sessions.statusFailed" | null;

export function headerStatusKey(state: ThreadState, stoppedNote: string, awaitingApproval: boolean): HeaderStatusKey {
  if (awaitingApproval || state.status !== "ready") return null;
  const last = lastAgentTurnIndex(state.turns);
  const turn = last >= 0 ? state.turns[last] : undefined;
  if (!turn || turn.kind !== "agent") return null;
  if (turn.items.some((item) => item.kind === "error")) return "sessions.statusFailed";
  if (turn.items.some((item) => item.kind === "meta" && item.label === stoppedNote)) return null;
  return "sessions.statusSucceeded";
}

export type ConversationViewProps = {
  state: ThreadState;
  t: Translate;
  onBack: () => void;
  onRetry?: () => void;
  onReconnect?: () => void;
  approvals?: ApprovalsSectionProps;
  onSend?: (text: string) => unknown;
  onStop?: () => void;
  onWithdraw?: (id: string) => void;
  draftMemory?: DraftMemory;
  readingMemory?: ReadingMemory;
  usage?: {
    state: ProvidersView;
    onSelectWindow: (days: UsageWindowDays) => void;
    onRefresh?: () => void;
    onOpen?: () => void;
    onClose?: () => void;
  };
};

type SendFailure = Extract<SendOutcome, { ok: false }>["reason"];
const DETAIL_LIMIT = 4000;
const SPINE_COLOR: Record<SpineTone, keyof Palette> = { approval: "orange", done: "green", failed: "red", running: "blue" };
const STEP_STATUS_KEY: Record<ToolStep["status"], string> = {
  running: "chat.progress.running",
  error: "chat.progress.failed",
  done: "chat.progress.done",
};

const bounded = (text: string): string => (text.length <= DETAIL_LIMIT ? text : `${text.slice(0, DETAIL_LIMIT)}…`);

export const shouldShowNoAnswer = (state: ThreadState): boolean =>
  state.status === "ready" && !state.running && state.turns.length > 0 && state.turns[state.turns.length - 1]!.kind === "user";

export const shouldShowActivity = (state: ThreadState, showThinking: boolean): boolean =>
  state.status === "ready" && state.running && !showThinking && state.tokensUsed != null;

function itemText(item: ChatItem, decided: ReadonlyMap<string, Approval>, t: Translate): string {
  if (item.kind === "meta" && item.pending?.kind === "approval") {
    const approval = decided.get(item.pending.id);
    if (approval) return approvalDecisionTitle(approval.decision, t);
  }
  if (item.kind === "message" || item.kind === "compaction") return item.text;
  if (item.kind === "error") return item.message;
  return item.kind === "meta" ? item.label : "";
}

function inputText(input: unknown): string {
  if (typeof input === "string") return bounded(input);
  try {
    return bounded(JSON.stringify(input, null, 2) ?? "");
  } catch {
    return "";
  }
}

function ToolRow({
  step,
  expanded,
  onToggle,
  styles,
  t,
}: {
  step: ToolStep;
  expanded: boolean;
  onToggle: () => void;
  styles: Styles;
  t: Translate;
}) {
  const hasDetail = step.input !== undefined || !!step.output || !!step.summary;
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ expanded }} onPress={onToggle} style={styles.toolRow} testID={`conversation:tool:${step.key}`}>
      <View style={styles.toolHead}>
        <Text ellipsizeMode="tail" numberOfLines={1} style={styles.tool}>{step.name}</Text>
        <Text style={styles.toolStatus}>{t(STEP_STATUS_KEY[step.status] ?? "chat.progress.done")}</Text>
        {hasDetail ? <Text style={styles.toolToggle}>{t(expanded ? "chat.progress.hide" : "chat.progress.details")}</Text> : null}
      </View>
      {expanded ? (
        <View style={styles.toolDetail}>
          {step.input !== undefined ? (
            <>
              <Text style={styles.detailLabel}>{t("chat.progress.input")}</Text>
              <Text style={styles.detailText}>{inputText(step.input)}</Text>
            </>
          ) : null}
          {step.output ? (
            <>
              <Text style={styles.detailLabel}>{t("chat.progress.output")}</Text>
              <Text style={styles.detailText}>{bounded(step.output)}</Text>
            </>
          ) : null}
          {step.input === undefined && !step.output && step.summary ? <Text style={styles.detailText}>{bounded(step.summary)}</Text> : null}
        </View>
      ) : null}
    </Pressable>
  );
}

function ProgressRows({
  item,
  expandedSteps,
  onToggleStep,
  styles,
  t,
}: {
  item: Extract<ChatItem, { kind: "progress" }>;
  expandedSteps: Record<string, boolean>;
  onToggleStep: (key: string, next?: boolean) => void;
  styles: Styles;
  t: Translate;
}) {
  const rows: (NoteStep | ToolStep[])[] = [];
  for (const step of item.steps) {
    const prev = rows[rows.length - 1];
    if (step.kind === "note") rows.push(step);
    else if (Array.isArray(prev)) prev.push(step);
    else rows.push([step]);
  }
  const renderTool = (step: ToolStep, groupKey?: string) => (
    <ToolRow
      expanded={expandedSteps[step.key] === true}
      key={step.key}
      onToggle={() => {
        if (groupKey) onToggleStep(groupKey, true);
        onToggleStep(step.key);
      }}
      step={step}
      styles={styles}
      t={t}
    />
  );
  return (
    <View style={styles.progress}>
      {rows.map((row) => {
        if (!Array.isArray(row)) {
          return <Text key={row.key} numberOfLines={2} style={styles.note}>{row.text}</Text>;
        }
        if (row.length === 1) return renderTool(row[0]!);
        const key = `tools:${row[0]!.key}`;
        const expanded = expandedSteps[key] ?? row.some((s) => expandedSteps[s.key] === true);
        const running = row.filter((s) => s.status === "running").length;
        const failed = row.filter((s) => s.status === "error").length;
        const status =
          [running > 0 ? t("chat.progress.runningCalls", { count: running }) : null, failed > 0 ? t("chat.progress.failedCalls", { count: failed }) : null]
            .filter(Boolean)
            .join(" · ") || t("chat.progress.allCompleted");
        const label = `${t("chat.progress.toolCalls", { count: row.length })} · ${status}`;
        return (
          <View key={key} style={styles.toolGroup}>
            <Pressable
              accessibilityLabel={label}
              accessibilityRole="button"
              accessibilityState={{ expanded }}
              onPress={() => onToggleStep(key, !expanded)}
              style={styles.toolSummary}
              testID={`conversation:${key}`}
            >
              <Text style={styles.toolSummaryLabel}>{label}</Text>
              <Text style={styles.toolToggle}>{t(expanded ? "chat.progress.hide" : "chat.progress.details")}</Text>
            </Pressable>
            {expanded ? row.map((step) => renderTool(step, key)) : null}
          </View>
        );
      })}
    </View>
  );
}

function TurnBlock({
  turn,
  index,
  spine,
  decided,
  expandedSteps,
  onToggleStep,
  colors,
  styles,
  markdownStyles,
  t,
}: {
  turn: Turn;
  index: number;
  spine: SpineContext;
  decided: ReadonlyMap<string, Approval>;
  expandedSteps: Record<string, boolean>;
  onToggleStep: (key: string, next?: boolean) => void;
  colors: Palette;
  styles: Styles;
  markdownStyles: { blueInk: string; codeBackground: string; fillStrong: string; hairline: string };
  t: Translate;
}) {
  if (turn.kind === "user") {
    return (
      <View style={styles.bubble} testID={`conversation:turn:${index}`}>
        <Text style={styles.bubbleText}>{turn.item.text}</Text>
      </View>
    );
  }
  const tone = spineFor(turn, index, spine);
  const items: ChatItem[] = turn.kind === "agent" ? turn.items : [turn.item];
  return (
    <View style={[styles.turn, tone !== null && [styles.spine, { borderLeftColor: colors[SPINE_COLOR[tone]] }]]} testID={`conversation:turn:${index}`}>
      {turn.kind === "agent" ? (
        <View style={styles.identityRow} testID={`conversation:turn:${index}:identity`}>
          <StatusDot color={agentColor(colors, turn.speaker)} size={6} testID={`conversation:turn:${index}:identity-dot`} />
          <Text numberOfLines={1} style={styles.identityName}>{agentAvatarMeta(turn.speaker).label}</Text>
        </View>
      ) : null}
      {items.map((item) =>
        item.kind === "progress" ? (
          <ProgressRows expandedSteps={expandedSteps} item={item} key={`${index}:${item.key}`} onToggleStep={onToggleStep} styles={styles} t={t} />
        ) : item.kind === "message" ? (
          <MessageBody key={`${index}:${item.key}`} styles={markdownStyles} text={item.text} textStyle={styles.item} />
        ) : (
          <Text key={`${index}:${item.key}`} style={item.kind === "error" ? styles.errorItem : styles.item}>
            {itemText(item, decided, t)}
          </Text>
        ),
      )}
    </View>
  );
}

function Composer({
  state,
  t,
  onSend,
  onStop,
  onWithdraw,
  draftMemory,
  primaryTaken,
  colors,
  styles,
}: {
  state: ThreadState;
  t: Translate;
  onSend: (text: string) => unknown;
  onStop?: () => void;
  onWithdraw?: (id: string) => void;
  draftMemory: DraftMemory;
  primaryTaken: boolean;
  colors: Palette;
  styles: Styles;
}) {
  const [draft, setDraft] = useState(() => ({ taskId: state.taskId, text: draftMemory.read(state.taskId) }));
  const text = draft.taskId === state.taskId ? draft.text : "";
  const disconnected = state.banner !== null;
  const inFlight = useRef(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<{ taskId: string; reason: SendFailure } | null>(null);
  const canSend = text.trim().length > 0 && !disconnected && !sending;
  const filled = canSend && !primaryTaken;

  const send = (): void => {
    const trimmed = text.trim();
    if (!trimmed || disconnected || inFlight.current) return;
    const forTask = state.taskId;
    inFlight.current = true;
    setSending(true);
    setFailure(null);
    draftMemory.write(forTask, "");
    setDraft({ taskId: forTask, text: "" });
    void Promise.resolve(onSend(trimmed)).then((answer) => {
      inFlight.current = false;
      if (!live.current) return;
      setSending(false);
      if (typeof answer !== "object" || answer === null || !("ok" in answer)) return;
      const outcome = answer as SendOutcome;
      if (outcome.ok) return;
      if (draftMemory.read(forTask) === "") draftMemory.write(forTask, trimmed);
      setDraft((cur) => (cur.taskId === forTask && cur.text === "" ? { taskId: forTask, text: trimmed } : cur));
      setFailure({ taskId: forTask, reason: outcome.reason });
    });
  };

  return (
    <View style={styles.composer} testID="conversation:composerBar">
      <GlassSurface material="composer" style={StyleSheet.absoluteFill} />
      {state.sendQueue.length > 0 ? (
        <View style={styles.queue} testID="conversation:queue">
          {state.sendQueue.map((item) => (
            <View key={item.id} style={styles.queueRow}>
              <View style={styles.queueWords}>
                <Text style={styles.queueLabel}>{t("chat.queued")}</Text>
                <Text numberOfLines={2} style={styles.queueText}>{item.text}</Text>
              </View>
              <Pressable
                accessibilityLabel={t("chat.withdrawNamed", { text: item.text })}
                accessibilityRole="button"
                onPress={() => onWithdraw?.(item.id)}
                style={styles.withdraw}
                testID={`conversation:withdraw:${item.id}`}
              >
                <Text numberOfLines={2} style={styles.withdrawText}>{t("chat.withdraw")}</Text>
              </Pressable>
            </View>
          ))}
        </View>
      ) : null}
      {failure !== null && failure.taskId === state.taskId ? (
        <Text accessibilityRole="alert" style={styles.notice} testID="conversation:sendFailure">
          {t(transportReasonKey(failure.reason === "empty" || failure.reason === "stale" ? null : failure.reason, { fallback: "sessions.loadErrorHint", unreachable: "pairing.nodeUnreachable" }))}
        </Text>
      ) : null}
      <View style={styles.composerRow}>
        <TextInput
          accessibilityLabel={t("composer.placeholder")}
          multiline
          onChangeText={(next) => {
            draftMemory.write(state.taskId, next);
            setDraft({ taskId: state.taskId, text: next });
            setFailure(null);
          }}
          placeholder={t("composer.placeholder")}
          placeholderTextColor={colors.muted}
          style={styles.input}
          testID="conversation:composer"
          value={text}
        />
        <Pressable
          accessibilityLabel={t(sending ? "composer.sending" : "composer.send")}
          accessibilityRole="button"
          accessibilityState={{ disabled: !canSend, busy: sending }}
          disabled={!canSend}
          onPress={send}
          style={[styles.circle, filled && styles.circleFilled, !canSend && styles.circleDisabled]}
          testID="conversation:send"
        >
          {sending ? (
            <View style={styles.sendingCue}>
              <Text aria-hidden style={[styles.circleLabel, styles.circleLabelHidden]}>↑</Text>
              <ActivityIndicator accessibilityLabel={t("composer.sending")} style={StyleSheet.absoluteFill} testID="conversation:sending" />
            </View>
          ) : (
            <Text style={[styles.circleLabel, filled && styles.circleLabelFilled]}>↑</Text>
          )}
        </Pressable>
        {state.running ? (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: disconnected }}
            disabled={disconnected}
            onPress={() => onStop?.()}
            style={[styles.circle, styles.stopCircle, disconnected && styles.circleDisabled]}
            testID="conversation:stop"
          >
            <Text style={[styles.circleLabel, styles.stopCircleLabel]}>{t("composer.stop")}</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

export default function ConversationView({
  state,
  t,
  onBack,
  onRetry,
  onReconnect,
  approvals,
  onSend,
  onStop,
  onWithdraw,
  draftMemory = sharedDraftMemory,
  readingMemory = sharedReadingMemory,
  usage,
}: ConversationViewProps) {
  const insets = useContext(SafeAreaInsetsContext) ?? NO_INSETS;
  const { colors, scheme } = useTheme();
  const glass = glassFor({ reduceTransparency: useReduceTransparency(), platform: Platform.OS, scheme });
  const glassColor = glass.kind === "opaque" ? glass.color : "transparent";
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const markdownStyles = useMemo(
    () => ({ blueInk: colors.blueInk, codeBackground: colors.fill, fillStrong: colors.fillStrong, hairline: colors.hairlineStrong }),
    [colors],
  );

  const [usageOpen, setUsageOpen] = useState(false);
  const usageRef = useRef<ViewInstance | null>(null);
  const usageWasOpen = useRef(false);
  const [expandedSteps, setExpandedSteps] = useState<Record<string, boolean>>({});
  const follow = useRef<FollowState>(initialFollow());
  const place = useRef<ReadingPlace | null>(null);
  const restoring = useRef<number | null>(null);
  const listRef = useRef<FlatList<Turn>>(null);
  const titleRef = useRef<ViewInstance | null>(null);
  const movedFor = useRef<string | null>(null);
  const openedFor = useRef<string | null>(null);
  const lastContentHeight = useRef(0);
  const programmaticScroll = useRef(false);

  useEffect(() => {
    follow.current = initialFollow();
    restoring.current = null;
    openedFor.current = null;
    lastContentHeight.current = 0;
    setExpandedSteps({});
  }, [state.taskId]);

  useEffect(() => {
    const forTask = state.taskId;
    return () => {
      if (place.current !== null) readingMemory.write(forTask, place.current);
      place.current = null;
    };
  }, [state.taskId, readingMemory]);

  useEffect(() => {
    if (movedFor.current === state.taskId) return;
    if (state.title.trim() === "" && state.status !== "ready" && state.status !== "error") return;
    movedFor.current = state.taskId;
    focusNode(titleRef);
  }, [state.taskId, state.title, state.status]);

  useEffect(() => {
    if (usageWasOpen.current && !usageOpen) focusNode(usageRef);
    usageWasOpen.current = usageOpen;
  }, [usageOpen]);

  const toggleStep = (key: string, next?: boolean): void =>
    setExpandedSteps((cur) => ({ ...cur, [key]: next ?? cur[key] !== true }));

  const handleScroll = (event: NativeSyntheticEvent<NativeScrollEvent>): void => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    const programmatic = programmaticScroll.current && contentOffset.y > (place.current?.offset ?? 0);
    programmaticScroll.current = false;
    const target = restoring.current;
    if (target !== null) {
      follow.current = { pinned: false, opening: false };
      if (contentOffset.y >= target) restoring.current = null;
      place.current = { offset: target, pinned: false };
      return;
    }
    follow.current = followOnScroll(
      follow.current,
      { offset: contentOffset.y, contentHeight: contentSize.height, viewportHeight: layoutMeasurement.height },
      { programmatic },
    );
    place.current = { offset: contentOffset.y, pinned: follow.current.pinned };
  };

  const handleContentSize = (_width: number, height: number): void => {
    const previous = lastContentHeight.current;
    lastContentHeight.current = height;
    if (openedFor.current !== state.taskId) {
      if (state.turns.length === 0 || height <= 0) return;
      openedFor.current = state.taskId;
      const saved = readingMemory.read(state.taskId);
      if (saved !== null && !saved.pinned) {
        follow.current = { pinned: false, opening: false };
        restoring.current = saved.offset;
        listRef.current?.scrollToOffset({ offset: saved.offset, animated: false });
        return;
      }
      follow.current = initialFollow();
      programmaticScroll.current = true;
      listRef.current?.scrollToEnd({ animated: false });
      return;
    }
    if (height <= previous) return;
    if (restoring.current !== null) {
      listRef.current?.scrollToOffset({ offset: restoring.current, animated: false });
      return;
    }
    if (onContentGrew(follow.current).scrollToEnd) {
      programmaticScroll.current = true;
      listRef.current?.scrollToEnd({ animated: false });
    }
  };

  const showApprovals =
    approvals !== undefined &&
    (approvals.state.items.length > 0 || approvals.state.status === "loading" || approvals.state.status === "error");
  const decidedApprovals = useMemo(
    () => new Map((state.decidedApprovals ?? []).map((a) => [a.id, a] as const)),
    [state.decidedApprovals],
  );
  const awaitingApproval = (approvals?.state.pendingCount ?? 0) > 0;
  const spine: SpineContext = {
    lastAgentIndex: lastAgentTurnIndex(state.turns),
    running: state.running,
    failed: roundEndedUncleanly(state.turns, t("chat.stoppedNote")),
    awaitingApproval: approvals !== undefined && approvals.state.items.some((item) => item.pending),
    stoppedNote: t("chat.stoppedNote"),
  };

  const items = state.turns.flatMap((turn) => (turn.kind === "agent" ? turn.items : [turn.item]));
  const showThinking = state.status === "ready" && state.turns.length > 0 && shouldShowGenericThinking(items, state.running);
  const showActivity = shouldShowActivity(state, showThinking);
  const activityLabel = showActivity ? t("chat.activityRunningTokens", { tokens: formatTokenCount(state.tokensUsed ?? 0) }) : null;
  const showNoAnswer = shouldShowNoAnswer(state);

  const errorBanner =
    state.status === "error"
      ? {
          text: t(transportReasonKey(state.reason, { fallback: "sessions.loadErrorHint", unreachable: "pairing.nodeUnreachable" })),
          onAction: onRetry,
          testID: "conversation:retry",
          textStyle: styles.failure,
        }
      : state.banner === "offline" || state.banner === "unreachable"
        ? {
            text: t(state.banner === "offline" ? "pairing.deviceOffline" : "pairing.nodeUnreachable"),
            onAction: onReconnect && canRetry(state) ? onReconnect : undefined,
            testID: "conversation:reconnect",
            textStyle: styles.notice,
          }
        : null;

  const listHeader = (
    <>
      <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ height: headerTotalHeight(insets.top) }} testID="conversation:header-spacer" />
      {state.status === "loading" && state.turns.length === 0 ? <ConversationSkeleton t={t} /> : null}
      {state.status === "loading" && state.turns.length > 0 ? <Text style={styles.notice}>{t("common.loading")}</Text> : null}
      {errorBanner ? (
        <View style={styles.failed}>
          <Text accessibilityRole="alert" style={errorBanner.textStyle}>{errorBanner.text}</Text>
          {errorBanner.onAction ? (
            <RetryButton label={t("pairing.retry")} onPress={errorBanner.onAction} style={styles.retry} testID={errorBanner.testID} textStyle={styles.retryText} />
          ) : null}
        </View>
      ) : null}
    </>
  );

  const statusKey = headerStatusKey(state, t("chat.stoppedNote"), awaitingApproval);
  const headerAgentIndex = lastAgentTurnIndex(state.turns);
  const headerAgent = headerAgentIndex >= 0 ? state.turns[headerAgentIndex] : undefined;
  const headerSpeaker = headerAgent?.kind === "agent" ? agentAvatarMeta(headerAgent.speaker).label : null;
  const headerStatus = state.running ? t("sessions.statusRunning") : statusKey === null ? null : t(statusKey);
  const headerSubtitle = [headerStatus, headerSpeaker].filter((p): p is string => p !== null).join(" · ");
  const headerSubtitleColor = headerStatus
    ? statusKey === "sessions.statusFailed" && !state.running
      ? colors.red
      : colors.green
    : headerAgent?.kind === "agent"
      ? agentColor(colors, headerAgent.speaker)
      : colors.muted;
  const usageLabel = state.tokensUsed != null ? `${t("usage.title")} ${formatTokenCount(state.tokensUsed)}` : t("usage.title");

  return (
    <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : "height"} keyboardVerticalOffset={0} style={styles.container}>
      <View style={[styles.header, { backgroundColor: glassColor, paddingTop: headerTopInset(insets.top) }]} testID="conversation:header">
        <GlassSurface style={StyleSheet.absoluteFill} />
        <Pressable accessibilityLabel={t("app.back")} accessibilityRole="button" onPress={onBack} style={styles.back} testID="conversation:back">
          <Text style={styles.backChevron}>‹</Text>
        </Pressable>
        <View style={styles.titleBlock}>
          <Text accessibilityRole="header" numberOfLines={1} ref={titleRef} style={styles.title} testID="conversation:title">
            {state.title.trim() === "" ? t("sessions.untitled") : state.title}
          </Text>
          {headerSubtitle === "" ? null : (
            <View style={styles.headerSubtitleRow} testID="conversation:header-subtitle">
              <StatusDot color={headerSubtitleColor} size={6} testID="conversation:header-status-dot" />
              {headerStatus === null ? null : <Text numberOfLines={1} style={styles.headerSubtitle}>{headerStatus}</Text>}
              {headerStatus !== null && headerSpeaker !== null ? <Text style={styles.headerSubtitle}>·</Text> : null}
              {headerSpeaker === null ? null : <Text numberOfLines={1} style={styles.headerSubtitle}>{headerSpeaker}</Text>}
            </View>
          )}
        </View>
        {usage !== undefined ? (
          <Pressable
            accessibilityLabel={t("usage.openPhone")}
            accessibilityRole="button"
            onPress={() => {
              setUsageOpen(true);
              usage.onOpen?.();
            }}
            ref={usageRef}
            style={styles.usageEntry}
            testID="conversation:usage"
          >
            <Text style={styles.usageEntryText}>{usageLabel}</Text>
          </Pressable>
        ) : null}
      </View>

      {state.status !== "error" && state.banner === "resuming" ? (
        <View pointerEvents="none" style={[styles.reconnectBand, { top: headerTotalHeight(insets.top) }]} testID="conversation:reconnect-band">
          <Text accessibilityLiveRegion="polite" style={styles.notice}>{t("app.reconnecting")}</Text>
        </View>
      ) : null}

      <FlatList
        contentContainerStyle={styles.body}
        data={state.turns}
        initialNumToRender={10}
        keyboardShouldPersistTaps="handled"
        keyExtractor={(_turn, index) => `${state.taskId}:${index}`}
        ListFooterComponent={
          showThinking ? (
            <Text accessibilityLabel={t("chat.thinking")} accessibilityLiveRegion="polite" style={styles.notice} testID="conversation:thinking">
              {t("chat.thinking")}
            </Text>
          ) : showNoAnswer ? (
            <Text accessibilityLabel={t("chat.noAnswer")} accessibilityLiveRegion="polite" style={styles.notice} testID="conversation:no-answer">
              {t("chat.noAnswer")}
            </Text>
          ) : activityLabel !== null ? (
            <View accessibilityLabel={activityLabel} accessibilityLiveRegion="polite" style={styles.activity} testID="conversation:activity">
              <StatusDot color={colors.blueInk} size={6} testID="conversation:activity-dot" />
              <Text style={styles.activityText}>{activityLabel}</Text>
            </View>
          ) : undefined
        }
        ListHeaderComponent={listHeader}
        onContentSizeChange={handleContentSize}
        onScroll={handleScroll}
        onScrollBeginDrag={() => {
          restoring.current = null;
          programmaticScroll.current = false;
          follow.current = followOnDragStart(follow.current);
        }}
        ref={listRef}
        renderItem={({ item, index }) => (
          <TurnBlock
            colors={colors}
            decided={decidedApprovals}
            expandedSteps={expandedSteps}
            index={index}
            markdownStyles={markdownStyles}
            onToggleStep={toggleStep}
            spine={spine}
            styles={styles}
            t={t}
            turn={item}
          />
        )}
        scrollEventThrottle={16}
        style={styles.scroller}
        testID="conversation:turns"
      />

      {showApprovals && approvals ? (
        <View style={[styles.approvalDock, onSend ? null : { paddingBottom: composerBottomInset(insets.bottom) }]} testID="conversation:approvalDock">
          <ApprovalsSection {...approvals} embedded offline={state.banner === "offline"} />
        </View>
      ) : null}
      {onSend ? (
        <View style={{ paddingBottom: composerBottomInset(insets.bottom) }} testID="conversation:composerDock">
          <Composer colors={colors} draftMemory={draftMemory} onSend={onSend} onStop={onStop} onWithdraw={onWithdraw} primaryTaken={awaitingApproval} state={state} styles={styles} t={t} />
        </View>
      ) : null}
      {usage !== undefined ? (
        <ProviderUsageSheet
          onClose={() => {
            setUsageOpen(false);
            usage.onClose?.();
          }}
          onRefresh={usage.onRefresh}
          onSelectWindow={usage.onSelectWindow}
          state={usage.state}
          t={t}
          visible={usageOpen}
        />
      ) : null}
    </KeyboardAvoidingView>
  );
}

const makeStyles = (colors: Palette) =>
  StyleSheet.create({
    activity: { alignItems: "center", flexDirection: "row", gap: 8 },
    activityText: { color: colors.blueInk, fontSize: 13 },
    approvalDock: { gap: 12, marginBottom: 8, marginHorizontal: 16 },
    back: { alignItems: "center", backgroundColor: colors.fill, borderRadius: 22, height: BACK_SIZE, justifyContent: "center", minHeight: BACK_SIZE, minWidth: BACK_SIZE, width: BACK_SIZE },
    backChevron: { color: colors.text, fontSize: 28, lineHeight: 30, marginTop: -2 },
    body: { gap: 14, padding: 16, paddingBottom: 48 },
    bubble: { alignSelf: "flex-end", backgroundColor: colors.bubbleUser, borderBottomRightRadius: 6, borderRadius: 18, marginTop: 8, maxWidth: "82%", paddingHorizontal: 16, paddingVertical: 11 },
    bubbleText: { color: colors.onBrand, fontSize: 17, lineHeight: 24 },
    circle: { alignItems: "center", backgroundColor: "transparent", borderRadius: radius.composer, height: BACK_SIZE, justifyContent: "center", minHeight: BACK_SIZE, minWidth: BACK_SIZE, width: BACK_SIZE },
    circleDisabled: { opacity: 0.5 },
    circleFilled: { backgroundColor: colors.blue },
    circleLabel: { color: colors.blueInk, fontSize: 22, fontWeight: "700", lineHeight: 24 },
    circleLabelFilled: { color: colors.onBrand },
    circleLabelHidden: { opacity: 0 },
    composer: { backgroundColor: "transparent", borderColor: colors.hairlineStrong, borderRadius: radius.composer, borderWidth: StyleSheet.hairlineWidth, gap: 8, marginBottom: 8, marginHorizontal: 16, overflow: "hidden", paddingHorizontal: 16, paddingVertical: 12 },
    composerRow: { alignItems: "flex-end", flexDirection: "row", gap: 8 },
    container: { backgroundColor: colors.bg, flex: 1 },
    detailLabel: { color: colors.muted, fontSize: 12, fontWeight: "600" },
    detailText: { color: colors.secondary, fontFamily: MONO, fontSize: 13 },
    errorItem: { color: colors.redInk, fontSize: 15 },
    failed: { gap: 8 },
    failure: { color: colors.redInk, fontSize: 15 },
    header: { alignItems: "center", borderBottomColor: colors.hairlineStrong, borderBottomWidth: StyleSheet.hairlineWidth, flexDirection: "row", gap: 8, left: 0, minHeight: HEADER_ROW_HEIGHT, paddingHorizontal: 4, position: "absolute", right: 0, top: 0, zIndex: 1 },
    headerSubtitle: { color: colors.muted, flexShrink: 1, fontSize: 12, lineHeight: 16 },
    headerSubtitleRow: { alignItems: "center", flexDirection: "row", gap: 5, marginTop: 1 },
    identityName: { color: colors.secondary, flexShrink: 1, fontSize: 13, fontWeight: "600" },
    identityRow: { alignItems: "center", flexDirection: "row", gap: 10 },
    input: { color: colors.text, flex: 1, fontSize: 17, maxHeight: 120, minHeight: BACK_SIZE, paddingHorizontal: 2, paddingVertical: 10 },
    item: { color: colors.text, fontSize: 16, lineHeight: 23 },
    note: { color: colors.secondary, fontSize: 14, fontStyle: "italic" },
    notice: { color: colors.secondary, fontSize: 15 },
    progress: { borderLeftColor: colors.hairlineStrong, borderLeftWidth: 2, gap: 4, paddingLeft: 12 },
    queue: { gap: 6 },
    queueLabel: { color: colors.muted, fontSize: 12, fontWeight: "600" },
    queueRow: { alignItems: "center", flexDirection: "row", gap: 8 },
    queueText: { color: colors.text, fontSize: 15 },
    queueWords: { flex: 1, gap: 2 },
    reconnectBand: { backgroundColor: colors.bg, left: 0, paddingHorizontal: 16, paddingVertical: 10, position: "absolute", right: 0, zIndex: 1 },
    retry: { alignSelf: "flex-start", paddingHorizontal: 12 },
    retryText: { color: colors.blueInk, fontSize: 15, fontWeight: "600" },
    scroller: { flex: 1 },
    sendingCue: { alignItems: "center", justifyContent: "center" },
    spine: { borderLeftWidth: 3, paddingLeft: 8 },
    stopCircle: { borderColor: colors.hairlineStrong, borderWidth: StyleSheet.hairlineWidth },
    stopCircleLabel: { color: colors.redInk, fontSize: 13, fontWeight: "600", lineHeight: 18 },
    title: { color: colors.text, fontSize: 17, fontWeight: "600", lineHeight: 22 },
    titleBlock: { flex: 1, justifyContent: "center", marginHorizontal: 2 },
    tool: { color: colors.secondary, flexShrink: 1, fontFamily: MONO, fontSize: 13, fontWeight: "500" },
    toolDetail: { gap: 6, paddingTop: 6 },
    toolGroup: { gap: 4 },
    toolHead: { alignItems: "center", flexDirection: "row", gap: 8 },
    toolRow: { backgroundColor: colors.fill, borderRadius: 10, gap: 2, justifyContent: "center", minHeight: BACK_SIZE, paddingHorizontal: 10, paddingVertical: 7 },
    toolStatus: { color: colors.muted, fontFamily: MONO, fontSize: 12, fontWeight: "600" },
    toolSummary: { alignItems: "center", backgroundColor: colors.fill, borderRadius: 12, flexDirection: "row", gap: 8, minHeight: BACK_SIZE, paddingHorizontal: 12, paddingVertical: 7 },
    toolSummaryLabel: { color: colors.secondary, flexShrink: 1, fontSize: 13 },
    toolToggle: { color: colors.blueInk, fontSize: 12, fontWeight: "600", marginLeft: "auto" },
    turn: { gap: 8 },
    usageEntry: { alignItems: "center", backgroundColor: colors.fill, borderRadius: 18, justifyContent: "center", marginLeft: "auto", minHeight: BACK_SIZE, minWidth: BACK_SIZE, paddingHorizontal: 12 },
    usageEntryText: { color: colors.blueInk, fontSize: 13, fontWeight: "700" },
    withdraw: { alignItems: "center", justifyContent: "center", minHeight: BACK_SIZE, minWidth: BACK_SIZE, paddingHorizontal: 8 },
    withdrawText: { color: colors.blueInk, fontSize: 13, fontWeight: "600" },
  });

type Styles = ReturnType<typeof makeStyles>;
