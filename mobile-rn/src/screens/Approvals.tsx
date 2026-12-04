import { useEffect, useMemo, useRef, useState, type ReactNode, type Ref, type RefObject } from "react";
import * as Haptics from "expo-haptics";
import { Pressable, ScrollView, StyleSheet, Text, View, type ViewInstance } from "react-native";
import type { Approval } from "../../../ui/src/api/contract";
import { focusNode } from "../a11y/focus";
import { isRecord, transportReasonKey } from "../api/transport";
import type { ApprovalEntry, ApprovalsState, PendingEntry, QuestionEntry } from "../approvals/approvalsModel";
import type { Translate } from "../i18n";
import { type Palette, wash } from "../theme/tokens";
import { useTheme } from "../theme/useTheme";
import { EmptyState, MONO, RetryButton } from "./ui";

export type { Translate };

export type ApprovalsScreenProps = {
  state: ApprovalsState;
  t: Translate;
  offline?: boolean;
  onApprove: (id: string) => void;
  onDeny: (id: string) => void;
  onAnswer: (id: string, text: string) => void;
  onRetry?: (id: string) => void;
  onRefresh?: () => void;
};

export function entryActionable(entry: PendingEntry, online: boolean): boolean {
  return online && entry.phase === "idle";
}

function useReaderFocus(target: boolean, ref: RefObject<ViewInstance | null>): void {
  const wasTarget = useRef(target);
  useEffect(() => {
    if (target && !wasTarget.current) focusNode(ref);
    wasTarget.current = target;
  }, [target, ref]);
}

function fireHaptic(call: () => Promise<unknown>): void {
  try {
    void Promise.resolve(call()).catch(() => undefined);
  } catch {}
}

function useApprovalHaptics(entry: ApprovalEntry): void {
  const previous = useRef(entry.phase);
  useEffect(() => {
    const before = previous.current;
    previous.current = entry.phase;
    if (before !== "submitting") return;
    if (entry.phase === "idle" && entry.failure) {
      fireHaptic(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error));
      return;
    }
    if (entry.phase !== "resolved") return;
    fireHaptic(() => Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium));
    fireHaptic(() => Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success));
  }, [entry.phase, entry.failure]);
}

function approvalView(payload: unknown): { toolName: string; detail: string } {
  const record = isRecord(payload) ? payload : {};
  const toolName = typeof record.tool_name === "string" ? record.tool_name : "";
  const input = isRecord(record.input) ? record.input : {};
  const primary = [input.command, input.cmd, input.file_path].find((v): v is string => typeof v === "string");
  const detail = primary || (Object.keys(input).length > 0 ? (JSON.stringify(input, null, 2) ?? "") : "");
  return { toolName, detail };
}

export function approvalDecisionTitle(decision: Approval["decision"], t: Translate): string {
  switch (decision) {
    case "approved":
      return t("approval.approvedTitle");
    case "denied":
      return t("approval.deniedTitle");
    case "expired":
      return t("approval.expiredTitle");
    default:
      return t("approval.cardTitle");
  }
}

function EntryCardShell({
  entry,
  title,
  resultLabel,
  resultText,
  cardRef,
  onRetry,
  t,
  styles,
  children,
}: {
  entry: PendingEntry;
  title: string;
  resultLabel: string;
  resultText: string;
  cardRef?: Ref<ViewInstance>;
  onRetry?: (id: string) => void;
  t: Translate;
  styles: Styles;
  children: ReactNode;
}) {
  const resolved = entry.phase === "resolved";
  const resultRef = useRef<ViewInstance | null>(null);
  const failureRef = useRef<ViewInstance | null>(null);
  useReaderFocus(resolved, resultRef);
  useReaderFocus(entry.failure != null, failureRef);

  return (
    <View ref={cardRef} style={styles.card} testID={`card:${entry.key}`}>
      <Text accessibilityRole="header" style={styles.cardTitle}>{title}</Text>
      {children}
      {entry.failure ? (
        <View style={styles.failureRow}>
          <View accessible accessibilityRole="alert" ref={failureRef} style={styles.failureReason} testID={`failure:${entry.id}`}>
            <Text accessibilityRole="alert" style={styles.failureText}>{t("inbox.decisionFailed")}</Text>
            <Text style={styles.failureText}>{t(transportReasonKey(entry.failure.reason))}</Text>
          </View>
          {onRetry ? (
            <RetryButton label={t("pairing.retry")} onPress={() => onRetry(entry.id)} style={styles.action} testID={`retry:${entry.id}`} textStyle={styles.actionText} />
          ) : null}
        </View>
      ) : null}
      {resolved ? (
        <View accessible accessibilityLabel={resultLabel} accessibilityRole="text" ref={resultRef} style={styles.result} testID={`result:${entry.key}`}>
          <Text accessibilityLiveRegion="polite" style={styles.resultText}>{resultText}</Text>
        </View>
      ) : null}
    </View>
  );
}

function ApprovalCard({
  entry,
  online,
  t,
  onApprove,
  onDeny,
  onRetry,
  cardRef,
  styles,
}: {
  entry: ApprovalEntry;
  online: boolean;
  t: Translate;
  onApprove: (id: string) => void;
  onDeny: (id: string) => void;
  onRetry?: (id: string) => void;
  cardRef?: Ref<ViewInstance>;
  styles: Styles;
}) {
  useApprovalHaptics(entry);
  const { toolName, detail } = approvalView(entry.approval.payload);
  const resolved = entry.phase === "resolved";
  const submitting = entry.phase === "submitting";
  const actionable = entryActionable(entry, online);
  const decision = entry.resolution?.kind === "approval" ? entry.resolution.decision : entry.approval.decision;
  const title = resolved ? approvalDecisionTitle(decision, t) : t("approval.cardTitle");
  const object = toolName || t("approval.cardTitle");

  return (
    <EntryCardShell
      cardRef={cardRef}
      entry={entry}
      onRetry={onRetry}
      resultLabel={`${title} · ${object}`}
      resultText={t("approval.decidedFallback")}
      styles={styles}
      t={t}
      title={title}
    >
      <View style={styles.request}>
        <Text style={styles.tool}>{object}</Text>
        {detail ? <Text style={styles.detail}>{detail}</Text> : null}
      </View>
      <View style={styles.actionRow}>
        {[
          {
            id: `deny:${entry.id}`,
            onPress: () => onDeny(entry.id),
            btnStyle: styles.deny,
            labelStyle: styles.denyLabel,
            label: t(submitting ? "approval.denying" : "chat.deny"),
            a11y: `${t(submitting ? "approval.denying" : "approval.deniedTitle")} · ${object}`,
          },
          {
            id: `approve:${entry.id}`,
            onPress: () => onApprove(entry.id),
            btnStyle: styles.approve,
            labelStyle: styles.approveLabel,
            label: t(submitting ? "approval.approving" : "chat.approve"),
            a11y: `${t(submitting ? "approval.approving" : "approval.approvedTitle")} · ${object}`,
          },
        ].map((btn) => (
          <Pressable
            accessibilityLabel={btn.a11y}
            accessibilityRole="button"
            accessibilityState={{ disabled: !actionable }}
            disabled={!actionable}
            key={btn.id}
            onPress={btn.onPress}
            style={[styles.action, btn.btnStyle, !actionable && styles.actionDim]}
            testID={btn.id}
          >
            <Text style={[styles.actionText, btn.labelStyle]}>{btn.label}</Text>
          </Pressable>
        ))}
      </View>
    </EntryCardShell>
  );
}

function QuestionCard({
  entry,
  online,
  t,
  chosen,
  onChoose,
  onAnswer,
  onRetry,
  cardRef,
  styles,
}: {
  entry: QuestionEntry;
  online: boolean;
  t: Translate;
  chosen: string | null;
  onChoose: (key: string, option: string) => void;
  onAnswer: (id: string, text: string) => void;
  onRetry?: (id: string) => void;
  cardRef?: Ref<ViewInstance>;
  styles: Styles;
}) {
  const payload = entry.question.payload;
  const prompt = payload.question?.trim() ? payload.question : t("question.fallback");
  const options = Array.isArray(payload.options) ? payload.options : [];
  const submitting = entry.phase === "submitting";
  const canSubmit = entryActionable(entry, online) && chosen !== null;
  const result = entry.resolution?.kind === "question" ? entry.resolution.text : prompt;

  return (
    <EntryCardShell
      cardRef={cardRef}
      entry={entry}
      onRetry={onRetry}
      resultLabel={`${prompt} · ${result}`}
      resultText={result}
      styles={styles}
      t={t}
      title={t("question.cardTitle")}
    >
      <Text style={styles.prompt}>{prompt}</Text>
      {entry.phase === "resolved" ? null : (
        <>
          <View style={styles.options}>
            {options.map((option, index) => {
              const selected = chosen === option.label;
              return (
                <Pressable
                  accessibilityLabel={option.description ? `${option.label} · ${option.description}` : option.label}
                  accessibilityRole="button"
                  accessibilityState={{ disabled: submitting, selected }}
                  disabled={submitting}
                  key={`${entry.key}:${index}`}
                  onPress={() => onChoose(entry.key, option.label)}
                  style={[styles.action, styles.option, selected && styles.optionSelected]}
                  testID={`option:${entry.id}:${index}`}
                >
                  <Text style={styles.optionLabel}>{option.label}</Text>
                  {option.description ? <Text style={styles.optionDescription}>{option.description}</Text> : null}
                </Pressable>
              );
            })}
          </View>
          <Pressable
            accessibilityLabel={`${t("question.submit")} · ${prompt}`}
            accessibilityRole="button"
            accessibilityState={{ disabled: !canSubmit }}
            disabled={!canSubmit}
            onPress={() => {
              if (chosen !== null) onAnswer(entry.id, chosen);
            }}
            style={[styles.action, styles.submit, !canSubmit && styles.actionDim]}
            testID={`submit:${entry.id}`}
          >
            <Text style={styles.actionText}>{t(submitting ? "question.submitting" : "question.submit")}</Text>
          </Pressable>
        </>
      )}
    </EntryCardShell>
  );
}

export type ApprovalsReveal = { key: string; ref?: Ref<ViewInstance> };
export type ApprovalsSectionProps = ApprovalsScreenProps & { embedded?: boolean; reveal?: ApprovalsReveal };

export function ApprovalsSection({
  state,
  t,
  onApprove,
  onDeny,
  onAnswer,
  onRetry,
  onRefresh,
  offline = false,
  embedded = false,
  reveal,
}: ApprovalsSectionProps) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  const [choices, setChoices] = useState<Record<string, { revision: number; option: string }>>({});
  const chosenFor = (entry: QuestionEntry): string | null => {
    const choice = choices[entry.key];
    return choice && choice.revision === state.revision ? choice.option : null;
  };
  const choose = (key: string, option: string): void =>
    setChoices((prev) => ({ ...prev, [key]: { revision: state.revision, option } }));

  const named = reveal !== undefined && state.items[0]?.key === reveal.key ? state.items[0] : undefined;
  const rest = named === undefined ? state.items : state.items.slice(1);
  const approvals = rest.filter((e): e is ApprovalEntry => e.kind === "approval");
  const questions = rest.filter((e): e is QuestionEntry => e.kind === "question");

  const renderEntry = (entry: PendingEntry, ref?: Ref<ViewInstance>) =>
    entry.kind === "approval" ? (
      <ApprovalCard cardRef={ref} entry={entry} key={entry.key} onApprove={onApprove} onDeny={onDeny} onRetry={onRetry} online={state.online} styles={styles} t={t} />
    ) : (
      <QuestionCard cardRef={ref} chosen={chosenFor(entry)} entry={entry} key={entry.key} onAnswer={onAnswer} onChoose={choose} onRetry={onRetry} online={state.online} styles={styles} t={t} />
    );

  return (
    <View style={styles.body}>
      {embedded ? null : (
        <View style={styles.header}>
          <Text accessibilityRole="header" style={styles.headerTitle}>{t("inbox.title")}</Text>
          {state.status === "ready" ? (
            <Text style={styles.badge}>
              {state.pendingCount > 0 ? t("inbox.waiting", { count: state.pendingCount }) : t("inbox.noneWaiting")}
            </Text>
          ) : null}
        </View>
      )}
      {state.status === "loading" ? <Text style={styles.status}>{t("inbox.loading")}</Text> : null}
      {state.status === "error" ? (
        <View style={styles.banner}>
          <Text accessibilityRole="alert" style={styles.bannerText}>{t("inbox.loadFailed")}</Text>
          {state.error ? <Text style={styles.bannerText}>{t(transportReasonKey(state.error.reason))}</Text> : null}
          {onRefresh ? <RetryButton label={t("pairing.retry")} onPress={onRefresh} style={styles.action} testID="refresh" textStyle={styles.actionText} /> : null}
        </View>
      ) : null}
      {!state.online ? (
        <View style={styles.banner}>
          <Text accessibilityRole="alert" style={styles.bannerText}>{t(offline ? "pairing.deviceOffline" : "pairing.unreachable")}</Text>
        </View>
      ) : null}
      {!embedded && state.status === "ready" && state.items.length === 0 ? (
        <EmptyState colors={colors} hints={[t("inbox.allClearHint")]} title={t("inbox.allClear")} />
      ) : null}
      {named ? renderEntry(named, reveal?.ref) : null}
      {approvals.length > 0 ? <Text accessibilityRole="header" style={styles.section}>{t("inbox.approvalsSection")}</Text> : null}
      {approvals.map((entry) => renderEntry(entry))}
      {questions.length > 0 ? <Text accessibilityRole="header" style={styles.section}>{t("inbox.questionsSection")}</Text> : null}
      {questions.map((entry) => renderEntry(entry))}
    </View>
  );
}

export default function Approvals(props: ApprovalsScreenProps) {
  const { colors } = useTheme();
  const styles = useMemo(() => makeStyles(colors), [colors]);
  return (
    <ScrollView contentContainerStyle={styles.content} style={styles.screen} testID="approvals-screen">
      <ApprovalsSection {...props} />
    </ScrollView>
  );
}

const makeStyles = (colors: Palette) =>
  StyleSheet.create({
    action: { alignItems: "center", borderRadius: 12, justifyContent: "center", minHeight: 44, minWidth: 44, paddingHorizontal: 12, paddingVertical: 8 },
    actionDim: { opacity: 0.5 },
    actionRow: { flexDirection: "row", gap: 10 },
    actionText: { color: colors.blueInk, fontSize: 15, fontWeight: "600" },
    approve: { backgroundColor: colors.blue, borderRadius: 22, flex: 1 },
    approveLabel: { color: colors.onBrand },
    badge: { color: colors.orangeInk, fontSize: 13, fontWeight: "600" },
    banner: { alignItems: "center", backgroundColor: wash(colors.orange, 0.15), borderRadius: 8, flexDirection: "row", flexWrap: "wrap", gap: 8, minHeight: 44, paddingHorizontal: 12, paddingVertical: 8 },
    bannerText: { color: colors.orangeInk, flexShrink: 1, fontSize: 14 },
    body: { gap: 12 },
    card: { backgroundColor: colors.elevated, borderColor: colors.orange, borderRadius: 16, borderWidth: 1, gap: 10, padding: 14 },
    cardTitle: { color: colors.orangeInk, fontSize: 14, fontWeight: "700" },
    content: { gap: 12, padding: 16, paddingBottom: 32 },
    deny: { backgroundColor: "transparent", borderColor: colors.hairlineStrong, borderRadius: 22, borderWidth: 1, flex: 1 },
    denyLabel: { color: colors.redInk },
    detail: { color: colors.secondary, fontFamily: MONO, fontSize: 13 },
    failureReason: { alignItems: "center", flexDirection: "row", flexShrink: 1, flexWrap: "wrap", gap: 8 },
    failureRow: { alignItems: "center", flexDirection: "row", flexWrap: "wrap", gap: 8 },
    failureText: { color: colors.redInk, fontSize: 13 },
    header: { alignItems: "center", flexDirection: "row", gap: 12, justifyContent: "space-between", minHeight: 44 },
    headerTitle: { color: colors.text, fontSize: 20, fontWeight: "700" },
    option: { alignItems: "flex-start", borderColor: colors.hairlineStrong, borderWidth: 1 },
    optionDescription: { color: colors.muted, fontSize: 13 },
    optionLabel: { color: colors.text, fontSize: 15 },
    optionSelected: { backgroundColor: wash(colors.blue, 0.12), borderColor: colors.focusRing },
    options: { gap: 8 },
    prompt: { color: colors.secondary, fontSize: 14 },
    request: { backgroundColor: colors.fill, borderRadius: 10, gap: 4, paddingHorizontal: 12, paddingVertical: 9 },
    result: { backgroundColor: colors.fill, borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8 },
    resultText: { color: colors.secondary, fontSize: 14 },
    screen: { backgroundColor: colors.bg, flex: 1 },
    section: { color: colors.secondary, fontSize: 13, fontWeight: "700", letterSpacing: 0.6, textTransform: "uppercase" },
    status: { color: colors.muted, fontSize: 14 },
    submit: { alignSelf: "flex-start" },
    tool: { color: colors.text, fontSize: 15, fontWeight: "600" },
  });

type Styles = ReturnType<typeof makeStyles>;
