import { type AgentSession, type Project, type Task } from "../api/client";
import { displayAgentSessionTitle } from "./agentSessionTitle";
import { taskActivityAt, type PhoneSessionRow } from "./phoneSessionBuckets";
import { taskDisplayTitle } from "./taskTitle";
import { getLocalTaskTitles } from "./taskTitles";

export type ProjectChatRow = PhoneSessionRow;

export function projectRoots(project: Pick<Project, "roots"> | null): string[] {
  return (project?.roots ?? []).map((root) => root.trim()).filter(Boolean);
}

export type ProjectNewChatTarget =
  { kind: "cwd"; href: string } | { kind: "picker"; href: string } | { kind: "no-root" };

export function projectNewChatTarget(project: Pick<Project, "roots"> | null): ProjectNewChatTarget {
  const roots = projectRoots(project);
  if (roots.length === 0) return { kind: "no-root" };
  if (roots.length > 1) return { kind: "picker", href: "/new" };
  return { kind: "cwd", href: `/new?cwd=${encodeURIComponent(roots[0])}` };
}

export function projectChatRows(
  tasks: readonly Task[],
  sessions: readonly AgentSession[],
  copy: { untitled: string },
  selfDeviceId: string,
  limit = 100,
  localTitles: Record<string, string> = getLocalTaskTitles(),
): ProjectChatRow[] {
  const rows = new Map<string, ProjectChatRow>();

  for (const task of tasks) {
    const device = (task.executing_device_id ?? "").trim();
    rows.set(`task:${task.id}`, {
      key: task.id,
      at: taskActivityAt(task),
      title: taskDisplayTitle(task, localTitles) || copy.untitled,
      agentId: task.agent || "kin",
      status: task.status,
      remote: Boolean(device) && device !== selfDeviceId,
      task,
    });
  }

  for (const session of sessions) {
    const device = (session.device_id ?? "").trim();
    rows.set(`session:${session.id}`, {
      key: session.id,
      at: session.updated_at ?? 0,
      title: displayAgentSessionTitle(session, copy.untitled),
      agentId: session.agent_id,
      remote: Boolean(device) && device !== selfDeviceId,
      session,
    });
  }

  return [...rows.values()]
    .sort((a, b) => b.at - a.at || a.key.localeCompare(b.key))
    .slice(0, Math.max(0, limit));
}

/** The two feeds the project screen merges, as callables so the loader is testable. */
export interface ProjectChatsFeed {
  tasks: () => Promise<readonly Task[]>;
  sessions: (root: string) => Promise<readonly AgentSession[]>;
}

export interface ProjectChatsOutcome {
  /** Which project these rows answer for; the screen drops them when it moves. */
  projectId: string;
  rows: ProjectChatRow[];
  lastImportAt: number | null;
  /** At least one root failed, so the list is real but may be missing sessions. */
  partial: boolean;
  /** The task read failed; there is no list to show. */
  error: string | null;
}

/** The newest `first_seen_at` across the imported sessions, or null. */
export function latestImportAt(sessions: readonly AgentSession[]): number | null {
  let latest: number | null = null;
  for (const session of sessions) {
    const at = session.first_seen_at ?? 0;
    if (at > 0 && (latest === null || at > latest)) latest = at;
  }
  return latest;
}

export async function loadProjectChats(args: {
  projectId: string;
  roots: readonly string[];
  feed: ProjectChatsFeed;
  copy: { untitled: string; loadFailed: string };
  selfDeviceId: string;
  limit?: number;
  /** The local rename map; omitted, the rows read the store when they are built. */
  localTitles?: Record<string, string>;
  isCurrent?: () => boolean;
}): Promise<ProjectChatsOutcome | null> {
  const current = () => (args.isCurrent ? args.isCurrent() : true);
  let tasks: readonly Task[];
  try {
    tasks = await args.feed.tasks();
  } catch (e) {
    if (!current()) return null;
    return {
      projectId: args.projectId,
      rows: [],
      lastImportAt: null,
      partial: false,
      error: e instanceof Error && e.message ? e.message : args.copy.loadFailed,
    };
  }
  if (!current()) return null;
  const settled = await Promise.allSettled(args.roots.map((root) => args.feed.sessions(root)));
  if (!current()) return null;
  const sessions = settled.flatMap((result) => (result.status === "fulfilled" ? result.value : []));
  try {
    return {
      projectId: args.projectId,
      rows: projectChatRows(
        tasks,
        sessions,
        args.copy,
        args.selfDeviceId,
        args.limit,
        args.localTitles,
      ),
      lastImportAt: latestImportAt(sessions),
      partial: settled.some((result) => result.status === "rejected"),
      error: null,
    };
  } catch {
    return {
      projectId: args.projectId,
      rows: [],
      lastImportAt: null,
      partial: false,
      error: args.copy.loadFailed,
    };
  }
}
