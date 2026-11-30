/**
 * KIN-MOBILE-001 R2 — the scan intake for the node's printed QR.
 *
 * The node prints one code: the same `?pairing=1&token=…` link the paste box
 * accepts. A scan is read by that same parser (`parsePairingLink`), never by a
 * second link format, and handed to the same submit (`pairing.pairWithLink`),
 * never to a second exchange call. This module adds only what the camera needs
 * on top of the paste box: a code that names no node is refused before any
 * network round trip, and a second scan while the first is in flight is
 * dropped instead of queued (AGENTS.md §11).
 *
 * The scanned text is a secret. It is passed straight to the submit and kept
 * nowhere: nothing this module returns carries the token or the raw text, so a
 * screen can store the result without holding a credential.
 */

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

/**
 * Read a scanned string the way the paste box would, minus the secret. Only
 * the origin comes back: it is safe to render while the submit is in flight.
 * An app-scheme link (`kin://…`) names no node, so the submit would reject it
 * after a round trip; a scan refuses it up front with the parser's own reason.
 */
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
  /**
   * The screen is leaving. An answer that lands afterwards is `dropped`, never
   * a navigation or a sentence about a scan nobody is looking at.
   */
  cancel(): void;
};

/**
 * One generation per accepted scan. The duplicate check and the generation
 * bump happen before the first `await`, so two camera callbacks in the same
 * tick cannot both start a submit.
 */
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
          // The submit's own contract is a state, but a throw must still leave
          // the camera screen with a sentence rather than a stuck spinner.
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
