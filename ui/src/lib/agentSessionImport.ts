import type { AgentSessionImportResult } from "../api/client";
import type { Machine } from "./devices";

/** One machine to ask, and what to call it when it does not answer. */
export type AgentSessionImportTarget = {
  /** The API's name for the machine. Empty means the daemon serving this console. */
  deviceId: string;
  label: string;
};

export function importTargets(
  machines: readonly Machine[],
  thisMachineLabel: string,
): AgentSessionImportTarget[] {
  const targets: AgentSessionImportTarget[] = [{ deviceId: "", label: thisMachineLabel }];
  for (const machine of machines) {
    if (machine.isSelf) continue;
    targets.push({ deviceId: machine.id, label: machine.label });
  }
  return targets;
}

export function importTargetsFor(
  agents: readonly string[] | undefined,
  machines: readonly Machine[],
  thisMachineLabel: string,
): AgentSessionImportTarget[] {
  const named = (agents ?? []).filter((id) => id.trim() !== "");
  return named.length > 0
    ? [{ deviceId: "", label: thisMachineLabel }]
    : importTargets(machines, thisMachineLabel);
}

/** The translator, as the console hands it out. */
export type ImportToastTranslator = (
  path: string,
  params?: Record<string, string | number>,
) => string;

export function importToast(
  result: AgentSessionImportResult,
  tr: ImportToastTranslator,
): { message: string; kind: "info" | "error" } {
  const failures = Object.keys(result.errors ?? {}).length;
  const truncated = result.truncated ? ` ${tr("settings.localAgents.importTruncated")}` : "";
  if (failures === 0) {
    return {
      message: tr("settings.localAgents.imported", { imported: result.imported }) + truncated,
      kind: "info",
    };
  }
  const source = firstFailedSource(result);
  const reason = firstFailedReason(result);
  const message =
    failures === 1 && reason
      ? tr("settings.localAgents.importPartialSource", {
          imported: result.imported,
          source,
          reason,
        })
      : tr("settings.localAgents.importPartialSources", {
          imported: result.imported,
          errors: failures,
          source,
        });
  return { message: message + truncated, kind: "error" };
}

export type AgentSessionImportAttempt = {
  label: string;
  result?: AgentSessionImportResult;
  error?: unknown;
};

export function mergeAgentSessionImports(
  attempts: readonly AgentSessionImportAttempt[],
): AgentSessionImportResult {
  const merged: AgentSessionImportResult = { imported: 0, providers: {}, errors: {} };
  for (const attempt of attempts) {
    if (attempt.result) {
      merged.imported += attempt.result.imported;
      merged.truncated = Boolean(merged.truncated || attempt.result.truncated);
      for (const [provider, count] of Object.entries(attempt.result.providers ?? {})) {
        merged.providers[provider] = (merged.providers[provider] ?? 0) + count;
      }
      for (const [key, reason] of Object.entries(attempt.result.errors ?? {})) {
        merged.errors![`${attempt.label}: ${key}`] = reason;
      }
      continue;
    }
    if (attempt.error !== undefined) {
      merged.errors![attempt.label] = describeImportFailure(attempt.error);
    }
  }
  if (Object.keys(merged.errors!).length === 0) delete merged.errors;
  return merged;
}

function describeImportFailure(error: unknown): string {
  if (error instanceof Error) return error.message;
  return String(error);
}

export function firstFailedSource(result: AgentSessionImportResult): string {
  const keys = Object.keys(result.errors ?? {});
  return keys.length > 0 ? keys[0] : "";
}

export function firstFailedReason(result: AgentSessionImportResult): string {
  const source = firstFailedSource(result);
  return source ? (result.errors?.[source] ?? "") : "";
}
