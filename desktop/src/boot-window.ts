
import type { FailureReason } from "./boot-failure";

export type BootWindowHost = {
  /** True while the shell already has a window on screen. */
  hasWindow: () => boolean;
  /** Put the boot surface on screen at `path` (create the window if needed). */
  showBoot: (path: string) => void;
  /** Put the console on screen at `path` (replace the boot page in place). */
  showConsole: (path: string) => void;
  /** Replace the boot surface with the worded failure page, once. */
  showBootFailure: (reason: FailureReason) => void;
  /** Bring the existing window forward without loading a page. */
  reveal: () => void;
};

export type BootPhase =
  | "idle"
  | "booting"
  | "background"
  | "unavailable"
  | "ready"
  | "failed";

export type BootLaunch = {
  /** Login item or `--hidden`: idle in the tray, no window. */
  background?: boolean;
  /** A deep link that arrived before the window existed. */
  deepLinkPath?: string | null;
};

export type BootWindowCoordinator = {
  readonly phase: BootPhase;
  /** Start the launch. Idempotent: a second call keeps the first decision. */
  start: (launch?: BootLaunch) => void;
  /** The daemon status settled — the first answer or a recovery retry. */
  settle: (outcome: "ready" | "unavailable") => void;
  /** The recovery retry ran out: say why, once. Ready is never undone. */
  fail: (reason: FailureReason) => void;
  /** Someone asked for the window (tray, dock, deep link, second instance). */
  show: (path?: string) => void;
};

/** A console path, or null for "whatever is already pending" (`/` restores). */
function explicitPath(path: string | null | undefined): string | null {
  if (path == null || path === "" || path === "/") return null;
  return path.startsWith("/") ? path : `/${path}`;
}

export function createBootWindow(host: BootWindowHost): BootWindowCoordinator {
  let phase: BootPhase = "idle";
  /** Where the console will land: the deep link, the last explicit show, or `/`. */
  let target = "/";
  /** The boot surface is asked for once per launch, however many callers ask. */
  let bootShown = false;
  /** Why the retry gave up, once `fail` has run. */
  let failedReason: FailureReason | null = null;
  /** The failure page has been asked for (it may still be pending in the tray). */
  let failureShown = false;

  function remember(path: string | null | undefined): void {
    const next = explicitPath(path);
    if (next) target = next;
  }

  function showFailureOnce(): void {
    if (failureShown || failedReason == null) return;
    failureShown = true;
    host.showBootFailure(failedReason);
  }

  function showBootOnce(): void {
    if (bootShown) {
      if (host.hasWindow()) host.reveal();
      return;
    }
    bootShown = true;
    host.showBoot(target);
  }

  return {
    get phase() {
      return phase;
    },

    start(launch = {}) {
      remember(launch.deepLinkPath);
      if (phase !== "idle") return;
      if (launch.background) {
        phase = "background";
        return;
      }
      phase = "booting";
      showBootOnce();
    },

    settle(outcome) {
      if (outcome === "unavailable") {
        if (phase === "booting" || phase === "background") phase = "unavailable";
        return;
      }
      if (phase === "ready") return; // exactly once
      if (phase === "idle") return; // no launch ran; nothing to replace
      if (phase === "failed") {
        phase = "ready";
        failedReason = null;
        failureShown = false;
        if (!bootShown && !host.hasWindow()) return;
        host.showConsole(target);
        return;
      }
      if (phase === "unavailable") phase = "booting";
      phase = "ready";
      if (!bootShown && !host.hasWindow()) return;
      host.showConsole(target);
    },

    fail(reason) {
      if (phase === "ready" || phase === "idle" || phase === "failed") return;
      const pending = !bootShown && !host.hasWindow();
      phase = "failed";
      failedReason = reason;
      if (pending) return;
      showFailureOnce();
    },

    show(path) {
      const next = explicitPath(path);
      if (next) target = next;
      if (phase === "failed") {
        if (failureShown && host.hasWindow()) {
          host.reveal();
          return;
        }
        failureShown = false;
        showFailureOnce();
        return;
      }
      if (phase === "ready") {
        if (next) host.showConsole(next);
        else if (host.hasWindow()) host.reveal();
        else host.showConsole(target);
        return;
      }
      if (phase === "idle" || phase === "background") phase = "booting";
      showBootOnce();
    },
  };
}
