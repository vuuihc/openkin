import { areaById, type AreaId } from "./areas";

export { areaById };
export type { AreaId };

/** The part of `Location` this contract reads. Hash is not an input. */
export type LocationLike = {
  pathname: string;
  search: string;
};

export const SETTINGS_TAB_IDS = [
  "general",
  "agents",
  "providers",
  "advanced",
  "operations",
] as const;

export type SettingsTabId = (typeof SETTINGS_TAB_IDS)[number];

export type AreaRouteName =
  | "conversations.collection"
  | "conversations.new"
  | "conversations.inbox"
  | "conversations.approvals"
  | "conversations.task"
  | "conversations.agentSession"
  | "conversations.projectCover"
  | "routines.root"
  | "routines.machineTask"
  | "settings.root"
  | "settings.section"
  | "settings.operations";

export type AreaRoute = {
  area: AreaId;
  name: AreaRouteName;
  /** Decoded dynamic segment: a task, session or project id. */
  id: string | null;
  device: string | null;
  /** Decoded `?focus=` on the routes that own one (inbox, approvals, task). */
  focus: string | null;
  /** Decoded `?cwd=` of the draft route. */
  cwd: string | null;
  /** The normalized settings tab; null outside settings. */
  tab: SettingsTabId | null;
  root: boolean;
};

export function normalizeSettingsTab(value: string | null | undefined): SettingsTabId {
  return (SETTINGS_TAB_IDS as readonly string[]).includes(value ?? "")
    ? (value as SettingsTabId)
    : "general";
}

/** `URLSearchParams` without a trailing hash being folded into the last value. */
function searchParams(search: string): URLSearchParams {
  return new URLSearchParams(search.split("#", 1)[0]);
}

function pathSegments(pathname: string): string[] | null {
  const path = pathname.split("#", 1)[0].split("?", 1)[0];
  if (!path.startsWith("/")) return null;
  if (path === "/") return [];
  const segments = path.slice(1).split("/");
  if (segments.length > 1 && segments[segments.length - 1] === "") segments.pop();
  return segments.some((segment) => segment === "") ? null : segments;
}

function decodeSegment(raw: string): string | null {
  try {
    const value = decodeURIComponent(raw);
    return value === "" ? null : value;
  } catch {
    return null;
  }
}

function base(area: AreaId, name: AreaRouteName): AreaRoute {
  return {
    area,
    name,
    id: null,
    device: null,
    focus: null,
    cwd: null,
    tab: null,
    root: false,
  };
}

function machineTaskParent(location: LocationLike): string | null {
  const segments = pathSegments(location.pathname);
  if (!segments || segments.length !== 4) return null;
  const device = decodeSegment(segments[1]);
  if (!device) return null;
  const params = new URLSearchParams();
  params.set("device", device);
  for (const [key, value] of searchParams(location.search)) {
    if (key === "device" || key === "focus") continue;
    params.append(key, value);
  }
  return `/routines?${params.toString()}`;
}

const SINGLE_SEGMENT_BUILDERS: Record<
  string,
  (params: URLSearchParams, focus: string | null) => AreaRoute
> = {
  sessions: () => ({ ...base("conversations", "conversations.collection"), root: true }),
  projects: () => ({ ...base("conversations", "conversations.collection"), root: true }),
  new: (params) => ({ ...base("conversations", "conversations.new"), cwd: params.get("cwd") || null }),
  inbox: (_, focus) => ({ ...base("conversations", "conversations.inbox"), focus }),
  approvals: (_, focus) => ({ ...base("conversations", "conversations.approvals"), focus }),
  routines: (params) => ({
    ...base("routines", "routines.root"),
    root: true,
    device: params.get("device") || null,
  }),
  settings: (params) => {
    const tab = normalizeSettingsTab(params.get("tab"));
    return {
      ...base("settings", tab === "general" ? "settings.root" : "settings.section"),
      root: tab === "general",
      tab,
    };
  },
  agents: () => ({ ...base("settings", "settings.operations"), tab: "operations" }),
  usage: () => ({ ...base("settings", "settings.operations"), tab: "operations" }),
};

const TWO_SEGMENT_NAME: Record<string, AreaRouteName> = {
  tasks: "conversations.task",
  "agent-sessions": "conversations.agentSession",
  projects: "conversations.projectCover",
};

/** Resolve a URL to its area, or `null` when no area owns it. */
export function resolveAreaRoute(location: LocationLike): AreaRoute | null {
  const segments = pathSegments(location.pathname);
  if (!segments) return null;
  const params = searchParams(location.search);
  const focus = params.get("focus") || null;

  if (segments.length === 0) {
    return { ...base("conversations", "conversations.collection"), root: true };
  }
  if (segments.length === 1) {
    return SINGLE_SEGMENT_BUILDERS[segments[0]]?.(params, focus) ?? null;
  }
  if (segments.length === 2) {
    const [head, segment] = segments;
    const id = decodeSegment(segment);
    const name = TWO_SEGMENT_NAME[head];
    if (!id || !name) return null;
    return head === "tasks"
      ? { ...base("conversations", name), id, device: params.get("device") || null, focus }
      : { ...base("conversations", name), id };
  }
  if (segments.length === 4 && segments[0] === "machines" && segments[2] === "tasks") {
    const device = decodeSegment(segments[1]);
    const id = decodeSegment(segments[3]);
    if (!device || !id) return null;
    return { ...base("routines", "routines.machineTask"), id, device };
  }
  return null;
}

/** The area that owns a URL, or `null` for anything unknown or malformed. */
export function resolveArea(location: LocationLike): AreaId | null {
  return resolveAreaRoute(location)?.area ?? null;
}

const COLD_PARENT_ROUTE: Partial<Record<AreaRouteName, string>> = {
  "conversations.new": "/sessions",
  "conversations.task": "/sessions",
  "conversations.agentSession": "/sessions",
  "conversations.projectCover": "/sessions",
  "settings.section": "/settings",
  "settings.operations": "/settings?tab=operations",
};

export function coldStartPhoneParent(location: LocationLike): string | null {
  const resolved = resolveAreaRoute(location);
  if (!resolved || resolved.root) return null;
  if (resolved.name === "conversations.inbox" || resolved.name === "conversations.approvals") {
    return resolved.focus ? `/sessions?focus=${encodeURIComponent(resolved.focus)}` : "/sessions";
  }
  if (resolved.name === "routines.machineTask") return machineTaskParent(location);
  return COLD_PARENT_ROUTE[resolved.name] ?? null;
}

export function showsAreaTabs(location: LocationLike): boolean {
  return resolveAreaRoute(location)?.root === true;
}
