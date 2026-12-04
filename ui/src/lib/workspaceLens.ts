
export const WORKSPACE_LENSES = ["changes", "files"] as const;

export type WorkspaceLens = (typeof WORKSPACE_LENSES)[number];

export type LensPick = { taskId: string; view: string; lens: WorkspaceLens } | null;

export function derivedLens(hasChanges: boolean): WorkspaceLens {
  return hasChanges ? "changes" : "files";
}

export function lensForPick(
  pick: LensPick,
  taskId: string,
  view: string,
  hasChanges: boolean,
): WorkspaceLens {
  if (pick && pick.taskId === taskId && pick.view === view) return pick.lens;
  return derivedLens(hasChanges);
}
