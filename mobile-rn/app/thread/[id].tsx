import { useCallback, useEffect, useRef, useState } from "react";
import { BackHandler } from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import { t } from "../../src/i18n";
import SplitListLayout from "../../src/layout/SplitListLayout";
import { splitFor } from "../../src/layout/split";
import { useListWidth } from "../../src/layout/useListWidth";
import ConversationScreen from "../../src/screens/ConversationScreen";
import ListScreen from "../../src/screens/ListScreen";

/**
 * KIN-MOBILE-001 R4b — the conversation route.
 *
 * One dynamic segment carries the task id. It is narrowed to one string here
 * so the screen never receives an array, and on a phone Back pops the stack to
 * the list, which stayed mounted with its folds and scroll position.
 *
 * KIN-MOBILE-001 §6/§8 — a push or deep link may also name the waiting card it
 * is about (`/thread/<id>?focus=<record-id>`, the query
 * `src/push/route.ts:170` builds and the web console reads). The focus id is
 * narrowed the same way and handed to the screen; once the screen has spent it
 * — revealed the card, or found nothing waiting — `setParams` removes it
 * without pushing a history entry, so Back and a re-entry do not jump again.
 *
 * KIN-CONTINUE-007 各面差异 — at 768pt and wider this route draws the same
 * 304pt list beside the conversation, so rotating a phone conversation onto an
 * iPad keeps both panes instead of dropping to the list. Picking another row
 * rewrites the `id` segment, which is also what a deep link names.
 */
export default function ThreadRoute() {
  const router = useRouter();
  const width = useListWidth();
  const { id, focus } = useLocalSearchParams<{
    id: string | string[];
    focus?: string | string[];
  }>();
  const taskId = Array.isArray(id) ? (id[0] ?? "") : (id ?? "");
  const focusId = Array.isArray(focus) ? (focus[0] ?? "") : (focus ?? "");
  console.log("[diag] thread route", taskId, width);
  // The reveal is spent: drop the parameter so the same visit cannot focus
  // twice and Back/re-entry lands on the plain conversation.
  const dropFocus = useCallback(() => {
    if (focusId === "") return;
    router.setParams({ focus: undefined });
  }, [focusId, router]);
  const split = splitFor(width).mode === "split";
  // The list stays mounted beside the conversation, so the R5 "Back is a data
  // event" signal is a changed conversation: switching rows re-reads the
  // server's pending badges. The id observed at mount is the baseline.
  const [focusEpoch, setFocusEpoch] = useState(0);
  const seenTask = useRef(taskId);
  useEffect(() => {
    if (seenTask.current === taskId) return;
    seenTask.current = taskId;
    setFocusEpoch((epoch) => epoch + 1);
  }, [taskId]);
  // A decision made in the right pane settles a card the left pane counts:
  // the list must re-read so its 待批 badge drops without leaving the route.
  const settlePending = useCallback(() => {
    setFocusEpoch((epoch) => epoch + 1);
  }, []);

  // The conversation closes to the list, whether it arrived by a phone push
  // (rotate onto the iPad) or by a deep link with nothing beneath it.
  const leave = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace("/list");
  }, [router]);

  // Android's system back in a split means the same thing as the pane's Back:
  // it must not finish the activity with the conversation still open.
  useEffect(() => {
    if (!split) return;
    const subscription = BackHandler.addEventListener(
      "hardwareBackPress",
      () => {
        leave();
        return true;
      },
    );
    return () => subscription.remove();
  }, [leave, split]);

  if (!split) {
    // No list is mounted on a phone, so a settle callback here would re-read a
    // screen that does not exist. Going back remounts the list, which reads.
    return (
      <ConversationScreen
        focus={focusId === "" ? undefined : focusId}
        onBack={leave}
        onFocusConsumed={dropFocus}
        taskId={taskId}
      />
    );
  }

  return (
    <SplitListLayout
      conversation={
        <ConversationScreen
          focus={focusId === "" ? undefined : focusId}
          onBack={leave}
          onFocusConsumed={dropFocus}
          onPendingSettled={settlePending}
          taskId={taskId}
        />
      }
      emptyLabel={t("sessions.selectConversation")}
      list={
        <ListScreen
          focusEpoch={focusEpoch}
          onNeedsPairing={() => router.replace("/pair")}
          onOpen={(next) => router.setParams({ id: next })}
        />
      }
      selectedTaskId={taskId === "" ? null : taskId}
      width={width}
    />
  );
}
