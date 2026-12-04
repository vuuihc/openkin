import type { AccountState } from "../store/appStore";

export const PRE_RENDER_DEADLINE_MS = 1500;

export type BootProbeDeps = {
  /** The account probe. A rejection is "no answer", not a crash. */
  probe: Promise<AccountState>;
  /** Render the console. Called exactly once, whatever the probe does. */
  render: () => void;
  /** Open the gate. */
  setAuthOk: () => void;
  /** Decide the gate from the account state the probe put in the store. */
  applyVisitGate: () => void;
  /** Release the "answer not in yet" hold in the account store. */
  endUnanswered: () => void;
  /** Whether a device token is present. It outranks the Hub's answer. */
  hasDeviceToken: () => boolean;
  /** Remove one-time credentials from the address bar. */
  cleanVisitCredentials: () => void;
  /** Drop a failed-link message no screen is going to show. */
  clearAuthErrorFromURL?: () => void;
  /** True when a one-time sign-in link failed earlier in boot. */
  linkFailed?: boolean;
  deadlineMs?: number;
};

type EarlyAnswer = { answered: true; state: AccountState | null } | { answered: false };

function settlesWithin(probe: Promise<AccountState>, deadlineMs: number): Promise<EarlyAnswer> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({ answered: false }), deadlineMs);
    const answer = (state: AccountState | null): void => {
      clearTimeout(timer);
      resolve({ answered: true, state });
    };
    probe.then(
      (state) => answer(state),
      () => answer(null),
    );
  });
}

export async function bootProbe(deps: BootProbeDeps): Promise<void> {
  const early = await settlesWithin(deps.probe, deps.deadlineMs ?? PRE_RENDER_DEADLINE_MS);

  if (early.answered) {
    deps.endUnanswered();
    decideBeforeRender(deps, early.state);
    deps.render();
    return;
  }

  if (deps.hasDeviceToken()) deps.cleanVisitCredentials();
  deps.setAuthOk();
  deps.render();

  const state = await deps.probe.catch(() => null);
  deps.endUnanswered();
  if (deps.hasDeviceToken()) {
  } else if (state?.authenticated) {
    deps.cleanVisitCredentials();
    deps.setAuthOk();
  } else if (state?.enabled) {
    // Signed out on a Hub: the honest gate, at the moment it is known.
    deps.applyVisitGate();
  }
  if (deps.linkFailed && (deps.hasDeviceToken() || state?.authenticated)) {
    deps.clearAuthErrorFromURL?.();
  }
}

function decideBeforeRender(deps: BootProbeDeps, state: AccountState | null): void {
  if (deps.hasDeviceToken()) {
    deps.cleanVisitCredentials();
    if (deps.linkFailed) {
      deps.setAuthOk();
    }
  } else {
    deps.applyVisitGate();
  }
  if (deps.linkFailed && (deps.hasDeviceToken() || state?.authenticated)) {
    deps.clearAuthErrorFromURL?.();
  }
}
