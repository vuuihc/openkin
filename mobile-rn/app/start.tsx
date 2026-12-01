import { useCallback } from "react";
import { useLocalSearchParams, useRouter } from "expo-router";
import StartScreen from "../src/screens/StartScreen";

/**
 * KIN-START-002 — the pushed new-conversation draft.
 *
 * The list opens it at `/start`, or `/start?device=<id>` from a device
 * heading; the id only preselects that device. Success replaces the draft with
 * the conversation, so Back from a freshly created chat lands on the list and
 * never on an empty draft the reader has already left (D5/§6 离开再回来).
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

  return (
    <StartScreen
      deviceId={deviceId === "" ? undefined : deviceId}
      onClose={close}
      onCreated={created}
    />
  );
}
