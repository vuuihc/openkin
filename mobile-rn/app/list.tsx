import { useCallback, useEffect, useRef, useState } from "react";
import { BackHandler } from "react-native";
import {
  useFocusEffect,
  useLocalSearchParams,
  useRouter,
} from "expo-router";
import { pairing, type AppState } from "../src/auth/pairing";
import { t } from "../src/i18n";
import SplitListLayout from "../src/layout/SplitListLayout";
import { splitFor } from "../src/layout/split";
import { useListWidth } from "../src/layout/useListWidth";
import { bootHref } from "../src/screens/pairModel";
import ConversationScreen from "../src/screens/ConversationScreen";
import ListScreen from "../src/screens/ListScreen";
import PushAskGate from "../src/push/askGate";

/** A URL param, narrowed from expo-router's string | string[] to one id. */
function firstParam(value: string | string[] | undefined): string | null {
  const first = Array.isArray(value) ? (value[0] ?? null) : (value ?? null);
  return first === null || first === "" ? null : first;
}

/**
 * KIN-MOBILE-001 R3 — the list route.
 *
 * The route paints the list shell on its first frame. The boot decision
 * already happened in `app/index.tsx` (Keychain only), and the wired screen
 * reads the session itself and draws device → project → conversation,
 * skeleton-first. The `startRoute` effect below is the authoritative resume:
 * it runs beside the first frame, never in front of it, and only its answer
 * may send the person to pairing — including the `?reason=expired` case.
 *
 * KIN-MOBILE-001 R5 — Back is also a data event: the conversation behind the
 * reader may have approved or answered something, and the list's pending
 * badges are the server's answer (story §8). The route is the only place that
 * knows about focus, so it translates a refocus into a bumped `focusEpoch`;
 * the screen re-reads through its controller. The focus at mount is skipped —
 * the screen's initial load already covers it.
 *
 * KIN-MOBILE-001 R3 / KIN-CONTINUE-007 各面差异 — at 768pt and wider the list
 * keeps its 304pt column and the selected conversation opens beside it. The
 * selection is the `thread` URL param, so a deep link into one conversation and
 * a reload both land on the same two panes; below 768 the same selection is
 * handed to the pushed `/thread/<id>` route, which is the phone stack.
 */
export default function ListRoute() {
  const router = useRouter();
  const width = useListWidth();
  const { thread } = useLocalSearchParams<{ thread?: string | string[] }>();
  const selected = firstParam(thread);
  const layout = splitFor(width);
  const [state, setState] = useState<AppState | null>(null);
  const [focusEpoch, setFocusEpoch] = useState(0);
  // KIN-MOBILE-001 §2「返回时焦点回到那一行」. A separate signal from the data
  // epoch: only a real focus regain (Back from a pushed conversation) may move
  // the reader, while a split open/switch/close bumps `focusEpoch` alone and
  // must leave reader focus in the conversation pane.
  const [returnFocusEpoch, setReturnFocusEpoch] = useState(0);
  // A focus event is a return only once the authoritative resume has answered:
  // the mount and the frames before that answer are covered by the screen's
  // own first load, so they must not move the reader or re-read.
  const showing = useRef(false);
  showing.current = state !== null;

  // In a split the list never blurs, so the R5 "returned from a conversation"
  // data event is opening, switching or closing one; each re-reads the
  // server's pending badges through the screen's focus epoch.
  const refreshAfterConversation = useCallback(() => {
    setFocusEpoch((epoch) => epoch + 1);
  }, []);

  useFocusEffect(
    useCallback(() => {
      if (!showing.current) return;
      setFocusEpoch((epoch) => epoch + 1);
      // The return epoch has no split-path writer: opening, switching or
      // closing the conversation beside the list never calls this callback,
      // so a pane change cannot be mistaken for a return.
      setReturnFocusEpoch((epoch) => epoch + 1);
    }, []),
  );

  // The authoritative resume, beside the first frame: it re-reads the node and
  // decides whether this phone may stay on the list at all. It is the only
  // path that turns a dead token into `/pair?reason=expired`; the boot
  // decision in `app/index.tsx` only read the Keychain.
  useEffect(() => {
    let mounted = true;
    void pairing
      .startRoute()
      .then((next) => {
        if (!mounted) return;
        if (next.route === "pairing") {
          router.replace(bootHref(next));
          return;
        }
        setState(next);
      })
      .catch(() => {
        if (mounted) router.replace("/pair");
      });
    return () => {
      mounted = false;
    };
  }, [router]);

  // A selection carried by the URL while the window is a phone (a deep link,
  // or a resize from the split) belongs to the pushed conversation route. The
  // task id rides along, so rotating back to 768 reopens the same conversation
  // in the split. The list clears its own param before pushing, so Back lands
  // on a list that cannot bounce straight back here; a ref makes the hand-off
  // one-shot even if an effect runs twice in development.
  const handedOff = useRef<string | null>(null);
  useEffect(() => {
    if (layout.mode === "split") {
      handedOff.current = null;
      return;
    }
    if (state === null || selected === null) return;
    if (handedOff.current === selected) return;
    handedOff.current = selected;
    router.setParams({ thread: undefined });
    router.push(`/thread/${encodeURIComponent(selected)}`);
  }, [layout.mode, router, selected, state]);

  // Android's system back is the same Back the phone stack honours: in a split
  // it closes the conversation instead of leaving the app with the pane open.
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  useEffect(() => {
    if (layout.mode !== "split") return;
    const subscription = BackHandler.addEventListener(
      "hardwareBackPress",
      () => {
        if (selectedRef.current === null) return false;
        selectedRef.current = null;
        router.setParams({ thread: undefined });
        refreshAfterConversation();
        return true;
      },
    );
    return () => subscription.remove();
    // The subscription reads the selection through the ref, so it need not
    // resubscribe on every row.
  }, [layout.mode, refreshAfterConversation, router]);

  const open = useCallback(
    (taskId: string) => {
      if (layout.mode === "split") {
        // The URL is the selection: the right pane follows it, and a reload or
        // a shared link reopens the same conversation.
        router.setParams({ thread: taskId });
        refreshAfterConversation();
        return;
      }
      router.push(`/thread/${encodeURIComponent(taskId)}`);
    },
    [layout.mode, refreshAfterConversation, router],
  );

  const clearSelection = useCallback(() => {
    router.setParams({ thread: undefined });
    refreshAfterConversation();
  }, [refreshAfterConversation, router]);

  // KIN-START-002 — the list's two 新建 entries push one draft route; a
  // device heading rides along as the preselected target.
  const start = useCallback(
    (deviceId?: string) => {
      router.push(
        deviceId === undefined
          ? "/start"
          : `/start?device=${encodeURIComponent(deviceId)}`,
      );
    },
    [router],
  );

  // PushAskGate takes one origin, never null: the gate must not mount before
  // the resume has named the node it would register with.
  const origin = state?.origin ?? null;

  return (
    <>
      <SplitListLayout
        conversation={
          selected === null ? null : (
            <ConversationScreen
              onBack={clearSelection}
              onPendingSettled={refreshAfterConversation}
              onRunChanged={refreshAfterConversation}
              taskId={selected}
            />
          )
        }
        emptyLabel={t("sessions.selectConversation")}
        list={
          <ListScreen
            focusEpoch={focusEpoch}
            returnFocusEpoch={returnFocusEpoch}
            onNeedsPairing={() => {
              // Before the authoritative resume answers, the screen's own 401
              // is not the last word — the node may simply be unreachable —
              // and `startRoute` owns the expired landing. Once it has answered
              // `list`, a later expired read belongs to the screen.
              if (state !== null) router.replace("/pair");
            }}
            onOpen={open}
            onStart={start}
          />
        }
        selectedTaskId={selected}
        width={width}
      />
      {/*
        KIN-MOBILE-001 §8 / R7 — the one-time notification ask belongs to the
        paired list surface, outside `ListScreen`: the screen owns the list, the
        route owns "this phone just became reachable". It reads the permission
        passively and never prompts until the person taps 开启通知.
      */}
      {origin === null ? null : <PushAskGate origin={origin} />}
    </>
  );
}
