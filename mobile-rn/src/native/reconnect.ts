import type { ThreadBanner, ThreadStatus } from "../thread/threadModel";

export type AppStateStatus = "active" | "background" | "inactive" | "unknown" | "extension";
export type AppStateSubscription = { remove(): void };
export type AppStateSource = {
  addEventListener(type: "change", listener: (status: AppStateStatus) => void): AppStateSubscription;
};
export type AppStateLike = AppStateSource & { currentState: AppStateStatus };

const KNOWN_APP_STATES = new Set<AppStateStatus>(["active", "background", "inactive", "unknown", "extension"]);

export function asAppStateStatus(value: string | null | undefined): AppStateStatus {
  return value && KNOWN_APP_STATES.has(value as AppStateStatus) ? (value as AppStateStatus) : "unknown";
}

export function shouldResume(previous: AppStateStatus, next: AppStateStatus): boolean {
  return next === "active" && previous !== "active";
}

export function canRetry(state: { banner: ThreadBanner; status: ThreadStatus }): boolean {
  return (state.banner === "offline" || state.banner === "unreachable") && state.status !== "error";
}
