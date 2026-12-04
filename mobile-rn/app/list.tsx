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

export default function ListRoute() {
  const router = useRouter();
  const width = useListWidth();
  const { thread } = useLocalSearchParams<{ thread?: string | string[] }>();
  const selected = firstParam(thread);
  const layout = splitFor(width);
  const [state, setState] = useState<AppState | null>(null);
  const [focusEpoch, setFocusEpoch] = useState(0);
  const [returnFocusEpoch, setReturnFocusEpoch] = useState(0);
  const showing = useRef(false);
  showing.current = state !== null;

  const refreshAfterConversation = useCallback(() => {
    setFocusEpoch((epoch) => epoch + 1);
  }, []);

  useFocusEffect(
    useCallback(() => {
      if (!showing.current) return;
      setFocusEpoch((epoch) => epoch + 1);
      setReturnFocusEpoch((epoch) => epoch + 1);
    }, []),
  );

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
  }, [layout.mode, refreshAfterConversation, router]);

  const open = useCallback(
    (taskId: string) => {
      if (layout.mode === "split") {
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
