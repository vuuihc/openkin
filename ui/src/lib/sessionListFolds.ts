
export type SessionListFoldCandidate = {
  /** The key `sessionFolds.ts` stores this group's fold under. */
  stateKey: string;
  /** The synthetic imported group, which is folded by default. */
  imported: boolean;
  pinned?: boolean;
  /** The newest row in the group; 0 for a heading with no conversations yet. */
  lastActivityAt: number;
};

export function resolveSessionListFolds(
  candidates: readonly SessionListFoldCandidate[],
  stored: Readonly<Record<string, boolean>>,
): Record<string, boolean> {
  const newest = candidates
    .filter((candidate) => !candidate.imported && !candidate.pinned && candidate.lastActivityAt > 0)
    .sort(
      (a, b) =>
        b.lastActivityAt - a.lastActivityAt ||
        (a.stateKey < b.stateKey ? -1 : a.stateKey > b.stateKey ? 1 : 0),
    )[0];

  const remembersProjects = candidates.some(
    (candidate) =>
      !candidate.imported && Object.prototype.hasOwnProperty.call(stored, candidate.stateKey),
  );

  const resolved: Record<string, boolean> = {};
  for (const candidate of candidates) {
    if (Object.prototype.hasOwnProperty.call(stored, candidate.stateKey)) {
      resolved[candidate.stateKey] = stored[candidate.stateKey];
      continue;
    }
    resolved[candidate.stateKey] = candidate.imported
      ? false
      : !remembersProjects && candidate.stateKey === newest?.stateKey;
  }
  return resolved;
}
