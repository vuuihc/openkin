import { useCallback, useEffect, useRef, useState } from "react";
import { BackHandler } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { t } from "../../src/i18n";
import SplitListLayout from "../../src/layout/SplitListLayout";
import { splitFor } from "../../src/layout/split";
import { useListWidth } from "../../src/layout/useListWidth";
import ConversationScreen from "../../src/screens/ConversationScreen";
import ListScreen from "../../src/screens/ListScreen";

export default function ThreadRoute() {
  const router = useRouter();
  const width = useListWidth();
  const { id, focus } = useLocalSearchParams<{ id: string | string[]; focus?: string | string[] }>();
  const taskId = Array.isArray(id) ? (id[0] ?? "") : (id ?? "");
  const focusId = Array.isArray(focus) ? (focus[0] ?? "") : (focus ?? "");
  const dropFocus = useCallback(() => {
    if (focusId !== "") router.setParams({ focus: undefined });
  }, [focusId, router]);
  const split = splitFor(width).mode === "split";
  const [focusEpoch, setFocusEpoch] = useState(0);
  const seenTask = useRef(taskId);
  useEffect(() => {
    if (seenTask.current === taskId) return;
    seenTask.current = taskId;
    setFocusEpoch((e) => e + 1);
  }, [taskId]);
  const settlePending = useCallback(() => setFocusEpoch((e) => e + 1), []);
  const leave = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace("/list");
  }, [router]);

  useEffect(() => {
    if (!split) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      leave();
      return true;
    });
    return () => sub.remove();
  }, [leave, split]);

  const conversation = (
    <ConversationScreen
      focus={focusId === "" ? undefined : focusId}
      onBack={leave}
      onFocusConsumed={dropFocus}
      onPendingSettled={split ? settlePending : undefined}
      onRunChanged={split ? settlePending : undefined}
      taskId={taskId}
    />
  );
  if (!split) return conversation;

  return (
    <SplitListLayout
      conversation={conversation}
      emptyLabel={t("sessions.selectConversation")}
      list={<ListScreen focusEpoch={focusEpoch} onNeedsPairing={() => router.replace("/pair")} onOpen={(next) => router.setParams({ id: next })} />}
      selectedTaskId={taskId === "" ? null : taskId}
      width={width}
    />
  );
}
