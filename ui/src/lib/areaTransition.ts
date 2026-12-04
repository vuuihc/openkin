import { resolveAreaRoute, type AreaRouteName, type LocationLike } from "./areaNavigation";

export type TransitionKind = "none" | "area" | "push" | "pop" | "swap";

export type TransitionMotion = "none" | "fade" | "area" | "push" | "pop";

export const ROUTE_DEPTH: Record<AreaRouteName, 0 | 1> = {
  "conversations.collection": 0,
  "conversations.new": 0,
  "conversations.inbox": 0,
  "conversations.approvals": 0,
  "conversations.task": 1,
  "conversations.agentSession": 1,
  "conversations.projectCover": 1,
  "routines.root": 0,
  "routines.machineTask": 1,
  "settings.root": 0,
  "settings.section": 0,
  "settings.operations": 0,
};

export function routeTransition(from: LocationLike, to: LocationLike): TransitionKind {
  const before = resolveAreaRoute(from);
  const after = resolveAreaRoute(to);
  if (!before || !after) return "none";
  if (before.name === after.name && before.id === after.id) return "none";
  if (before.area !== after.area) return "area";

  const fromDepth = ROUTE_DEPTH[before.name];
  const toDepth = ROUTE_DEPTH[after.name];
  if (fromDepth === toDepth) return toDepth === 1 ? "swap" : "none";
  return toDepth > fromDepth ? "push" : "pop";
}

export function transitionMotion(kind: TransitionKind, reducedMotion: boolean): TransitionMotion {
  if (kind === "none" || kind === "swap") return "none";
  return reducedMotion ? "fade" : kind;
}
