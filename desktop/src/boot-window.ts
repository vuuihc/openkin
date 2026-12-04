import type { FailureReason } from "./boot-failure";

export type BootWindowHost = {
  hasWindow: () => boolean;
  showBoot: (path: string) => void;
  showConsole: (path: string) => void;
  showBootFailure: (reason: FailureReason) => void;
  reveal: () => void;
};

export type BootPhase = "idle" | "booting" | "background" | "unavailable" | "ready" | "failed";
export type BootLaunch = { background?: boolean; deepLinkPath?: string | null };

export type BootWindowCoordinator = {
  readonly phase: BootPhase;
  start: (launch?: BootLaunch) => void;
  settle: (outcome: "ready" | "unavailable") => void;
  fail: (reason: FailureReason) => void;
  show: (path?: string) => void;
};

function explicitPath(path: string | null | undefined): string | null {
  if (path == null || path === "" || path === "/") return null;
  return path.startsWith("/") ? path : `/${path}`;
}

export function createBootWindow(host: BootWindowHost): BootWindowCoordinator {
  let phase: BootPhase = "idle";
  let target = "/";
  let bootShown = false;
  let failedReason: FailureReason | null = null;
  let failureShown = false;

  const remember = (path: string | null | undefined): string | null => {
    const next = explicitPath(path);
    if (next) target = next;
    return next;
  };

  const showFailureOnce = () => {
    if (failureShown || failedReason == null) return;
    failureShown = true;
    host.showBootFailure(failedReason);
  };

  const showBootOnce = () => {
    if (bootShown) {
      if (host.hasWindow()) host.reveal();
      return;
    }
    bootShown = true;
    host.showBoot(target);
  };

  return {
    get phase() { return phase; },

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
      if (phase === "ready" || phase === "idle") return;
      if (phase === "failed") {
        failedReason = null;
        failureShown = false;
      }
      phase = "ready";
      if (bootShown || host.hasWindow()) host.showConsole(target);
    },

    fail(reason) {
      if (phase === "ready" || phase === "idle" || phase === "failed") return;
      const pending = !bootShown && !host.hasWindow();
      phase = "failed";
      failedReason = reason;
      if (!pending) showFailureOnce();
    },

    show(path) {
      const next = remember(path);
      if (phase === "failed") {
        if (failureShown && host.hasWindow()) return host.reveal();
        failureShown = false;
        return showFailureOnce();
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
