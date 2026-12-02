import { useCallback } from "react";
import { useLocalSearchParams, useRouter } from "expo-router";
import type { ListStatus } from "../src/list/listModel";
import StartScreen from "../src/screens/StartScreen";
import {
  readStartHandoffState,
  type StartReadState,
} from "../src/start/startModel";

/**
 * KIN-START-003: the list's read is the draft's read. A read the list is still
 * making reads as loading, a failed one as failed and a disconnected one as
 * offline; only an answered page is ready.
 */
function startReadState(status: ListStatus): StartReadState {
  switch (status) {
    case "failed":
      return "failed";
    case "offline":
      return "offline";
    case "loading":
      return "loading";
    default:
      return "ready";
  }
}

/**
 * KIN-START-002 — the pushed draft. Success replaces it with the conversation,
 * so Back from a new chat lands on the list (D5/§6 离开再回来).
 */
export default function StartRoute() {
  const router = useRouter();
  const { device } = useLocalSearchParams<{ device?: string | string[] }>();
  const deviceId = Array.isArray(device) ? (device[0] ?? "") : (device ?? "");

  const close = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace("/list");
  }, [router]);

  const created = useCallback(
    (taskId: string) => {
      router.replace(`/thread/${encodeURIComponent(taskId)}`);
    },
    [router],
  );

  // Both sheet retries ask the list to read again; the draft never pretends a
  // failed or disconnected list is current.
  const handoff = readStartHandoffState();
  const read = startReadState(handoff.status);
  const retry = useCallback(() => handoff.refresh(), [handoff]);

  return (
    <StartScreen
      deviceId={deviceId === "" ? undefined : deviceId}
      deviceRead={read}
      onClose={close}
      onCreated={created}
      onRetryDevices={retry}
      onRetryRunSettings={retry}
      runRead={read}
    />
  );
}
