import { useCallback, useRef, useState } from "react";
import { Linking } from "react-native";
import { useFocusEffect, useRouter } from "expo-router";
import { pairing, type PairingReason } from "../src/auth/pairing";
import { createScanFlow } from "../src/auth/pairingScan";
import { t } from "../src/i18n";
import { pairView } from "../src/screens/pairModel";
import ScanSheet from "../src/screens/ScanSheet";

/**
 * KIN-MOBILE-001 R2 — pair the phone by scanning the node's printed QR.
 *
 * One capability, two existing seams: the camera's string is read by the paste
 * box's own parser (`createScanFlow` → `parsePairingLink`) and submitted by the
 * paste box's own call (`pairing.pairWithLink`). This route adds only the
 * navigation: a paired scan lands on the list, a refused one keeps the camera
 * open with the signed sentence, and a late answer from a screen that is gone
 * is dropped by the flow's generation (AGENTS.md §11).
 *
 * The scanned text is never held here: the flow hands it to the submit and
 * reports a token-free outcome, so nothing the screen keeps is a credential.
 */

type Failure =
  /** The scanned string is not a pairing link at all. */
  | { kind: "invalid" }
  /** The node refused the code, or could not be reached. */
  | { kind: "failed"; reason: PairingReason };

/** The signed sentence for a failure; the scan screen invents no new copy. */
function sentenceKey(failure: Failure | null): string | null {
  if (failure === null) return null;
  if (failure.kind === "invalid") return "scan.notPairing";
  return pairView(
    {
      route: "pairing",
      reason: failure.reason,
      origin: null,
      tasks: [],
      display: null,
    },
    { busy: false, typed: "" },
  ).bodyKey;
}

export default function ScanRoute() {
  const router = useRouter();
  // Lazy state keeps one flow for this screen without recreating it on render.
  const [flow] = useState(() =>
    createScanFlow((raw) => pairing.pairWithLink(raw)),
  );
  const live = useRef(true);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);

  const [focused, setFocused] = useState(true);
  useFocusEffect(useCallback(() => {
    live.current = true;
    setFocused(true);
    setBusy(false);
    return () => { live.current = false; flow.cancel(); setFocused(false); };
  }, [flow]));

  const onScanned = useCallback(
    (raw: string) => {
      if (!live.current) return;
      const start = flow.attempt(raw);
      if (start.kind === "refused") {
        // A second scan while one is in flight is dropped silently; a string
        // that is not a pairing link gets the one sentence saying so.
        if (start.reason !== "busy") setFailure({ kind: "invalid" });
        return;
      }
      setFailure(null);
      setBusy(true);
      void start.outcome.then((outcome) => {
        if (outcome.kind === "dropped") return;
        setBusy(false);
        if (outcome.kind === "paired") {
          live.current = false;
          router.dismissAll();
          router.replace("/list");
          return;
        }
        setFailure({ kind: "failed", reason: outcome.reason });
      });
    },
    [flow, router],
  );

  const close = useCallback(() => {
    // The person chose the paste fallback: abandon the answer in flight before
    // the pair screen comes back, so a late pair cannot navigate over it.
    live.current = false;
    flow.cancel();
    if (router.canGoBack()) router.back();
    else router.replace("/pair");
  }, [flow, router]);

  if (!focused) return null;
  return (
    <ScanSheet
      busy={busy}
      failureKey={sentenceKey(failure)}
      onClose={close}
      onOpenSettings={() => Linking.openSettings()}
      onRetry={() => setFailure(null)}
      onScanned={onScanned}
      t={t}
    />
  );
}
