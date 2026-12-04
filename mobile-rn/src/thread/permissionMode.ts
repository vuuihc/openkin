/**
 * KIN-CONTINUE-001 §5 — the RN adapter for `ui/src/lib/permissionMode.ts`.
 *
 * The shared module also owns the console's draft-mode storage, which reads
 * `localStorage`; the RN bundle may not reference it (ADR 0036 §2). The
 * normalizer is pure, so the adapter carries it behind the same signature.
 */

export type PermissionMode = "default" | "accept_edits" | "yolo";

/**
 * The canonical mode behind the aliases older rows and other surfaces spell
 * (`acceptEdits`, `bypassPermissions`). Same rule as the shared function.
 */
export function normalizePermissionMode(raw?: string | null): PermissionMode {
  switch (raw) {
    case "accept_edits":
    case "acceptEdits":
    case "accept-edits":
      return "accept_edits";
    case "yolo":
    case "bypass":
    case "bypassPermissions":
      return "yolo";
    default:
      return "default";
  }
}
