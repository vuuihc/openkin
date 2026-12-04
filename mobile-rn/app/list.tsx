import { useCallback, useEffect, useRef, useState } from "react";
import { BackHandler } from "react-native";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { pairing, type AppState } from "../src/auth/pairing";
import { t } from "../src/i18n";
import SplitListLayout from "../src/layout/SplitListLayout";
import { splitFor } from "../src/layout/split";
import { useListWidth } from "../src/layout/useListWidth";
import PushAskGate from "../src/push/askGate";
import ConversationScreen from "../src/screens/ConversationScreen";
import ListScreen from "../src/screens/ListScreen";
import { bootHref } from "../src/screens/pairModel";

function firstParam(value: string | string[] | undefined): string | null {
  const first = Array.isArray(value) ? (value[0] ?? null) : (value ?? null);
  return first === null || first === "" ? null : first;
}

export default function ListRoute() {
  const router = useRouter();
  const width = useListWidth();
  const { thread } = useLocalSearchParams<{ thread?: string | string[] }>();
  const selected = firstParam(thread);
  const split = splitFor(width).mode === "split";
  const [state, setState] = useState<AppState | null>(null);
  const [focusEpoch, setFocusEpoch] = useState(0);
  const [returnFocusEpoch, setReturnFocusEpoch] = useState(0);
  const showing = useRef(false);
  showing.current = state !== null;

  const refreshAfterConversation = useCallback(() => setFocusEpoch((e) => e + 1), []);

  useFocusEffect(
    useCallback(() => {
      if (!showing.current) return;
      setFocusEpoch((e) => e + 1);
      setReturnFocusEpoch((e) => e + 1);
    }, []),
  );

  useEffect(() => {
    let mounted = true;
    void pairing
      .startRoute()
      .then((next) => {
        if (!mounted) return;
        if (next.route === "pairing") router.replace(bootHref(next));
        else setState(next);
      })
      .catch(() => {
        if (mounted) router.replace("/pair");
      });
    return () => {
      mounted = false;
    };
  }, [router]);

  const handedOff = useRef<string | null>(null);
  useEffect(() => {
    if (split) {
      handedOff.current = null;
      return;
    }
    if (state === null || selected === null || handedOff.current === selected) return;
    handedOff.current = selected;
    router.setParams({ thread: undefined });
    router.push(`/thread/${encodeURIComponent(selected)}`);
  }, [split, router, selected, state]);

  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  useEffect(() => {
    if (!split) return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (selectedRef.current === null) return false;
      selectedRef.current = null;
      router.setParams({ thread: undefined });
      refreshAfterConversation();
      return true;
    });
    return () => sub.remove();
  }, [split, refreshAfterConversation, router]);

  const open = useCallback(
    (taskId: string) => {
      if (split) {
        router.setParams({ thread: taskId });
        refreshAfterConversation();
      } else {
        router.push(`/thread/${encodeURIComponent(taskId)}`);
      }
    },
    [split, refreshAfterConversation, router],
  );

  const clearSelection = useCallback(() => {
    router.setParams({ thread: undefined });
    refreshAfterConversation();
  }, [refreshAfterConversation, router]);

  const start = useCallback(
    (deviceId?: string) => router.push(deviceId === undefined ? "/start" : `/start?device=${encodeURIComponent(deviceId)}`),
    [router],
  );

  const origin = state?.origin ?? null;
  return (
    <>
      <SplitListLayout
        conversation={
          selected === null ? null : (
            <ConversationScreen onBack={clearSelection} onPendingSettled={refreshAfterConversation} onRunChanged={refreshAfterConversation} taskId={selected} />
          )
        }
        emptyLabel={t("sessions.selectConversation")}
        list={
          <ListScreen
            focusEpoch={focusEpoch}
            onNeedsPairing={() => { if (state !== null) router.replace("/pair"); }}
            onOpen={open}
            onStart={start}
            returnFocusEpoch={returnFocusEpoch}
          />
        }
        selectedTaskId={selected}
        width={width}
      />
      {origin === null ? null : <PushAskGate origin={origin} />}
    </>
  );
}
