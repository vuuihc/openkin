
import type { AppState, PairingReason } from "./pairing";
import { parsePairingLink, type PairingLinkFailure } from "./pairingLink";

/** Native camera/settings calls cannot be aborted; stop waiting and ignore late results. */
export function scanDeadline<T>(call: Promise<T>, ms = 15_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("camera-unavailable")), ms);
    call.then(
      (value) => { clearTimeout(timer); resolve(value); },
      () => { clearTimeout(timer); reject(new Error("camera-unavailable")); },
    );
  });
}

export type ScanRead =
  | { ok: true; origin: string }
  | { ok: false; reason: PairingLinkFailure };

export function readScan(raw: string): ScanRead {
  const parsed = parsePairingLink(raw);
  if (!parsed.ok) return { ok: false, reason: parsed.reason };
  if (parsed.link.origin === null) return { ok: false, reason: "bad-link" };
  return { ok: true, origin: parsed.link.origin };
}

export type ScanOutcome =
  /** The node accepted the code; the route lands on the list. */
  | { kind: "paired" }
  /** The node refused or could not be reached; the camera stays open. */
  | { kind: "failed"; reason: PairingReason }
  /** The screen left (or was cancelled) before the answer landed. */
  | { kind: "dropped" };

export type ScanStart =
  /** A valid, non-duplicate scan; its submit is already running. */
  | { kind: "started"; origin: string; outcome: Promise<ScanOutcome> }
  /** Nothing was submitted: a scan is in flight, or the code is not a link. */
  | { kind: "refused"; reason: "busy" | PairingLinkFailure };

export type ScanFlow = {
  attempt(raw: string): ScanStart;
  cancel(): void;
};

export function createScanFlow(
  submit: (raw: string) => Promise<AppState>,
): ScanFlow {
  let flow = 0;
  let inFlight = false;

  return {
    attempt(raw) {
      if (inFlight) return { kind: "refused", reason: "busy" };
      const read = readScan(raw);
      if (!read.ok) return { kind: "refused", reason: read.reason };

      const my = ++flow;
      inFlight = true;
      const outcome = (async (): Promise<ScanOutcome> => {
        try {
          const state = await submit(raw);
          if (my !== flow) return { kind: "dropped" };
          return state.route === "list"
            ? { kind: "paired" }
            : { kind: "failed", reason: state.reason };
        } catch {
          return my === flow
            ? { kind: "failed", reason: "rejected" }
            : { kind: "dropped" };
        } finally {
          if (my === flow) inFlight = false;
        }
      })();

      return { kind: "started", origin: read.origin, outcome };
    },
    cancel() {
      flow += 1;
      inFlight = false;
    },
  };
}
