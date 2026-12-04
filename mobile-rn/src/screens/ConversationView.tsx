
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
import {
  SafeAreaInsetsContext,
  type EdgeInsets,
} from "react-native-safe-area-context";
import {
  shouldShowGenericThinking,
  type ChatItem,
  type NoteStep,
  type ToolStep,
  type Turn,
} from "../../../ui/src/components/chat/transcriptProjection";
import { agentAvatarMeta } from "../../../ui/src/lib/agentMention";
import { focusNode } from "../a11y/focus";
import { formatTokenCount } from "../../../ui/src/lib/usage";
import { agentColor } from "../theme/agentColor";
import { useTheme } from "../theme/useTheme";
import { radius, type Palette } from "../theme/tokens";
import { canRetry } from "../native/reconnect";
import {
  sharedDraftMemory,
  type DraftMemory,
} from "../thread/draftMemory";
import type {
  ProvidersView,
  UsageWindowDays,
} from "../providers/providersModel";
import {
  composerBottomInset,
  HEADER_ROW_HEIGHT,
  headerTopInset,
  headerTotalHeight,
} from "../native/insets";
import GlassSurface, { useReduceTransparency } from "../native/GlassSurface";
import { glassFor } from "../native/glass";
import {
  initialFollow,
  onContentGrew,
  onDragStart as followOnDragStart,
  onScroll as followOnScroll,
  type FollowState,
} from "../thread/follow";
import {
  sharedReadingMemory,
  type ReadingMemory,
  type ReadingPlace,
} from "../thread/readingMemory";
import {
  lastAgentTurnIndex,
  roundEndedUncleanly,
  spineFor,
  type SpineContext,
  type SpineTone,
} from "../thread/turnSpine";
import type { SendOutcome, ThreadState } from "../thread/threadModel";
import type { Approval } from "../../../ui/src/api/contract";
import {
  approvalDecisionTitle,
  ApprovalsSection,
  type ApprovalsSectionProps,
} from "./Approvals";
import ConversationSkeleton from "./ConversationSkeleton";
import ProviderUsageSheet from "./ProviderUsageSheet";
import { MessageBody } from "./MarkdownBody";

/** The signed touch floor; every control on this screen meets it. */
export const BACK_SIZE = 44;

const MONO = Platform.select({ ios: "Menlo", default: "monospace" });

const NO_INSETS: EdgeInsets = { top: 0, right: 0, bottom: 0, left: 0 };

/** The settled word the header may wear; `null` leaves the slot empty. */
export type HeaderStatusKey =
  | "sessions.statusSucceeded"
  | "sessions.statusFailed"
  | null;

export function headerStatusKey(
  state: ThreadState,
  stoppedNote: string,
  awaitingApproval: boolean,
): HeaderStatusKey {
  if (awaitingApproval) return null;
  if (state.status !== "ready") return null;
  const last = lastAgentTurnIndex(state.turns);
  if (last < 0) return null;
  const turn = state.turns[last];
  if (turn.kind !== "agent") return null;
  if (turn.items.some((item) => item.kind === "error")) {
    return "sessions.statusFailed";
  }
  if (
    turn.items.some(
      (item) => item.kind === "meta" && item.label === stoppedNote,
    )
  ) {
    return null;
  }
  return "sessions.statusSucceeded";
}

export type ConversationViewProps = {
  state: ThreadState;
  t: (key: string, params?: Record<string, string | number>) => string;
  onBack: () => void;
  /** The failed read's retry; absent when there is nothing to retry. */
  onRetry?: () => void;
  onReconnect?: () => void;
  approvals?: ApprovalsSectionProps;
  onSend?: (text: string) => unknown;
  /** End the running round; the stopped note comes back from the model. */
  onStop?: () => void;
  /** Drop a queued send the round has not taken yet. */
  onWithdraw?: (id: string) => void;
  draftMemory?: DraftMemory;
  readingMemory?: ReadingMemory;
  usage?: {
    state: ProvidersView;
    onSelectWindow: (days: UsageWindowDays) => void;
    onRefresh?: () => void;
    /** The sheet opened: the container starts the read. */
    onOpen?: () => void;
    /** The sheet closed: the container drops an in-flight read. */
    onClose?: () => void;
  };
};

type SendFailure = Extract<SendOutcome, { ok: false }>["reason"];

function sendAnswer(value: unknown): SendOutcome | void {
  if (typeof value !== "object" || value === null || !("ok" in value)) {
    return undefined;
  }
  return value as SendOutcome;
}

function reasonKey(reason: SendFailure | null): string {
  switch (reason) {
    case "expired":
      return "pairing.expired";
    case "rejected":
      return "pairing.rejected";
    case "offline":
      return "pairing.deviceOffline";
    case "unreachable":
      return "pairing.nodeUnreachable";
    default:
      return "sessions.loadErrorHint";
  }
}

function transcriptItems(turns: Turn[]): ChatItem[] {
  return turns.flatMap((turn) =>
    turn.kind === "agent" ? turn.items : [turn.item],
  );
}

export function shouldShowNoAnswer(state: ThreadState): boolean {
  return (
    state.status === "ready" &&
    !state.running &&
    state.turns.length > 0 &&
    state.turns[state.turns.length - 1].kind === "user"
  );
}

export function shouldShowActivity(
  state: ThreadState,
  showThinking: boolean,
): boolean {
  return (
    state.status === "ready" &&
    state.running &&
    !showThinking &&
    state.tokensUsed != null
  );
}

/** What a non-progress item says; a progress item is drawn row by row. */
function itemBody(item: ChatItem): string {
  switch (item.kind) {
    case "message":
      return item.text;
    case "error":
      return item.message;
    case "meta":
      return item.label;
    case "compaction":
      return item.text;
    case "progress":
      return "";
  }
}

function decidedApprovalLabel(
  item: ChatItem,
  decided: ReadonlyMap<string, Approval>,
  t: ConversationViewProps["t"],
): string | null {
  if (item.kind !== "meta" || item.pending?.kind !== "approval") return null;
  const approval = decided.get(item.pending.id);
  return approval ? approvalDecisionTitle(approval.decision, t) : null;
}

type ProgressItem = Extract<ChatItem, { kind: "progress" }>;

/** How much of one recorded field the expanded row draws. */
const DETAIL_LIMIT = 4000;

function bounded(text: string): string {
  return text.length <= DETAIL_LIMIT ? text : `${text.slice(0, DETAIL_LIMIT)}…`;
}

/** The catalogue word for a step's status, from the projection's three states. */
function statusKey(status: ToolStep["status"]): string {
  switch (status) {
    case "running":
      return "chat.progress.running";
    case "error":
      return "chat.progress.failed";
    default:
      return "chat.progress.done";
  }
}

/** An input is whatever the agent sent; draw it as text, never as "[object]". */
function inputText(input: unknown): string {
  if (typeof input === "string") return bounded(input);
  try {
    return bounded(JSON.stringify(input, null, 2) ?? "");
  } catch {
    return "";
  }
}

function hasDetail(step: ToolStep): boolean {
  return step.input !== undefined || !!step.output || !!step.summary;
}

function ToolRow({
  step,
  expanded,
  onToggle,
  t,
}: {
  step: ToolStep;
  expanded: boolean;
  onToggle: () => void;
  t: ConversationViewProps["t"];
}) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded }}
      onPress={onToggle}
      style={styles.toolRow}
      testID={`conversation:tool:${step.key}`}
    >
      <View style={styles.toolHead}>
        <Text numberOfLines={1} ellipsizeMode="tail" style={styles.tool}>
          {step.name}
        </Text>
        <Text style={styles.toolStatus}>{t(statusKey(step.status))}</Text>
        {hasDetail(step) ? (
          <Text style={styles.toolToggle}>
            {t(expanded ? "chat.progress.hide" : "chat.progress.details")}
          </Text>
        ) : null}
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
          {step.input === undefined && !step.output && step.summary ? (
            <Text style={styles.detailText}>{bounded(step.summary)}</Text>
          ) : null}
        </View>
      ) : null}
    </Pressable>
  );
}

function toolRowKey(
  _turnIndex: number,
  _itemIndex: number,
  stepKey: string,
): string {
  return stepKey;
}

/** Notes stay inline; consecutive tools share one disclosure in the reading flow. */
function ProgressRows({
  item,
  turnIndex,
  itemIndex,
  expandedSteps,
  onToggleStep,
  t,
}: {
  item: ProgressItem;
  turnIndex: number;
  itemIndex: number;
  expandedSteps: Record<string, boolean>;
  onToggleStep: (key: string, next?: boolean) => void;
  t: ConversationViewProps["t"];
}) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const rows: (NoteStep | ToolStep[])[] = [];
  for (const step of item.steps) {
    const previous = rows[rows.length - 1];
    if (step.kind === "note") rows.push(step);
    else if (Array.isArray(previous)) previous.push(step);
    else rows.push([step]);
  }
  const tool = (step: ToolStep, groupKey?: string) => (
    <ToolRow
      expanded={
        expandedSteps[toolRowKey(turnIndex, itemIndex, step.key)] === true
      }
      key={step.key}
      onToggle={() => {
        if (groupKey) onToggleStep(groupKey, true);
        onToggleStep(toolRowKey(turnIndex, itemIndex, step.key));
      }}
      step={step}
      t={t}
    />
  );
  return (
    <View style={styles.progress}>
      {rows.map((row) => {
        if (!Array.isArray(row)) {
          return (
            <Text key={row.key} numberOfLines={2} style={styles.note}>
              {row.text}
            </Text>
          );
        }
        if (row.length === 1) return tool(row[0]!);
        const key = `tools:${toolRowKey(turnIndex, itemIndex, row[0]!.key)}`;
        const expanded =
          expandedSteps[key] ??
          row.some(
            (step) =>
              expandedSteps[toolRowKey(turnIndex, itemIndex, step.key)] ===
              true,
          );
        const running = row.filter((step) => step.status === "running").length;
        const failed = row.filter((step) => step.status === "error").length;
        const status =
          [
            running > 0
              ? t("chat.progress.runningCalls", { count: running })
              : null,
            failed > 0
              ? t("chat.progress.failedCalls", { count: failed })
              : null,
          ]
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
              <Text style={styles.toolToggle}>
                {t(expanded ? "chat.progress.hide" : "chat.progress.details")}
              </Text>
            </Pressable>
            {expanded ? row.map((step) => tool(step, key)) : null}
          </View>
        );
      })}
    </View>
  );
}

function spineStyle(tone: SpineTone, styles: ReturnType<typeof makeStyles>) {
  return {
    approval: styles.spineApproval,
    done: styles.spineDone,
    failed: styles.spineFailed,
    running: styles.spineRunning,
  }[tone];
}

function TurnBlock({
  turn,
  index,
  spine,
  decided,
  expandedSteps,
  onToggleStep,
  t,
}: {
  turn: Turn;
  index: number;
  /** The thread-level facts the spine's decision table reads. */
  spine: SpineContext;
  /** The approvals this conversation already decided, by id. */
  decided: ReadonlyMap<string, Approval>;
  expandedSteps: Record<string, boolean>;
  onToggleStep: (key: string, next?: boolean) => void;
  t: ConversationViewProps["t"];
}) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const markdownStyles = useMemo(
    () => ({
      blueInk: colors.blueInk,
      codeBackground: colors.fill,
      fillStrong: colors.fillStrong,
      hairline: colors.hairlineStrong,
    }),
    [colors],
  );
  const tone = spineFor(turn, index, spine);
  if (turn.kind === "user") {
    return (
      <View style={styles.bubble} testID={`conversation:turn:${index}`}>
        <Text style={styles.bubbleText}>{turn.item.text}</Text>
      </View>
    );
  }
  const items: ChatItem[] = turn.kind === "agent" ? turn.items : [turn.item];
  return (
    <View
      style={[styles.turn, tone !== null && spineStyle(tone, styles)]}
      testID={`conversation:turn:${index}`}
    >
      {/*
       * KIN-MOBILE-002 R4d: the identity row is the turn's, not an item's —
       * one signed row above the spine, then the items. Labels come from the
       * console's own `agentAvatarMeta`, so the phone and the web cannot name
       * the same agent differently.
       */}
      {turn.kind === "agent" ? (
        <View
          style={styles.identityRow}
          testID={`conversation:turn:${index}:identity`}
        >
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={[
              styles.identityDot,
              { backgroundColor: agentColor(colors, turn.speaker) },
            ]}
            testID={`conversation:turn:${index}:identity-dot`}
          />
          <Text numberOfLines={1} style={styles.identityName}>
            {agentAvatarMeta(turn.speaker).label}
          </Text>
        </View>
      ) : null}
      {items.map((item, itemIndex) =>
        item.kind === "progress" ? (
          <ProgressRows
            expandedSteps={expandedSteps}
            item={item}
            itemIndex={itemIndex}
            key={`${index}:${item.key}`}
            onToggleStep={onToggleStep}
            t={t}
            turnIndex={index}
          />
        ) : item.kind === "message" ? (
          <MessageBody
            key={`${index}:${item.key}`}
            styles={markdownStyles}
            text={item.text}
            textStyle={styles.item}
          />
        ) : (
          <Text
            key={`${index}:${item.key}`}
            style={item.kind === "error" ? styles.errorItem : styles.item}
          >
            {decidedApprovalLabel(item, decided, t) ?? itemBody(item)}
          </Text>
        ),
      )}
    </View>
  );
}

type ComposerProps = {
  state: ThreadState;
  t: ConversationViewProps["t"];
  onSend: (text: string) => void;
  onStop?: () => void;
  onWithdraw?: (id: string) => void;
  /** The words that outlive this component, keyed by conversation. */
  draftMemory: DraftMemory;
  primaryTaken: boolean;
};

function Composer({
  state,
  t,
  onSend,
  onStop,
  onWithdraw,
  draftMemory,
  primaryTaken,
}: ComposerProps) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const [draft, setDraft] = useState(() => ({
    taskId: state.taskId,
    text: draftMemory.read(state.taskId),
  }));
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
  const [failure, setFailure] = useState<{
    taskId: string;
    reason: SendFailure;
  } | null>(null);
  const canSend = text.trim().length > 0 && !disconnected && !sending;
  const filled = canSend && !primaryTaken;

  const settle = (
    forTask: string,
    sent: string,
    answer: unknown,
  ): void => {
    inFlight.current = false;
    if (!live.current) return;
    setSending(false);
    const outcome = sendAnswer(answer);
    if (outcome === undefined || outcome.ok) return;
    if (draftMemory.read(forTask) === "") {
      draftMemory.write(forTask, sent);
    }
    setDraft((current) =>
      current.taskId === forTask && current.text === ""
        ? { taskId: forTask, text: sent }
        : current,
    );
    setFailure({ taskId: forTask, reason: outcome.reason });
  };

  const send = (): void => {
    const trimmed = text.trim();
    if (!trimmed || disconnected || inFlight.current) return;
    const forTask = state.taskId;
    inFlight.current = true;
    setSending(true);
    setFailure(null);
    draftMemory.write(forTask, "");
    setDraft({ taskId: forTask, text: "" });
    void Promise.resolve(onSend(trimmed)).then((outcome) =>
      settle(forTask, trimmed, outcome),
    );
  };

  return (
    <View style={styles.composer} testID="conversation:composerBar">
      {/*
        The capsule's surface is the system material, not paint: it sits
        behind the queue, the draft and Send, and the bar itself stays
        transparent so the transcript scrolling beneath it is what tints the
        glass (the header's switch). The capsule's `overflow: hidden` clips it
        to the signed 22pt radius.
      */}
      <GlassSurface material="composer" style={StyleSheet.absoluteFill} />
      {state.sendQueue.length > 0 ? (
        <View style={styles.queue} testID="conversation:queue">
          {state.sendQueue.map((item) => (
            <View key={item.id} style={styles.queueRow}>
              <View style={styles.queueWords}>
                <Text style={styles.queueLabel}>{t("chat.queued")}</Text>
                <Text numberOfLines={2} style={styles.queueText}>
                  {item.text}
                </Text>
              </View>
              <Pressable
                accessibilityLabel={t("chat.withdrawNamed", {
                  text: item.text,
                })}
                accessibilityRole="button"
                onPress={() => onWithdraw?.(item.id)}
                style={styles.withdraw}
                testID={`conversation:withdraw:${item.id}`}
              >
                <Text numberOfLines={2} style={styles.withdrawText}>
                  {t("chat.withdraw")}
                </Text>
              </Pressable>
            </View>
          ))}
        </View>
      ) : null}
      {failure !== null && failure.taskId === state.taskId ? (
        <Text
          accessibilityRole="alert"
          style={styles.notice}
          testID="conversation:sendFailure"
        >
          {t(reasonKey(failure.reason))}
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
          accessibilityLabel={
            sending ? t("composer.sending") : t("composer.send")
          }
          accessibilityRole="button"
          accessibilityState={{ disabled: !canSend, busy: sending }}
          disabled={!canSend}
          onPress={send}
          style={[
            styles.circle,
            filled && styles.circleFilled,
            !canSend && styles.circleDisabled,
          ]}
          testID="conversation:send"
        >
          {sending ? (
            <View style={styles.sendingCue}>
              <Text
                aria-hidden
                style={[styles.circleLabel, styles.circleLabelHidden]}
              >
                ↑
              </Text>
              <ActivityIndicator
                accessibilityLabel={t("composer.sending")}
                style={StyleSheet.absoluteFill}
                testID="conversation:sending"
              />
            </View>
          ) : (
            <Text
              style={[styles.circleLabel, filled && styles.circleLabelFilled]}
            >
              ↑
            </Text>
          )}
        </Pressable>
        {state.running ? (
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled: disconnected }}
            disabled={disconnected}
            onPress={() => onStop?.()}
            style={[
              styles.circle,
              styles.stopCircle,
              disconnected && styles.circleDisabled,
            ]}
            testID="conversation:stop"
          >
            <Text style={[styles.circleLabel, styles.stopCircleLabel]}>
              {t("composer.stop")}
            </Text>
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
  // The device's own insets; a missing provider is a device that reports none.
  const insets = useContext(SafeAreaInsetsContext) ?? NO_INSETS;

  const { colors, scheme } = useTheme();
  const glass = glassFor({
    reduceTransparency: useReduceTransparency(),
    platform: Platform.OS,
    scheme,
  });
  // Only the opaque branch reads this; the blur branch paints transparent.
  const glassColor = glass.kind === "opaque" ? glass.color : "transparent";
  const styles = useMemo(
    () => makeStyles(colors, glassColor),
    [colors, glassColor],
  );

  const [usageOpen, setUsageOpen] = useState(false);
  const usageRef = useRef<ViewInstance | null>(null);
  const usageWasOpen = useRef(false);
  const [expandedSteps, setExpandedSteps] = useState<Record<string, boolean>>(
    {},
  );
  const follow = useRef<FollowState>(initialFollow());
  const place = useRef<ReadingPlace | null>(null);
  const restoring = useRef<number | null>(null);
  const listRef = useRef<FlatList<Turn>>(null);
  // The conversation's name: the node the reader is placed on at entry.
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
      const last = place.current;
      if (last !== null) readingMemory.write(forTask, last);
      place.current = null;
    };
  }, [state.taskId, readingMemory]);

  useEffect(() => {
    if (movedFor.current === state.taskId) return;
    const settled = state.status === "ready" || state.status === "error";
    if (state.title.trim() === "" && !settled) return;
    movedFor.current = state.taskId;
    focusNode(titleRef);
  }, [state.taskId, state.title, state.status]);

  useEffect(() => {
    if (usageWasOpen.current && !usageOpen) focusNode(usageRef);
    usageWasOpen.current = usageOpen;
  }, [usageOpen]);

  const toggleStep = (key: string, next?: boolean): void => {
    setExpandedSteps((current) => ({
      ...current,
      [key]: next ?? current[key] !== true,
    }));
  };

  const handleScroll = (
    event: NativeSyntheticEvent<NativeScrollEvent>,
  ): void => {
    const { contentOffset, contentSize, layoutMeasurement } = event.nativeEvent;
    const programmatic =
      programmaticScroll.current &&
      contentOffset.y > (place.current?.offset ?? 0);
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
      {
        offset: contentOffset.y,
        contentHeight: contentSize.height,
        viewportHeight: layoutMeasurement.height,
      },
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
        listRef.current?.scrollToOffset({
          offset: saved.offset,
          animated: false,
        });
        return;
      }
      follow.current = initialFollow();
      programmaticScroll.current = true;
      listRef.current?.scrollToEnd({ animated: false });
      return;
    }
    // Growth while the reader is away from the end must not move the page.
    if (height <= previous) return;
    const target = restoring.current;
    if (target !== null) {
      listRef.current?.scrollToOffset({ offset: target, animated: false });
      return;
    }
    if (onContentGrew(follow.current).scrollToEnd) {
      programmaticScroll.current = true;
      listRef.current?.scrollToEnd({ animated: false });
    }
  };

  const showApprovals =
    approvals !== undefined &&
    (approvals.state.items.length > 0 ||
      approvals.state.status === "loading" ||
      approvals.state.status === "error");

  const decidedApprovals = useMemo(
    () =>
      new Map(
        (state.decidedApprovals ?? []).map(
          (approval) => [approval.id, approval] as const,
        ),
      ),
    [state.decidedApprovals],
  );

  const spine: SpineContext = {
    lastAgentIndex: lastAgentTurnIndex(state.turns),
    running: state.running,
    failed: roundEndedUncleanly(state.turns, t("chat.stoppedNote")),
    awaitingApproval:
      approvals !== undefined &&
      approvals.state.items.some((item) => item.pending),
    stoppedNote: t("chat.stoppedNote"),
  };

  const showThinking =
    state.status === "ready" &&
    state.turns.length > 0 &&
    shouldShowGenericThinking(transcriptItems(state.turns), state.running);

  const showActivity = shouldShowActivity(state, showThinking);
  const activityLabel = showActivity
    ? t("chat.activityRunningTokens", {
        tokens: formatTokenCount(state.tokensUsed ?? 0),
      })
    : null;

  const showNoAnswer = shouldShowNoAnswer(state);

  const listHeader = (
    <>
      {/* The bar is lifted out of the flow, so the transcript's first content
          reserves its full height: at rest the first turn opens below the
          glass, never under it. Decoration only, so no reader stops here. */}
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{ height: headerTotalHeight(insets.top) }}
        testID="conversation:header-spacer"
      />
      {state.status === "loading" && state.turns.length === 0 ? (
        // Nothing read yet: the message area's shape, not a lone caption.
        <ConversationSkeleton t={t} />
      ) : null}
      {state.status === "loading" && state.turns.length > 0 ? (
        <Text style={styles.notice}>{t("common.loading")}</Text>
      ) : null}
      {state.status === "error" ? (
        <View style={styles.failed}>
          <Text accessibilityRole="alert" style={styles.failure}>
            {t(reasonKey(state.reason))}
          </Text>
          {onRetry ? (
            <Pressable
              accessibilityRole="button"
              onPress={onRetry}
              style={styles.retry}
              testID="conversation:retry"
            >
              <Text style={styles.retryText}>{t("pairing.retry")}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : state.banner === "offline" || state.banner === "unreachable" ? (
        <View style={styles.failed}>
          <Text accessibilityRole="alert" style={styles.notice}>
            {t(
              state.banner === "offline"
                ? "pairing.deviceOffline"
                : "pairing.nodeUnreachable",
            )}
          </Text>
          {onReconnect && canRetry(state) ? (
            <Pressable
              accessibilityRole="button"
              onPress={onReconnect}
              style={styles.retry}
              testID="conversation:reconnect"
            >
              <Text style={styles.retryText}>{t("pairing.retry")}</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
    </>
  );
  const awaitingApproval = (approvals?.state.pendingCount ?? 0) > 0;
  const primaryTaken = awaitingApproval;
  // The round's settled word, replacing 「运行中」 the moment it stops running.
  const statusKey = headerStatusKey(
    state,
    t("chat.stoppedNote"),
    awaitingApproval,
  );
  const headerAgentIndex = lastAgentTurnIndex(state.turns);
  const headerAgent = headerAgentIndex >= 0 ? state.turns[headerAgentIndex] : undefined;
  const headerSpeaker =
    headerAgent?.kind === "agent"
      ? agentAvatarMeta(headerAgent.speaker).label
      : null;
  const headerStatus = state.running
    ? t("sessions.statusRunning")
    : statusKey === null
      ? null
      : t(statusKey);
  const headerSubtitle = [headerStatus, headerSpeaker]
    .filter((part): part is string => part !== null)
    .join(" · ");
  const headerSubtitleColor = headerStatus
    ? state.running
      ? colors.green
      : statusKey === "sessions.statusFailed"
        ? colors.red
        : colors.green
    : headerAgent?.kind === "agent"
      ? agentColor(colors, headerAgent.speaker)
      : colors.muted;
  const usageLabel =
    state.tokensUsed != null
      ? `${t("usage.title")} ${formatTokenCount(state.tokensUsed)}`
      : t("usage.title");
  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === "ios" ? "padding" : "height"}
      keyboardVerticalOffset={0}
      style={styles.container}
    >
      <View
        style={[
          styles.header,
          glass.kind === "blur" ? styles.headerGlass : styles.headerOpaque,
          { paddingTop: headerTopInset(insets.top) },
        ]}
        testID="conversation:header"
      >
        {/*
          The surface behind the row, not a cover over it: the header's own
          background stays transparent while the blur shows, so the transcript
          passing underneath tints the chrome.
        */}
        <GlassSurface style={StyleSheet.absoluteFill} />
        <Pressable
          accessibilityLabel={t("app.back")}
          accessibilityRole="button"
          onPress={onBack}
          style={styles.back}
          testID="conversation:back"
        >
          <Text style={styles.backChevron}>‹</Text>
        </Pressable>
        {/* The conversation's name, spoken as the screen's heading. It is
            text, not a control: the row already has its back and usage
            targets. One line, so a long name truncates rather than growing
            the header; the round's state and agent sit underneath it. */}
        <View style={styles.titleBlock}>
          <Text
            accessibilityRole="header"
            numberOfLines={1}
            ref={titleRef}
            style={styles.title}
            testID="conversation:title"
          >
            {state.title.trim() === "" ? t("sessions.untitled") : state.title}
          </Text>
          {headerSubtitle === "" ? null : (
            <View
              style={styles.headerSubtitleRow}
              testID="conversation:header-subtitle"
            >
              <View
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
                style={[
                  styles.headerStatusDot,
                  { backgroundColor: headerSubtitleColor },
                ]}
                testID="conversation:header-status-dot"
              />
              {headerStatus === null ? null : (
                <Text numberOfLines={1} style={styles.headerSubtitle}>
                  {headerStatus}
                </Text>
              )}
              {headerStatus !== null && headerSpeaker !== null ? (
                <Text style={styles.headerSubtitle}>·</Text>
              ) : null}
              {headerSpeaker === null ? null : (
                <Text numberOfLines={1} style={styles.headerSubtitle}>
                  {headerSpeaker}
                </Text>
              )}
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
        <View
          pointerEvents="none"
          style={[
            styles.reconnectBand,
            {
              left: 0,
              position: "absolute",
              right: 0,
              top: headerTotalHeight(insets.top),
            },
          ]}
          testID="conversation:reconnect-band"
        >
          <Text accessibilityLiveRegion="polite" style={styles.notice}>
            {t("app.reconnecting")}
          </Text>
        </View>
      ) : null}
      <FlatList
        contentContainerStyle={styles.body}
        data={state.turns}
        initialNumToRender={10}
        keyExtractor={(_turn, index) => `${state.taskId}:${index}`}
        ListHeaderComponent={listHeader}
        ListFooterComponent={
          showThinking ? (
            <Text
              accessibilityLabel={t("chat.thinking")}
              accessibilityLiveRegion="polite"
              style={styles.notice}
              testID="conversation:thinking"
            >
              {t("chat.thinking")}
            </Text>
          ) : showNoAnswer ? (
            <Text
              accessibilityLabel={t("chat.noAnswer")}
              style={styles.notice}
              accessibilityLiveRegion="polite"
              testID="conversation:no-answer"
            >
              {t("chat.noAnswer")}
            </Text>
          ) : activityLabel !== null ? (
            <View
              accessibilityLabel={activityLabel}
              accessibilityLiveRegion="polite"
              style={styles.activity}
              testID="conversation:activity"
            >
              <View
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
                style={styles.activityDot}
                testID="conversation:activity-dot"
              />
              <Text style={styles.activityText}>{activityLabel}</Text>
            </View>
          ) : undefined
        }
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
            decided={decidedApprovals}
            expandedSteps={expandedSteps}
            index={index}
            onToggleStep={toggleStep}
            spine={spine}
            t={t}
            turn={item}
          />
        )}
        scrollEventThrottle={16}
        keyboardShouldPersistTaps="handled"
        style={styles.scroller}
        testID="conversation:turns"
      />
      {showApprovals && approvals ? (
        <View
          style={[
            styles.approvalDock,
            onSend
              ? null
              : { paddingBottom: composerBottomInset(insets.bottom) },
          ]}
          testID="conversation:approvalDock"
        >
          <ApprovalsSection
            {...approvals}
            embedded
            offline={state.banner === "offline"}
          />
        </View>
      ) : null}
      {onSend ? (
        <View
          style={{ paddingBottom: composerBottomInset(insets.bottom) }}
          testID="conversation:composerDock"
        >
          <Composer
            draftMemory={draftMemory}
            onSend={onSend}
            onStop={onStop}
            onWithdraw={onWithdraw}
            primaryTaken={primaryTaken}
            state={state}
            t={t}
          />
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

const makeStyles = (
  colors: Palette,
  glassColor: string = "transparent",
) => StyleSheet.create({
  activity: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
  },
  activityDot: {
    backgroundColor: colors.blueInk,
    borderRadius: 3,
    height: 6,
    width: 6,
  },
  activityText: {
    color: colors.blueInk,
    fontSize: 13,
  },
  approvalDock: {
    gap: 12,
    marginHorizontal: 16,
    marginBottom: 8,
  },
  back: {
    alignItems: "center",
    backgroundColor: colors.fill,
    borderRadius: 22,
    height: BACK_SIZE,
    justifyContent: "center",
    minHeight: BACK_SIZE,
    minWidth: BACK_SIZE,
    width: BACK_SIZE,
  },
  backChevron: {
    color: colors.text,
    fontSize: 28,
    lineHeight: 30,
    marginTop: -2,
  },
  body: {
    gap: 14,
    padding: 16,
    paddingBottom: 48,
  },
  bubble: {
    alignSelf: "flex-end",
    backgroundColor: colors.bubbleUser,
    borderBottomRightRadius: 6,
    borderRadius: 18,
    marginTop: 8,
    maxWidth: "82%",
    paddingHorizontal: 16,
    paddingVertical: 11,
  },
  bubbleText: {
    color: colors.onBrand,
    fontSize: 17,
    lineHeight: 24,
  },
  circle: {
    alignItems: "center",
    backgroundColor: "transparent",
    borderRadius: radius.composer,
    height: BACK_SIZE,
    justifyContent: "center",
    minHeight: BACK_SIZE,
    minWidth: BACK_SIZE,
    width: BACK_SIZE,
  },
  /** Closed: the same circle at reduced presence, not a different shape. */
  circleDisabled: {
    opacity: 0.5,
  },
  /** A draft exists and no 批准 is waiting: Send is the filled primary. */
  circleFilled: {
    backgroundColor: colors.blue,
  },
  circleLabel: {
    color: colors.blueInk,
    fontSize: 22,
    fontWeight: "700",
    lineHeight: 24,
  },
  circleLabelFilled: {
    color: colors.onBrand,
  },
  circleLabelHidden: {
    opacity: 0,
  },
  /** Stop is the outlined circle: the hairline is its whole edge. */
  stopCircle: {
    borderColor: colors.hairlineStrong,
    borderWidth: StyleSheet.hairlineWidth,
  },
  stopCircleLabel: {
    color: colors.redInk,
    fontSize: 13,
    fontWeight: "600",
    lineHeight: 18,
  },
  composer: {
    borderColor: colors.hairlineStrong,
    borderRadius: radius.composer,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: "hidden",
    marginHorizontal: 16,
    marginBottom: 8,
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: "transparent",
    gap: 8,
  },
  composerRow: {
    alignItems: "flex-end",
    flexDirection: "row",
    gap: 8,
  },
  container: {
    backgroundColor: colors.bg,
    flex: 1,
  },
  detailLabel: {
    color: colors.muted,
    fontSize: 12,
    fontWeight: "600",
  },
  detailText: {
    color: colors.secondary,
    fontFamily: MONO,
    fontSize: 13,
  },
  errorItem: {
    color: colors.redInk,
    fontSize: 15,
  },
  failed: {
    gap: 8,
  },
  failure: {
    color: colors.redInk,
    fontSize: 15,
  },
  header: {
    alignItems: "center",
    borderBottomColor: colors.hairlineStrong,
    borderBottomWidth: StyleSheet.hairlineWidth,
    flexDirection: "row",
    gap: 8,
    left: 0,
    minHeight: HEADER_ROW_HEIGHT,
    paddingHorizontal: 4,
    position: "absolute",
    right: 0,
    top: 0,
    zIndex: 1,
  },
  /** The blur branch: the transcript behind the bar is what paints it. */
  headerGlass: {
    backgroundColor: "transparent",
  },
  /** Reduced transparency / Android: today's opaque bar, unchanged. */
  headerOpaque: {
    backgroundColor: glassColor,
  },
  input: {
    color: colors.text,
    flex: 1,
    fontSize: 17,
    maxHeight: 120,
    minHeight: BACK_SIZE,
    paddingHorizontal: 2,
    paddingVertical: 10,
  },
  identityRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 10,
  },
  identityDot: {
    borderRadius: 3,
    height: 6,
    width: 6,
  },
  identityName: {
    color: colors.secondary,
    flexShrink: 1,
    fontSize: 13,
    fontWeight: "600",
  },
  item: {
    color: colors.text,
    fontSize: 16,
    lineHeight: 23,
  },
  note: {
    color: colors.secondary,
    fontSize: 14,
    fontStyle: "italic",
  },
  notice: {
    color: colors.secondary,
    fontSize: 15,
  },
  progress: {
    borderLeftColor: colors.hairlineStrong,
    borderLeftWidth: 2,
    gap: 4,
    paddingLeft: 12,
  },
  queue: {
    gap: 6,
  },
  queueLabel: {
    color: colors.muted,
    fontSize: 12,
    fontWeight: "600",
  },
  queueRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
  },
  queueText: {
    color: colors.text,
    fontSize: 15,
  },
  queueWords: {
    flex: 1,
    gap: 2,
  },
  reconnectBand: {
    backgroundColor: colors.bg,
    paddingHorizontal: 16,
    paddingVertical: 10,
    zIndex: 1,
  },
  retry: {
    alignItems: "center",
    alignSelf: "flex-start",
    justifyContent: "center",
    minHeight: BACK_SIZE,
    minWidth: BACK_SIZE,
    paddingHorizontal: 12,
  },
  retryText: {
    color: colors.blueInk,
    fontSize: 15,
    fontWeight: "600",
  },
  running: {
    color: colors.muted,
    fontSize: 13,
    fontWeight: "600",
  },
  scroller: {
    flex: 1,
  },
  sendingCue: {
    alignItems: "center",
    justifyContent: "center",
  },
  /** The activity spine (DESIGN.md 活动脊): 3pt edge, 8pt gap to the text. */
  spineApproval: {
    borderLeftColor: colors.orange,
    borderLeftWidth: 3,
    paddingLeft: 8,
  },
  spineDone: {
    borderLeftColor: colors.green,
    borderLeftWidth: 3,
    paddingLeft: 8,
  },
  spineFailed: {
    borderLeftColor: colors.red,
    borderLeftWidth: 3,
    paddingLeft: 8,
  },
  spineRunning: {
    borderLeftColor: colors.blue,
    borderLeftWidth: 3,
    paddingLeft: 8,
  },
  tool: {
    color: colors.secondary,
    flexShrink: 1,
    fontFamily: MONO,
    fontSize: 13,
    fontWeight: "500",
  },
  toolDetail: {
    gap: 6,
    paddingTop: 6,
  },
  toolGroup: {
    gap: 4,
  },
  toolSummary: {
    alignItems: "center",
    backgroundColor: colors.fill,
    borderRadius: 12,
    flexDirection: "row",
    gap: 8,
    minHeight: BACK_SIZE,
    paddingHorizontal: 12,
    paddingVertical: 7,
  },
  toolSummaryLabel: {
    color: colors.secondary,
    flexShrink: 1,
    fontSize: 13,
  },
  toolHead: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
  },
  toolRow: {
    backgroundColor: colors.fill,
    borderRadius: 10,
    gap: 2,
    justifyContent: "center",
    minHeight: BACK_SIZE,
    paddingHorizontal: 10,
    paddingVertical: 7,
  },
  toolStatus: {
    color: colors.muted,
    fontFamily: MONO,
    fontSize: 12,
    fontWeight: "600",
  },
  toolToggle: {
    color: colors.blueInk,
    fontSize: 12,
    fontWeight: "600",
    marginLeft: "auto",
  },
  headerStatusDot: {
    borderRadius: 3,
    height: 6,
    width: 6,
  },
  headerSubtitle: {
    color: colors.muted,
    flexShrink: 1,
    fontSize: 12,
    lineHeight: 16,
  },
  headerSubtitleRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: 5,
    marginTop: 1,
  },
  titleBlock: {
    flex: 1,
    justifyContent: "center",
    marginHorizontal: 2,
  },
  title: {
    color: colors.text,
    fontSize: 17,
    fontWeight: "600",
    lineHeight: 22,
  },
  turn: {
    gap: 8,
  },
  usageEntry: {
    alignItems: "center",
    backgroundColor: colors.fill,
    borderRadius: 18,
    justifyContent: "center",
    marginLeft: "auto",
    minHeight: BACK_SIZE,
    minWidth: BACK_SIZE,
    paddingHorizontal: 12,
  },
  usageEntryText: {
    color: colors.blueInk,
    fontSize: 13,
    fontWeight: "700",
  },
  withdraw: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: BACK_SIZE,
    minWidth: BACK_SIZE,
    paddingHorizontal: 8,
  },
  withdrawText: {
    color: colors.blueInk,
    fontSize: 13,
    fontWeight: "600",
  },
});
