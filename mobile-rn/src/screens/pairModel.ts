
import type { AppState, PairingReason } from "../auth/pairing";

export type PairView = {
  headingKey: "pairing.title";
  /** The reason sentence; null on a fresh entry. */
  bodyKey: string | null;
  actionKey: "pairing.submit" | "pairing.connecting";
  /** False while a submit is in flight, and while nothing is typed. */
  canSubmit: boolean;
  /** null means stay on the pairing screen. */
  landing: "/list" | null;
};

/** `none` is a fresh entry, not a failure, so it has no sentence of its own. */
const REASON_KEYS: Record<PairingReason, string | null> = {
  none: null,
  expired: "pairing.expired",
  rejected: "pairing.rejected",
  offline: "pairing.deviceOffline",
  unreachable: "pairing.nodeUnreachable",
};

export function pairView(
  state: AppState,
  opts: { busy: boolean; typed: string },
): PairView {
  return {
    headingKey: "pairing.title",
    bodyKey: REASON_KEYS[state.reason],
    actionKey: opts.busy ? "pairing.connecting" : "pairing.submit",
    canSubmit: !opts.busy && opts.typed.trim() !== "",
    landing: state.route === "list" ? "/list" : null,
  };
}

/** The boot decision: where the first frame starts. */
export function bootHref(
  state: AppState,
): "/pair" | "/pair?reason=expired" | "/list" {
  if (state.route === "list") return "/list";
  return state.reason === "expired" ? "/pair?reason=expired" : "/pair";
}
