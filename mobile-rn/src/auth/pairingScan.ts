import type { AppState, PairingReason } from "./pairing";
import { parsePairingLink, type PairingLinkFailure } from "./pairingLink";

export function scanDeadline<T>(call: Promise<T>, ms = 15_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return new Promise<T>((resolve, reject) => {
    timer = setTimeout(() => reject(new Error("camera-unavailable")), ms);
    call.then(
      (value) => resolve(value),
      () => reject(new Error("camera-unavailable")),
    );
  }).finally(() => clearTimeout(timer));
}

export type ScanRead = { ok: true; origin: string } | { ok: false; reason: PairingLinkFailure };

export function readScan(raw: string): ScanRead {
  const parsed = parsePairingLink(raw);
  if (!parsed.ok) return { ok: false, reason: parsed.reason };
  return parsed.link.origin === null ? { ok: false, reason: "bad-link" } : { ok: true, origin: parsed.link.origin };
}

export type ScanOutcome =
  | { kind: "paired" }
  | { kind: "failed"; reason: PairingReason }
  | { kind: "dropped" };

export type ScanStart =
  | { kind: "started"; origin: string; outcome: Promise<ScanOutcome> }
  | { kind: "refused"; reason: "busy" | PairingLinkFailure };

export type ScanFlow = { attempt(raw: string): ScanStart; cancel(): void };

export function createScanFlow(submit: (raw: string) => Promise<AppState>): ScanFlow {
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
          return state.route === "list" ? { kind: "paired" } : { kind: "failed", reason: state.reason };
        } catch {
          return my === flow ? { kind: "failed", reason: "rejected" } : { kind: "dropped" };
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
