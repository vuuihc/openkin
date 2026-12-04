import { isPhoneTabPath, listParentState, registerListEntry } from "./phoneNavigation";
import { parseWorkspaceLink, patchWorkspaceLink } from "./workspaceDeepLink";

const PHONE_QUERY = "(min-width: 768px)";
/** The one route a files-panel address hangs off. */
const TASK_PATH = /^\/tasks\/[^/]+\/?$/;

function wasIndex(state: unknown): number {
  const idx = (state as { idx?: unknown } | null)?.idx;
  return typeof idx === "number" && Number.isFinite(idx) ? idx : 0;
}

function workspaceTrail(pathname: string, search: string): string[] | null {
  if (!TASK_PATH.test(pathname)) return null;
  const link = parseWorkspaceLink(search);
  // A lone `file` with no `panel` names no panel; it is a stale leftover.
  if (!link?.explicit) return null;
  const conversation = `${pathname}${patchWorkspaceLink(search, null)}`;
  if (link.panel === "pr") return [conversation];
  if (!link.file) return [conversation];
  const list = `${pathname}${patchWorkspaceLink(search, { panel: "files", file: null })}`;
  return [conversation, list];
}

/** Returns whether a parent entry was synthesized. */
export function synthesizePhoneParent(win: Window = window): boolean {
  if (!win.matchMedia || win.matchMedia(PHONE_QUERY).matches) return false;
  if (wasIndex(win.history.state) !== 0) return false;

  const here = win.location.pathname + win.location.search + win.location.hash;
  if (here === "/" || isPhoneTabPath(here)) return false;

  const state = (win.history.state ?? {}) as Record<string, unknown>;
  const usr = typeof state.usr === "object" && state.usr !== null ? state.usr : undefined;
  const trail = workspaceTrail(win.location.pathname, win.location.search) ?? [];
  const token = registerListEntry("/sessions", 0);
  win.history.replaceState({ ...state, idx: 0 }, "", "/sessions");

  const seed = Math.random().toString(36).slice(2);
  trail.forEach((url, i) => {
    win.history.pushState(
      {
        ...state,
        idx: i + 1,
        key: `kin-deep-${seed}-${i + 1}`,
        usr: i === 0 ? listParentState(token, usr, 0) : usr,
      },
      "",
      url,
    );
  });
  win.history.pushState(
    {
      ...state,
      idx: trail.length + 1,
      key: trail.length === 0 ? `kin-deep-${seed}` : `kin-deep-${seed}-${trail.length + 1}`,
      usr: trail.length === 0 ? listParentState(token, usr, 0) : usr,
    },
    "",
    here,
  );
  return true;
}
