
import type { ThreadBanner, ThreadStatus } from "../thread/threadModel";

export type AppStateStatus =
  | "active"
  | "background"
  | "inactive"
  | "unknown"
  | "extension";

/** The slice of React Native's `AppState` the screen subscribes to. */
export type AppStateLike = {
  currentState: AppStateStatus;
  addEventListener(
    type: "change",
    listener: (status: AppStateStatus) => void,
  ): { remove(): void };
};

export function asAppStateStatus(
  value: string | null | undefined,
): AppStateStatus {
  switch (value) {
    case "active":
    case "background":
    case "inactive":
    case "unknown":
    case "extension":
      return value;
    default:
      return "unknown";
  }
}

export function shouldResume(
  previous: AppStateStatus,
  next: AppStateStatus,
): boolean {
  return next === "active" && previous !== "active";
}

export function canRetry(state: {
  banner: ThreadBanner;
  status: ThreadStatus;
}): boolean {
  return (
    (state.banner === "offline" || state.banner === "unreachable") &&
    state.status !== "error"
  );
}
