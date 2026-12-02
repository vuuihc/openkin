import { useCallback } from "react";
import { useLocalSearchParams, useRouter } from "expo-router";
import StartScreen from "../src/screens/StartScreen";
import { readStartHandoffState } from "../src/start/startModel";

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
  // failed or disconnected list is current. The read itself is subscribed in
  // StartScreen, so a list read landing behind the sheet also lands here.
  const retry = useCallback(() => readStartHandoffState().refresh(), []);

  return (
    <StartScreen
      deviceId={deviceId === "" ? undefined : deviceId}
      onClose={close}
      onCreated={created}
      onRetryDevices={retry}
      onRetryRunSettings={retry}
    />
  );
}
