import { useCallback } from "react";
import { useLocalSearchParams, useRouter } from "expo-router";
import StartScreen from "../src/screens/StartScreen";
import { readStartHandoffState } from "../src/start/startModel";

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
