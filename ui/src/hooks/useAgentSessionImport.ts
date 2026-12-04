import { useCallback, useSyncExternalStore } from "react";
import { importAgentSessions, type AgentSessionImportResult } from "../api/client";
import { useT } from "../i18n/react";
import {
  importTargetsFor,
  mergeAgentSessionImports,
  type AgentSessionImportAttempt,
} from "../lib/agentSessionImport";
import { refreshMachines } from "./useMachines";

export function useAgentSessionImport(): {
  /** True while an import is in flight, for disabling the control that started it. */
  importing: boolean;
  importEveryMachine: (agents?: string[]) => Promise<AgentSessionImportResult>;
} {
  const tr = useT();
  const busy = useSyncExternalStore(subscribeToImports, importsInFlight, importsInFlight);

  const importEveryMachine = useCallback(
    async (agents?: string[]): Promise<AgentSessionImportResult> => {
      beginImport();
      try {
        const machines = await refreshMachines();
        const attempts: AgentSessionImportAttempt[] = [];
        for (const target of importTargetsFor(agents, machines, tr("machine.thisMachine"))) {
          try {
            attempts.push({
              label: target.label,
              result: await importAgentSessions(agents, target.deviceId),
            });
          } catch (error) {
            attempts.push({ label: target.label, error });
          }
        }
        return mergeAgentSessionImports(attempts);
      } finally {
        endImport();
      }
    },
    [tr],
  );

  return { importing: busy, importEveryMachine };
}

let imports = 0;
const importListeners = new Set<() => void>();

function emitImports(): void {
  for (const listener of importListeners) listener();
}

function beginImport(): void {
  imports += 1;
  emitImports();
}

function endImport(): void {
  imports -= 1;
  emitImports();
}

function subscribeToImports(listener: () => void): () => void {
  importListeners.add(listener);
  return () => {
    importListeners.delete(listener);
  };
}

export function importsInFlight(): boolean {
  return imports > 0;
}
