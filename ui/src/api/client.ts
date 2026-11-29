import { gateFor } from "../lib/accountGate";
import { machineRef } from "../lib/devices";
import { formatSeconds } from "../lib/duration";
import { useAppStore } from "../store/appStore";
import { t } from "../i18n";
import {
  parseWSMessage,
  type ApprovalDecisionRequest,
  type A2ATask,
  type Approval,
  type CreateTaskRequest,
  type EvalCompareRequest,
  type EvalResult,
  type EvalRun,
  type EvalRunRequest,
  type FollowUpRequest,
  type ReplayRequest,
  type Task,
  type TaskEvent,
  type TaskPullRequestSnapshot,
  type PublishReport,
  type QueuedPrompt,
  type UserQuestion,
  type UserQuestionOption,
  type UserQuestionPayload,
  type WSMessage,
} from "./contract";

export type {
  Approval,
  Task,
  TaskEvent,
  QueuedPrompt,
  UserQuestion,
  UserQuestionOption,
  UserQuestionPayload,
  UserQuestionResponse,
  WSMessage,
  A2ATask,
  EvalRun,
  EvalResult,
  EvalRunRequest,
  EvalCompareRequest,
  ReplayRequest,
  PullRequestObservation,
  GHStatus,
  TaskPullRequestSnapshot,
  PublishReport,
} from "./contract";

const TOKEN_KEY = "kin_token";
const RELAY_ROOM_KEY = "kin_relay_room";
const RELAY_KEY_KEY = "kin_relay_key";

/** Read token from localStorage (set via ?token= capture). */
export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setToken(token: string): void {
  localStorage.setItem(TOKEN_KEY, token);
}

export function clearToken(): void {
  try {
    localStorage.removeItem(TOKEN_KEY);
  } catch {
    // ignore
  }
}

/**
 * Whether this session can call the API at all.
 *
 * A standalone daemon authenticates with a stored device token. A Hub signs the
 * browser in with an HttpOnly cookie and there is no token to find, so a guard
 * written as `if (!getToken()) return;` would silently never load anything
 * there. Anything asking "may I fetch yet" wants this instead.
 */
export function isAuthenticated(): boolean {
  return !!getToken() || useAppStore.getState().account.authenticated;
}

/**
 * Drop this console's copy of the relay Worker's credential cookie.
 *
 * The Worker hands the browser a cookie when it opens a relay link, because a
 * query string does not survive a document boundary — reloads, a PWA launch and
 * every lazily imported asset arrive without one. That cookie is a second copy
 * of the same secret, so forgetting the stored copy forgets this one in the same
 * gesture.
 *
 * Scoped to the origin this console is running on, which is the whole of what a
 * page can do: a phone whose console is served from the relay origin keeps its
 * copy, exactly as it keeps the localStorage copy this runs beside. Disconnecting
 * from the desktop is a desktop gesture; reaching the phone means rotating the
 * room key.
 */
function clearRelayCookie(): void {
  try {
    document.cookie = "kin_relay=; Path=/; Max-Age=0; Secure; SameSite=Lax";
  } catch {
    // ignore
  }
}

/** Adopt a master Relay URL emitted by the authenticated Settings API. */
export function adoptRelayURL(raw: string): void {
  const value = raw.trim();
  if (!value) {
    try {
      localStorage.removeItem(RELAY_ROOM_KEY);
      localStorage.removeItem(RELAY_KEY_KEY);
    } catch {
      // ignore
    }
    clearRelayCookie();
    return;
  }
  const parsed = new URL(value, window.location.href);
  const token = parsed.searchParams.get("token");
  const room = parsed.searchParams.get("room");
  const key = parsed.searchParams.get("key");
  if (token) setToken(token);
  if (room) localStorage.setItem(RELAY_ROOM_KEY, room);
  if (key) localStorage.setItem(RELAY_KEY_KEY, key);
}

function getRelayValue(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function withRelayCredentials(path: string): string {
  const room = getRelayValue(RELAY_ROOM_KEY);
  const key = getRelayValue(RELAY_KEY_KEY);
  if (!room && !key) return path;
  const [base, hash = ""] = path.split("#", 2);
  const [pathname, query = ""] = base.split("?", 2);
  const params = new URLSearchParams(query);
  if (room && !params.has("room")) params.set("room", room);
  if (key && !params.has("key")) params.set("key", key);
  const qs = params.toString();
  return `${pathname}${qs ? `?${qs}` : ""}${hash ? `#${hash}` : ""}`;
}

/**
 * Spec §6: accept ?token= for QR links, move to localStorage, strip from URL.
 */
export function captureTokenFromURL(): void {
  const params = new URLSearchParams(window.location.search);
  const token = params.get("token");
  const room = params.get("room");
  const key = params.get("key");
  if (token) {
    setToken(token);
    params.delete("token");
  }
  if (room) {
    localStorage.setItem(RELAY_ROOM_KEY, room);
    params.delete("room");
  }
  if (key) {
    localStorage.setItem(RELAY_KEY_KEY, key);
    params.delete("key");
  }
  if (!token && !room && !key) return;
  const qs = params.toString();
  const next = window.location.pathname + (qs ? `?${qs}` : "") + window.location.hash;
  window.history.replaceState({}, "", next);
}

/** Exchange the one-time token embedded in daemon QR links before API use. */
export async function bootstrapTokenFromURL(): Promise<void> {
  const params = new URLSearchParams(window.location.search);
  const secret = params.get("token");
  const pairing = params.get("pairing") === "1";
  const room = params.get("room");
  const key = params.get("key");
  if (!secret || !pairing) {
    captureTokenFromURL();
    return;
  }

  if (room) localStorage.setItem(RELAY_ROOM_KEY, room);
  if (key) localStorage.setItem(RELAY_KEY_KEY, key);

  const endpoint = new URL(window.location.href);
  endpoint.pathname = "/api/pairing/exchange";
  endpoint.search = "";
  const relayParams = new URLSearchParams();
  if (room) relayParams.set("room", room);
  if (key) relayParams.set("key", key);
  endpoint.search = relayParams.toString();

  let token: string | null = null;
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ secret }),
    });
    if (response.ok) {
      const body: unknown = await response.json();
      if (body && typeof body === "object" && "token" in body && typeof body.token === "string") {
        token = body.token;
      }
    }
  } catch {
    // The connect screen remains available when the daemon cannot be reached.
  }

  if (!token) {
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          "X-Kin-Pairing-Recovery": "1",
        },
        body: JSON.stringify({ secret }),
      });
      if (response.ok) {
        const body: unknown = await response.json();
        if (body && typeof body === "object" && "token" in body && typeof body.token === "string") {
          setToken(body.token);
          params.delete("token");
          params.delete("pairing");
          params.delete("room");
          params.delete("key");
          const qs = params.toString();
          const next = window.location.pathname + (qs ? `?${qs}` : "") + window.location.hash;
          window.history.replaceState({}, "", next);
          return;
        }
      }
    } catch {
      // Keep the pairing URL intact so the user can retry later.
    }
    clearToken();
    return;
  }
  setToken(token);
  params.delete("token");
  params.delete("pairing");
  params.delete("room");
  params.delete("key");
  const qs = params.toString();
  const next = window.location.pathname + (qs ? `?${qs}` : "") + window.location.hash;
  window.history.replaceState({}, "", next);
}

export class ApiError extends Error {
  status: number;
  body?: unknown;
  constructor(status: number, message: string, body?: unknown) {
    super(message);
    this.status = status;
    this.body = body;
  }
}

function notifyUnauthorized(): void {
  const { account, requireToken, requireAccount } = useAppStore.getState();
  // A Hub signs the browser in with a cookie. Losing it means the sign-in
  // expired, which is an account problem, not a token problem.
  if (account.enabled) {
    requireAccount(gateFor(account) === "claim" ? "claim" : "login");
    return;
  }
  // Funnel every API-layer 401 into the global connect screen.
  requireToken("unauthorized");
}

export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  const token = getToken();
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  if (!headers.has("Accept")) {
    headers.set("Accept", "application/json");
  }

  // The Hub authenticates the browser with an HttpOnly session cookie, so
  // requests have to opt into sending credentials. Same-origin keeps that from
  // leaking to a relay host reached through withRelayCredentials.
  const res = await fetch(withRelayCredentials(path), {
    credentials: "same-origin",
    ...init,
    headers,
  });
  if (!res.ok) {
    throw await apiErrorFromResponse(res);
  }
  if (res.status === 204) {
    return undefined as T;
  }
  return (await res.json()) as T;
}

/**
 * Turns a non-2xx response into the error both fetch helpers throw.
 *
 * A route answers refusals with `{"error": "..."}`; the message is lifted out
 * so callers have something to show without parsing the body again.
 */
async function apiErrorFromResponse(res: Response): Promise<ApiError> {
  if (res.status === 401) {
    notifyUnauthorized();
  }
  const text = await res.text().catch(() => "");
  let body: unknown = undefined;
  let message = text || res.statusText;
  if (text) {
    try {
      body = JSON.parse(text);
      if (
        body &&
        typeof body === "object" &&
        "error" in body &&
        typeof (body as { error: unknown }).error === "string"
      ) {
        message = (body as { error: string }).error;
      }
    } catch {
      /* plain text */
    }
  }
  return new ApiError(res.status, message, body);
}

/**
 * A byte read that passed its caller's deadline. Distinct from an ApiError:
 * no server answered, and the route's own refusal is not the reason.
 */
export class FileBytesTimeoutError extends Error {
  constructor(message = "file read timed out") {
    super(message);
    this.name = "FileBytesTimeoutError";
  }
}

/**
 * Fetches a route's bytes — a preview image, a file download.
 *
 * This returns the bytes or throws the daemon's own ApiError, which is what a
 * viewer needs to tell the person what happened. The body is bounded by the
 * route; `timeoutMs` is a separate, optional bound on the wait.
 */
export async function fetchFileBytes(
  path: string,
  options: { timeoutMs?: number } = {},
): Promise<Blob> {
  const headers = new Headers();
  const token = getToken();
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  const controller = options.timeoutMs === undefined ? null : new AbortController();
  const timer =
    controller === null ? null : setTimeout(() => controller.abort(), options.timeoutMs);
  try {
    const res = await fetch(withRelayCredentials(path), {
      credentials: "same-origin",
      headers,
      ...(controller === null ? {} : { signal: controller.signal }),
    });
    if (!res.ok) {
      throw await apiErrorFromResponse(res);
    }
    // A proxy, a Hub sign-in page or an older daemon can answer 200 with a page
    // or a JSON envelope. Saving that under the file's name is the bug this
    // route exists to avoid, so it is refused here even though the daemon on the
    // other side of this call always answers with bytes. The daemon never serves
    // a text type on this route, so matching all of text/* costs nothing.
    const type = res.headers.get("Content-Type") ?? "";
    if (/^(?:text\/|application\/(?:json|problem\+json))/i.test(type)) {
      throw new ApiError(res.status, t("api.notAFile"));
    }
    return await res.blob();
  } catch (err) {
    // An abort can land while the body is read, so report it here.
    if (controller?.signal.aborted) throw new FileBytesTimeoutError();
    throw err;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

/** Payload for event type "limit_hit" (provider rate limit / quota). */
export type TaskLimitWait = {
  task_id: string;
  event_epoch: number;
  user_seq: number;
  agent?: string;
  provider?: string;
  window?: string;
  reset_at?: number;
  state: "waiting" | "probing" | "retrying" | "completed" | "canceled" | "blocked" | string;
  attempts: number;
  next_probe_at: number;
  first_wait_at: number;
  last_probe_at?: number | null;
  last_error?: string;
  claimed_at?: number | null;
  updated_at: number;
};

export type LimitHit = {
  kind?: string;
  message?: string;
  agent?: string;
  provider?: string;
  reset_at?: number;
  window?: string;
  status?: "open" | "waiting" | "continued" | "switched" | "dismissed" | string;
  source?: string;
  to_agent?: string;
  replaces_seq?: number;
};

export type WorkerStep = {
  task_id: string;
  execution_id: string;
  step_index: number;
  role: string;
  depends_on?: number[];
  agent: string;
  provider?: string;
  model?: string;
  access: "read" | "write" | string;
  status: string;
  attempt: number;
  execution_ref?: string;
  result_summary?: string;
  error?: string;
  created_at: number;
  updated_at: number;
};

export type WorkerStepsResponse = {
  steps: WorkerStep[];
};

export type CreateTaskBody = CreateTaskRequest;

export type AgentModelOption = {
  id: string;
  label?: string;
  tier?: string;
};

export type AgentInfo = {
  id: string;
  name: string;
  kind?: string;
  capabilities?: string[];
  binary?: string;
  installed: boolean;
  available: boolean;
  default: boolean;
  reason?: string;
  /** Official install/homepage URL when the agent is not installed locally. */
  install_url?: string;
  /** Locally configured/discovered choices or stable CLI aliases. */
  models?: AgentModelOption[];
  model_list_source: "configured" | "discovered" | "recommended" | "none";
  model_list_status: "available" | "default_only" | "unavailable";
  /**
   * The permission ladder this agent actually has, which is not the same for
   * every agent. Absent when the source could not say — an older daemon, or a
   * remote node that predates the field — and the picker then falls back to
   * the graded default.
   */
  permission_modes?: string[];
  /** Product family and transport, when the source knows them. */
  family?: string;
  transport?: "native" | "acp" | "cli";
};

export function listAgents(): Promise<AgentInfo[]> {
  return apiFetch<AgentInfo[]>("/api/agents");
}

/** One agent runtime on one machine, as that machine itself reported it. */
export type MachineAgentInfo = {
  id: string;
  name?: string;
  kind?: string;
  /** Product family (`claude`, `codex`, …) so variants can be grouped. */
  family?: string;
  /** How the machine drives it: `native`, `acp`, or `cli`. */
  transport?: string;
  installed: boolean;
  available: boolean;
  version?: string;
  reason?: string;
  default_model?: string;
  models?: string[];
  /** Modes this machine will actually run a dispatched turn in. */
  permission_modes?: string[];
  is_default?: boolean;
};

/** One machine work can be sent to, as the console sending it sees it. */
export type MachineInfo = {
  id: string;
  label?: string;
  reachability: string;
  agents: MachineAgentInfo[];
  /** Directories this machine said it works in. Paths, not secrets. */
  workspace_roots?: string[];
  /**
   * Absent from this route's answer: the server drops revoked machines instead
   * of reporting them. Declared because the picker still refuses one.
   */
  revoked_at?: number;
};

/**
 * The machines work can be sent to.
 *
 * This is the *machine* list, not the *device* management list at
 * `/api/devices`, and the difference is who may read it. Enrollment — which
 * hardware was paired, when it was last seen, revoking it — is the operator's.
 * Choosing where a piece of work runs is not: every console that arrives through
 * a pairing link is a device principal, because the pairing exchange mints a
 * device token, so a picker built on the operator-only list collapses to the one
 * machine serving the page — which is exactly the machine the person is already
 * on, and therefore no choice at all.
 *
 * The answer is already scoped: a machine that was revoked on this Hub is not in
 * it, because a machine that was taken off the Hub is not a place work can go.
 */
export function listMachines(): Promise<MachineInfo[]> {
  return apiFetch<MachineInfo[]>("/api/machines");
}

export type ServerVersion = {
  version?: string;
  desktop_id?: string;
  desktop_name?: string;
};

/**
 * Who the daemon serving this console is. Without it the console cannot tell
 * "run it here" from "send it to another machine" — and, later, cannot tell
 * whose filesystem a terminal is looking at.
 */
export function serverVersion(): Promise<ServerVersion> {
  return apiFetch<ServerVersion>("/api/version");
}

export type AgentProviderState =
  "not_detected" | "detected" | "available" | "unsupported" | "degraded" | "permission_required";

export type AgentProviderCapability = {
  capability: string;
  state: AgentProviderState;
  evidence?: string;
};

export type AgentProvider = {
  id: string;
  name: string;
  kind: string;
  state: AgentProviderState;
  installed: boolean;
  available: boolean;
  binary?: string;
  source?: string;
  reason?: string;
  evidence?: string[];
  capabilities?: AgentProviderCapability[];
  last_scanned_at: string;
};

export function listAgentProviders(): Promise<AgentProvider[]> {
  return apiFetch<AgentProvider[]>("/api/agent-providers");
}

/** Best-effort install/auth/version metadata from GET /api/agents/management. */
export type AgentManagement = {
  id: string;
  version?: string;
  auth_status: "signed_in" | "not_signed_in" | "unknown";
  auth_detail?: string;
  install_cmd?: string;
  update_cmd?: string;
};

export function listAgentManagement(refresh = false): Promise<AgentManagement[]> {
  const q = refresh ? "?refresh=1" : "";
  return apiFetch<AgentManagement[]>(`/api/agents/management${q}`);
}

/** One agent headless smoke outcome from POST /api/agents/smoke. */
export type AgentSmokeResult = {
  id: string;
  name?: string;
  skipped?: boolean;
  ok: boolean;
  installed: boolean;
  available: boolean;
  binary?: string;
  detail?: string;
  checked_at?: number;
};

/** Run headless smoke for installed Tier-2 generic CLI agents (empty ids = all installed). */
export function smokeAgents(ids?: string[]): Promise<{ results: AgentSmokeResult[] }> {
  return apiFetch<{ results: AgentSmokeResult[] }>("/api/agents/smoke", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(ids && ids.length ? { ids } : {}),
  });
}

export function listTasks(params?: {
  status?: string;
  limit?: number;
  before?: string;
  order?: "activity";
  /** Case-insensitive substring match (title/prompt/cwd/agent/id). */
  q?: string;
  /** Only runs spawned by this routine; "*" = every routine run. */
  routineId?: string;
  /** The archive view: what was put away, instead of what is still filed. */
  archived?: boolean;
}): Promise<Task[]> {
  const q = new URLSearchParams();
  if (params?.status) q.set("status", params.status);
  if (params?.limit) q.set("limit", String(params.limit));
  q.set("page", "1");
  if (params?.before) q.set("before", params.before);
  if (params?.order) q.set("order", params.order);
  if (params?.q?.trim()) q.set("q", params.q.trim());
  if (params?.routineId) q.set("routine_id", params.routineId);
  if (params?.archived) q.set("archived", "1");
  const qs = q.toString();
  return apiFetch<Task[]>(`/api/tasks${qs ? `?${qs}` : ""}`);
}

export function getTask(id: string): Promise<Task> {
  return apiFetch<Task>(`/api/tasks/${encodeURIComponent(id)}`);
}

/**
 * One run that lives on another machine, read where it lives.
 *
 * A routine run is a task in the store of the machine that ran it. The Routines
 * page lists those rows by relaying that machine's console, so the id in the
 * list does not exist in this Hub's task table — opening it has to ask the same
 * machine the list came from.
 */
export function getMachineTask(device: string, id: string): Promise<Task> {
  return apiFetch<Task>(
    `/api/machines/${encodeURIComponent(device)}/tasks/${encodeURIComponent(id)}`,
  );
}

/** One page of that machine's transcript, after `sinceSeq`. */
export function listMachineTaskEvents(
  device: string,
  id: string,
  sinceSeq = 0,
  limit = 50,
): Promise<TaskEvent[]> {
  const query = new URLSearchParams();
  if (sinceSeq > 0) query.set("since_seq", String(sinceSeq));
  if (limit > 0) query.set("limit", String(limit));
  const q = query.size > 0 ? `?${query.toString()}` : "";
  return apiFetch<TaskEvent[]>(
    `/api/machines/${encodeURIComponent(device)}/tasks/${encodeURIComponent(id)}/events${q}`,
  );
}

/**
 * One page of the global change feed.
 *
 * `sessions` are the tasks whose rows changed after the cursor, `deleted` the
 * ids of tasks that no longer exist. Both matter: a client cannot notice an
 * absent row by looking at the ones it got.
 */
export type SessionChangePage = {
  sessions: Task[];
  deleted: string[];
  next_cursor: number;
  has_more: boolean;
};

/** What changed after `updatedSince`, oldest change first. */
export function listSessions(params?: {
  updatedSince?: number;
  limit?: number;
}): Promise<SessionChangePage> {
  const q = new URLSearchParams();
  if (params?.updatedSince) q.set("updated_since", String(params.updatedSince));
  if (params?.limit) q.set("limit", String(params.limit));
  const qs = q.toString();
  return apiFetch<SessionChangePage>(`/api/sessions${qs ? `?${qs}` : ""}`);
}

/** Wait (bounded) for something to change, then return the same page shape. */
export function waitSessions(params?: {
  updatedSince?: number;
  timeoutSeconds?: number;
  signal?: AbortSignal;
}): Promise<SessionChangePage> {
  const q = new URLSearchParams();
  if (params?.updatedSince) q.set("updated_since", String(params.updatedSince));
  if (params?.timeoutSeconds) q.set("timeout", String(params.timeoutSeconds));
  const qs = q.toString();
  return apiFetch<SessionChangePage>(`/api/sessions/wait${qs ? `?${qs}` : ""}`, {
    signal: params?.signal,
  });
}

/** The current end of the feed. Read it before taking a snapshot. */
export function getSessionCursor(): Promise<number> {
  return apiFetch<{ cursor: number }>("/api/sessions/cursor").then((r) => r.cursor ?? 0);
}

export type TaskWorkspaceEntry = {
  name: string;
  path: string;
  type: "dir" | "file";
  size?: number;
};

export type TaskWorkspaceListResponse = {
  root: string;
  path: string;
  entries: TaskWorkspaceEntry[];
  truncated?: boolean;
};

export type TaskWorkspaceFileResponse = {
  root: string;
  path: string;
  size: number;
  truncated: boolean;
  content: string;
};

// ---- Workspace generations (ADR 0014) ----

export type WorkspaceGeneration = {
  id: string;
  task_id: string;
  generation: number;
  state: string;
  source_root: string;
  scope: string;
  target_branch?: string;
  base_oid?: string;
  review_base_oid?: string;
  final_head_oid?: string;
  final_tree_oid?: string;
  integrated_oid?: string;
  failure_reason?: string;
  created_at: number;
  updated_at: number;
  integrated_at?: number | null;
  released_at?: number | null;
};

export type WorkspaceTreeEntry = {
  name: string;
  type: "blob" | "tree";
  size?: number;
};

export type WorkspaceTreeResponse = {
  workspace_id?: string | null;
  generation?: number | null;
  view: "live" | "snapshot" | "source" | "base" | "final";
  path: string;
  entries: WorkspaceTreeEntry[];
  truncated?: boolean;
};

export type WorkspaceFileResponse = {
  workspace_id?: string | null;
  generation?: number | null;
  view: string;
  path: string;
  size: number;
  truncated?: boolean;
  content: string;
};

export type WorkspaceChange = {
  path: string;
  old_path?: string;
  status: "added" | "modified" | "deleted" | "renamed" | "binary";
  additions?: number;
  deletions?: number;
  binary?: boolean;
};

export type WorkspaceFilesResponse = {
  view: string;
  files: string[];
  /** More files matched than the answer carries; a longer query narrows it. */
  truncated?: boolean;
};

export type WorkspaceDiffResponse = {
  workspace_id?: string | null;
  generation?: number | null;
  view: string;
  changes: WorkspaceChange[];
  /**
   * The list is the beginning of a longer one. Only a machine answering about
   * its own filesystem sets this: it caps how much it will describe at once, and
   * a list that stopped without saying so would read as the whole truth.
   */
  truncated?: boolean;
};

export function listTaskWorkspaces(taskId: string): Promise<WorkspaceGeneration[]> {
  return apiFetch<WorkspaceGeneration[]>(`/api/tasks/${encodeURIComponent(taskId)}/workspaces`);
}

export function listWorkspaceTree(
  taskId: string,
  workspaceId: string,
  path?: string,
  side?: string,
): Promise<WorkspaceTreeResponse> {
  const q = new URLSearchParams();
  if (path && path !== ".") q.set("path", path);
  if (side) q.set("side", side);
  const qs = q.toString();
  return apiFetch<WorkspaceTreeResponse>(
    `/api/tasks/${encodeURIComponent(taskId)}/workspaces/${encodeURIComponent(workspaceId)}/tree${qs ? `?${qs}` : ""}`,
  );
}

export function readWorkspaceFile(
  taskId: string,
  workspaceId: string,
  path: string,
  side?: string,
): Promise<WorkspaceFileResponse> {
  const q = new URLSearchParams({ path });
  if (side) q.set("side", side);
  return apiFetch<WorkspaceFileResponse>(
    `/api/tasks/${encodeURIComponent(taskId)}/workspaces/${encodeURIComponent(workspaceId)}/file?${q.toString()}`,
  );
}

export function writeWorkspaceFile(
  taskId: string,
  workspaceId: string,
  path: string,
  content: string,
): Promise<WorkspaceFileResponse> {
  return apiFetch<WorkspaceFileResponse>(
    `/api/tasks/${encodeURIComponent(taskId)}/workspaces/${encodeURIComponent(workspaceId)}/file`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path, content }),
    },
  );
}

export function getWorkspaceDiff(
  taskId: string,
  workspaceId: string,
): Promise<WorkspaceDiffResponse> {
  return apiFetch<WorkspaceDiffResponse>(
    `/api/tasks/${encodeURIComponent(taskId)}/workspaces/${encodeURIComponent(workspaceId)}/diff`,
  );
}

export function listTaskSourceTree(taskId: string, path?: string): Promise<WorkspaceTreeResponse> {
  const q = new URLSearchParams();
  if (path && path !== ".") q.set("path", path);
  const qs = q.toString();
  return apiFetch<WorkspaceTreeResponse>(
    `/api/tasks/${encodeURIComponent(taskId)}/source/tree${qs ? `?${qs}` : ""}`,
  );
}

export function readTaskSourceFile(taskId: string, path: string): Promise<WorkspaceFileResponse> {
  const q = new URLSearchParams({ path });
  return apiFetch<WorkspaceFileResponse>(
    `/api/tasks/${encodeURIComponent(taskId)}/source/file?${q.toString()}`,
  );
}

/**
 * Which files in a task's workspace match a few characters, for the composer's
 * `@` menu.
 *
 * It is a search, not a listing: the daemon requires a query and bounds the
 * answer. A task that runs on another machine is answered by that machine,
 * because the checkout is there — the same rule as every other read of a task's
 * source.
 */
export function searchTaskSourceFiles(
  taskId: string,
  query: string,
): Promise<WorkspaceFilesResponse> {
  const q = new URLSearchParams({ q: query });
  return apiFetch<WorkspaceFilesResponse>(
    `/api/tasks/${encodeURIComponent(taskId)}/source/files?${q.toString()}`,
  );
}

/** One message from a session's transcript that matched a search. */
export type TranscriptHit = {
  task_id: string;
  task_title: string;
  seq: number;
  ts: number;
  role: string;
  snippet: string;
};

export type TranscriptSearchResponse = {
  matches: TranscriptHit[];
  truncated: boolean;
};

/**
 * Which messages in the library contain a few characters.
 *
 * The list search (`?q=` on `/api/tasks`) covers titles and prompts; this is
 * what was actually said in a conversation. The daemon decodes the message
 * payloads and answers with prose, so a row can be read rather than parsed.
 */
export function searchTranscript(query: string, limit = 8): Promise<TranscriptSearchResponse> {
  const q = new URLSearchParams({ q: query, limit: String(limit) });
  return apiFetch<TranscriptSearchResponse>(`/api/search/transcript?${q.toString()}`);
}

/**
 * What git in a task's checkout says is different from HEAD, uncommitted work
 * and untracked files included.
 *
 * The generation route above answers the same question for an isolated
 * workspace. This one is for a task whose files are a checkout: no base commit,
 * no generation, and — when the task runs on another machine — a `git status`
 * that machine has to run, because it is about that filesystem.
 */
export function getTaskSourceChanges(taskId: string): Promise<WorkspaceDiffResponse> {
  return apiFetch<WorkspaceDiffResponse>(`/api/tasks/${encodeURIComponent(taskId)}/source/changes`);
}

// ---- Legacy workspace routes (delegate to current generation) ----

export function listTaskWorkspace(
  taskId: string,
  path?: string,
): Promise<TaskWorkspaceListResponse> {
  const q = new URLSearchParams();
  if (path && path !== ".") q.set("path", path);
  const qs = q.toString();
  return apiFetch<TaskWorkspaceListResponse>(
    `/api/tasks/${encodeURIComponent(taskId)}/workspace/list${qs ? `?${qs}` : ""}`,
  );
}

export function readTaskWorkspaceFile(
  taskId: string,
  path: string,
): Promise<TaskWorkspaceFileResponse> {
  const q = new URLSearchParams({ path });
  return apiFetch<TaskWorkspaceFileResponse>(
    `/api/tasks/${encodeURIComponent(taskId)}/workspace/file?${q.toString()}`,
  );
}

export function writeTaskWorkspaceFile(
  taskId: string,
  path: string,
  content: string,
): Promise<TaskWorkspaceFileResponse> {
  return apiFetch<TaskWorkspaceFileResponse>(
    `/api/tasks/${encodeURIComponent(taskId)}/workspace/file`,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ path, content }),
    },
  );
}

/** Restore isolated task files to a checkpoint (event_seq 0 = initial). */
export function restoreTaskWorkspace(taskId: string, eventSeq = 0): Promise<Task> {
  return apiFetch<Task>(`/api/tasks/${encodeURIComponent(taskId)}/workspace/restore`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ event_seq: eventSeq }),
  });
}

export function createTask(body: CreateTaskBody): Promise<Task> {
  return apiFetch<Task>("/api/tasks", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function cancelTask(id: string): Promise<Task> {
  return apiFetch<Task>(`/api/tasks/${encodeURIComponent(id)}/cancel`, {
    method: "POST",
  });
}

export function deleteTask(id: string): Promise<void> {
  return apiFetch<void>(`/api/tasks/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

/** Put one conversation away. The row leaves every list; nothing is deleted. */
export function archiveTask(id: string): Promise<Task> {
  return apiFetch<Task>(`/api/tasks/${encodeURIComponent(id)}/archive`, {
    method: "POST",
  });
}

/** Bring an archived conversation back into the list. */
export function unarchiveTask(id: string): Promise<Task> {
  return apiFetch<Task>(`/api/tasks/${encodeURIComponent(id)}/unarchive`, {
    method: "POST",
  });
}

/**
 * A public read-only link to one conversation.
 *
 * The token is the credential and the daemon keeps only its digest, so it comes
 * back exactly once, from `createSessionShare`. Everything else can say only
 * whether a link is live.
 */
export type SessionShareState = {
  active: boolean;
  created_at?: number;
  expires_at?: number;
};

export type SessionShareCreated = {
  token: string;
  created_at: number;
  expires_at: number;
};

export function getSessionShare(id: string): Promise<SessionShareState> {
  return apiFetch<SessionShareState>(`/api/tasks/${encodeURIComponent(id)}/share`);
}

export function createSessionShare(id: string): Promise<SessionShareCreated> {
  return apiFetch<SessionShareCreated>(`/api/tasks/${encodeURIComponent(id)}/share`, {
    method: "POST",
  });
}

export function revokeSessionShare(id: string): Promise<{ revoked: number }> {
  return apiFetch<{ revoked: number }>(`/api/tasks/${encodeURIComponent(id)}/share`, {
    method: "DELETE",
  });
}

/**
 * Send a message to a running or finished task.
 *
 * A running task keeps the message in its queue and answers it when the current
 * round ends; `interrupt` cuts the round short instead, and that path also
 * denies the task's pending approvals and answers its pending questions, because
 * the process it was talking to is about to be killed. So the field is only set
 * when the caller asks for it.
 */
export function followUpPrompt(
  id: string,
  prompt: string,
  opts?: { agent?: string; model?: string; permission_mode?: string; interrupt?: boolean },
): Promise<Task> {
  const body: FollowUpRequest = { prompt };
  if (opts?.agent) body.agent = opts.agent;
  // Include model when the caller opts in (empty string clears task model).
  if (opts && "model" in opts && opts.model !== undefined) {
    body.model = (opts.model || "").trim();
  }
  // Include permission mode only when the caller opts in (mid-conversation change).
  if (opts?.permission_mode !== undefined) {
    body.permission_mode = opts.permission_mode;
  }
  if (opts?.interrupt) body.interrupt = true;
  return apiFetch<Task>(`/api/tasks/${encodeURIComponent(id)}/prompt`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** Rewind a terminal task to a user turn and re-run (same task id). */
export function retryTask(id: string, opts?: { from_seq?: number }): Promise<Task> {
  return apiFetch<Task>(`/api/tasks/${encodeURIComponent(id)}/retry`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ...(opts?.from_seq != null ? { from_seq: opts.from_seq } : {}),
    }),
  });
}

/** Branch a new task from a transcript prefix (optionally continue with prompt). */
/** Continue after a provider rate-limit: wait | continue | switch | dismiss. */
export function limitContinue(
  id: string,
  body: { action: "wait" | "continue" | "switch" | "dismiss"; agent?: string; reset_at?: number },
): Promise<Task> {
  return apiFetch<Task>(`/api/tasks/${encodeURIComponent(id)}/limit/continue`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function forkTask(
  id: string,
  opts?: { from_seq?: number; prompt?: string; agent?: string },
): Promise<Task> {
  return apiFetch<Task>(`/api/tasks/${encodeURIComponent(id)}/fork`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ...(opts?.from_seq != null ? { from_seq: opts.from_seq } : {}),
      ...(opts?.prompt ? { prompt: opts.prompt } : {}),
      ...(opts?.agent ? { agent: opts.agent } : {}),
    }),
  });
}

export function listEvents(id: string, sinceSeq = 0): Promise<TaskEvent[]> {
  const q = sinceSeq > 0 ? `?since_seq=${sinceSeq}` : "";
  return apiFetch<TaskEvent[]>(`/api/tasks/${encodeURIComponent(id)}/events${q}`);
}

export function listWorkerSteps(id: string): Promise<WorkerStep[]> {
  return apiFetch<WorkerStepsResponse>(`/api/tasks/${encodeURIComponent(id)}/workers`).then(
    (response) => response.steps,
  );
}

/**
 * Stop one worker step, leaving the rest of the turn running.
 *
 * 204 on success; a 409 means the step already settled, which is the caller's
 * cue to refresh the panel rather than report a failure.
 */
export function cancelWorkerStep(
  taskId: string,
  executionId: string,
  stepIndex: number,
): Promise<void> {
  return apiFetch<void>(
    `/api/tasks/${encodeURIComponent(taskId)}/workers/${encodeURIComponent(executionId)}/${stepIndex}/cancel`,
    { method: "POST" },
  );
}

export async function getTaskLimitWait(id: string): Promise<TaskLimitWait | null> {
  try {
    return await apiFetch<TaskLimitWait>(`/api/tasks/${encodeURIComponent(id)}/limit-wait`);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

export function listApprovals(status?: string): Promise<Approval[]> {
  const q = status ? `?status=${encodeURIComponent(status)}` : "";
  return apiFetch<Approval[]>(`/api/approvals${q}`);
}

/**
 * Messages accepted for this task that are still waiting for a turn, oldest
 * first. An empty list means everything the user sent has been answered.
 *
 * Each item's `user_seq` is the seq of the message event written when it was
 * accepted, which is what the transcript marks as still waiting — the message is
 * already in the transcript, so the queue is the only thing that changes.
 */
export function listQueuedPrompts(id: string): Promise<QueuedPrompt[]> {
  return apiFetch<QueuedPrompt[]>(`/api/tasks/${encodeURIComponent(id)}/prompts`);
}

/**
 * Take back one queued message before it is delivered.
 *
 * The message stays in the transcript — events do not change once written — so
 * this only removes the queue row; the daemon writes the notice that says the
 * message will not be answered. A 404 means the row was already gone (it ran, or
 * another device withdrew it), which is not a failure worth alarming about: the
 * caller re-reads the queue, which is the truth either way.
 */
export function withdrawQueuedPrompt(id: string, promptId: number): Promise<void> {
  return apiFetch<void>(
    `/api/tasks/${encodeURIComponent(id)}/prompts/${encodeURIComponent(String(promptId))}`,
    { method: "DELETE" },
  );
}

/**
 * Put the queued prompts in this delivery order.
 *
 * The body is every currently queued id, once, in the wanted order. The answer is
 * the whole queue in the list shape — never a delta, because a list applied to a
 * queue that changed in between would compose an order that never existed. A 409
 * means the ids are not exactly the current queue (a turn boundary delivered the
 * head, or another device changed it): the caller re-reads the queue rather than
 * retrying with the same ids.
 */
export function reorderQueuedPrompts(id: string, ids: number[]): Promise<QueuedPrompt[]> {
  return apiFetch<QueuedPrompt[]>(`/api/tasks/${encodeURIComponent(id)}/prompts/order`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids }),
  });
}

/**
 * Cached GitHub state for the task's current workspace branch.
 *
 * The daemon reads its cache and nothing else, so this never waits on the
 * network and never spends rate limit; what it returns carries its own age.
 * `refreshTaskPullRequest` is the call that queries.
 *
 * `signal` is how the caller abandons a read it no longer wants — a panel
 * closed mid-flight should stop the answer travelling rather than have it
 * arrive later to be discarded.
 */
export function getTaskPullRequest(
  id: string,
  signal?: AbortSignal,
): Promise<TaskPullRequestSnapshot> {
  return apiFetch<TaskPullRequestSnapshot>(`/api/tasks/${encodeURIComponent(id)}/pr`, { signal });
}

/** Query GitHub now and wait. Spends rate limit, so only on an explicit tap. */
export function refreshTaskPullRequest(id: string): Promise<TaskPullRequestSnapshot> {
  return apiFetch<TaskPullRequestSnapshot>(`/api/tasks/${encodeURIComponent(id)}/pr/refresh`, {
    method: "POST",
  });
}

/**
 * Push this session's branch and open its pull request.
 *
 * The push happens on the machine that holds the checkout, with that machine's
 * credentials, and the daemon answers with what it did — including a refusal,
 * which arrives as a 200 whose `blocked` says why. That is deliberate: "this
 * checkout is on main" is an outcome of a question the person asked, not a
 * failure of the request, and the sheet that asked draws it in place.
 *
 * A 400 is the other kind of no: the words cannot travel (a newline in the
 * title), or the push itself failed and the message is the machine's own.
 */
export function publishTaskPullRequest(
  id: string,
  words: { title: string; body: string },
): Promise<PublishReport> {
  return apiFetch<PublishReport>(`/api/tasks/${encodeURIComponent(id)}/pr/publish`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(words),
  });
}

/**
 * Start this task's own branch on the machine holding its checkout, and switch
 * to it. The name is the daemon's (kin/task/<id>/g1); the caller passes none.
 *
 * It is the way out of a publish refused on the default branch: uncommitted
 * work comes along, because that is what is being published.
 */
export function createTaskBranch(id: string): Promise<{ cwd?: string; current?: string }> {
  return apiFetch<{ cwd?: string; current?: string }>(
    `/api/tasks/${encodeURIComponent(id)}/branch`,
    { method: "POST" },
  );
}

export function listUserQuestions(status?: string): Promise<UserQuestion[]> {
  const q = status ? `?status=${encodeURIComponent(status)}` : "";
  return apiFetch<UserQuestion[]>(`/api/user-questions${q}`);
}

export function answerUserQuestion(
  id: string,
  body: { selected?: string[]; other_text?: string },
): Promise<UserQuestion> {
  return apiFetch<UserQuestion>(`/api/user-questions/${encodeURIComponent(id)}/answer`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      selected: body.selected ?? [],
      other_text: body.other_text ?? "",
    }),
  });
}

export function parseUserQuestionPayload(payload: unknown): UserQuestionPayload {
  const p = (payload ?? {}) as Record<string, unknown>;
  const optionsRaw = Array.isArray(p.options) ? p.options : [];
  const options: UserQuestionOption[] = optionsRaw
    .map((o) => {
      const item = (o ?? {}) as Record<string, unknown>;
      return {
        label: String(item.label ?? ""),
        description: item.description != null ? String(item.description) : undefined,
      };
    })
    .filter((o) => o.label);
  return {
    question: String(p.question ?? ""),
    header: p.header != null ? String(p.header) : undefined,
    options,
    multi_select: Boolean(p.multi_select ?? p.multiSelect),
  };
}

export type Artifact = {
  id: string;
  title: string;
  kind: "markdown" | "html" | "text";
  size: number;
  status: "proposed" | "saved" | "archived";
  source_task_id?: string;
  source_task_title?: string;
  created_at: number;
  updated_at: number;
};

export function listArtifacts(status?: string): Promise<Artifact[]> {
  const q = status ? `?status=${encodeURIComponent(status)}` : "";
  return apiFetch<Artifact[]>(`/api/artifacts${q}`);
}

export function getArtifact(id: string): Promise<Artifact> {
  return apiFetch<Artifact>(`/api/artifacts/${encodeURIComponent(id)}`);
}

/** Fetch artifact body as plain text (never JSON). */
export async function getArtifactContent(id: string): Promise<string> {
  const headers = new Headers({ Accept: "text/plain" });
  const token = getToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const res = await fetch(`/api/artifacts/${encodeURIComponent(id)}/content`, {
    headers,
    credentials: "same-origin",
  });
  if (!res.ok) {
    if (res.status === 401) notifyUnauthorized();
    const text = await res.text().catch(() => "");
    throw new ApiError(res.status, text || res.statusText);
  }
  return res.text();
}

export function createArtifact(body: {
  title: string;
  kind: string;
  content: string;
  source_task_id?: string;
  status?: string;
}): Promise<Artifact> {
  return apiFetch<Artifact>("/api/artifacts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function setArtifactStatus(id: string, status: string): Promise<Artifact> {
  return apiFetch<Artifact>(`/api/artifacts/${encodeURIComponent(id)}/status`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ status }),
  });
}

/** Infer artifact kind from content (P0: trivial heuristic). */
export function detectArtifactKind(content: string): "markdown" | "html" | "text" {
  const head = content.slice(0, 512).toLowerCase();
  if (head.includes("<!doctype html") || head.includes("<html")) return "html";
  return "markdown";
}

/** Derive a short title from content or fall back. */
export function deriveArtifactTitle(content: string, fallback: string): string {
  const md = content.match(/^\s*#\s+(.+)$/m);
  if (md?.[1]) return md[1].trim().slice(0, 120);
  const line = content
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.length > 0);
  if (line) return line.replace(/^#+\s*/, "").slice(0, 120);
  return fallback || t("api.untitled");
}

export type ProjectMode = "ship" | "learn" | "explore" | "maintain";

export type Project = {
  id: string;
  name: string;
  mode: ProjectMode | string;
  status: string;
  soft_progress?: string;
  created_at: number;
  updated_at: number;
  last_active_at: number;
  roots?: string[];
  one_pager_path?: string;
};

export type OnePagerSummary = {
  name?: string;
  mode?: string;
  north_star?: string;
  focus?: string;
  next?: string[];
  empty?: boolean;
};

export type OnePager = {
  project_id: string;
  markdown: string;
  updated_at: number;
  one_pager_summary?: OnePagerSummary;
};

export type ProjectByRoot = Project & {
  project?: Project;
  one_pager_summary?: OnePagerSummary;
  one_pager_updated_at?: number;
};

export function listProjects(status: string = "active"): Promise<Project[]> {
  const q = status ? `?status=${encodeURIComponent(status)}` : "";
  return apiFetch<Project[]>(`/api/projects${q}`);
}

export function getProject(id: string): Promise<Project> {
  return apiFetch<Project>(`/api/projects/${encodeURIComponent(id)}`);
}

export type PulseDay = { date: string; count: number };
export type ProjectPulse = {
  project_id: string;
  generated_at: number;
  window_days: number;
  session_total: number;
  session_window: number;
  sessions_running: number;
  sessions_waiting: number;
  last_session_at?: number;
  session_heat: PulseDay[];
  git_available: boolean;
  git_root?: string;
  commit_window: number;
  commit_heat?: PulseDay[];
  top_paths?: { path: string; count: number }[];
  auto_markdown: string;
};

export function getProjectPulse(id: string, windowDays = 90): Promise<ProjectPulse> {
  return apiFetch<ProjectPulse>(
    `/api/projects/${encodeURIComponent(id)}/pulse?window_days=${windowDays}`,
  );
}

export function refreshProjectPulse(
  id: string,
  body: { window_days?: number; write?: boolean } = {},
): Promise<{
  pulse: ProjectPulse;
  markdown: string;
  updated_at: number;
  written: boolean;
}> {
  return apiFetch(`/api/projects/${encodeURIComponent(id)}/pulse/refresh`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function ensureProject(body: {
  path: string;
  name?: string;
  mode?: ProjectMode | string;
}): Promise<Project> {
  return apiFetch<Project>("/api/projects/ensure", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function createProject(body: {
  name?: string;
  mode?: ProjectMode | string;
  roots?: string[];
}): Promise<Project> {
  return apiFetch<Project>("/api/projects", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function patchProject(
  id: string,
  body: {
    name?: string;
    mode?: ProjectMode | string;
    status?: string;
    soft_progress?: string;
    roots?: string[];
  },
): Promise<Project> {
  return apiFetch<Project>(`/api/projects/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function getOnePager(id: string): Promise<OnePager> {
  return apiFetch<OnePager>(`/api/projects/${encodeURIComponent(id)}/one-pager`);
}

export function putOnePager(id: string, markdown: string, updatedAt?: number): Promise<OnePager> {
  return apiFetch<OnePager>(`/api/projects/${encodeURIComponent(id)}/one-pager`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      markdown,
      updated_at: updatedAt,
    }),
  });
}

export function listProjectTasks(id: string, limit = 50): Promise<Task[]> {
  return apiFetch<Task[]>(`/api/projects/${encodeURIComponent(id)}/tasks?limit=${limit}`);
}

export function listProjectArtifacts(id: string, limit = 30): Promise<Artifact[]> {
  return apiFetch<Artifact[]>(`/api/projects/${encodeURIComponent(id)}/artifacts?limit=${limit}`);
}

export function findProjectByRoot(path: string): Promise<ProjectByRoot> {
  return apiFetch<ProjectByRoot>(`/api/projects/by-root?path=${encodeURIComponent(path)}`);
}

export type Routine = {
  id: string;
  project_id?: string;
  cwd: string;
  agent: string;
  /** The model its runs start with; absent/empty means the agent's default. */
  model?: string;
  permission_mode: string;
  prompt: string;
  interval_secs: number;
  enabled: boolean;
  last_run_at?: number | null;
  next_due_at: number;
  consec_failures: number;
  created_at: number;
  title: string;
  missed_run_policy: "coalesce" | "skip" | string;
  lane: string;
  /** Wall-clock rule as JSON; empty or absent for an interval routine. */
  recurrence?: string;
  /** How each run starts its agent session; legacy rows read as continue. */
  conversation_mode?: string;
  claim_until_at?: number;
  last_outcome?: string;
  last_error?: string;
};

export type RoutinePage = {
  routines: Routine[];
  next_cursor?: string;
  has_more: boolean;
  runs?: Task[];
  /** Cursors for runs are separate from the definitions' next_cursor. */
  runs_next_cursor?: string;
  runs_has_more?: boolean;
};

export type CreateRoutineBody = {
  title?: string;
  project_id?: string;
  cwd: string;
  agent?: string;
  /** Omit or empty for the agent's own default model. */
  model?: string;
  permission_mode?: string;
  prompt: string;
  /** Required for an interval routine; the daemon derives it from a rule. */
  interval_secs?: number;
  enabled?: boolean;
  next_due_at?: number;
  missed_run_policy?: "coalesce" | "skip";
  lane?: string;
  recurrence?: string;
  conversation_mode?: "continue" | "fresh";
};

export type PatchRoutineBody = {
  title?: string;
  project_id?: string;
  cwd?: string;
  agent?: string;
  /** "" clears the model back to whatever the agent chooses. */
  model?: string;
  permission_mode?: string;
  prompt?: string;
  interval_secs?: number;
  enabled?: boolean;
  next_due_at?: number;
  missed_run_policy?: "coalesce" | "skip";
  lane?: string;
  /** "" clears the rule and hands the schedule back to interval_secs. */
  recurrence?: string;
  conversation_mode?: "continue" | "fresh";
};

/** What a rule means before it is saved, as the daemon reads it. */
export type RoutinePreview = {
  next_due_at: number;
};

/**
 * A routine belongs to the machine that runs it, so every routine request may
 * name one. No device is the daemon serving this console; a device id (or
 * "self") is a machine the Hub relays the request to, because the routines are
 * in that machine's own store and the Hub only carries the answer back.
 *
 * The parameter rides the same query string the console's own request uses, so
 * a relayed request and a local one are the same request with one extra word.
 */
function routinePath(path: string, device?: string): string {
  if (!device) return path;
  return `${path}${path.includes("?") ? "&" : "?"}device=${encodeURIComponent(device)}`;
}

export function listRoutines(
  params?: {
    project_id?: string;
    enabled?: boolean;
    limit?: number;
    cursor?: string;
    q?: string;
    /** Exact working directory; absent means every directory. */
    cwd?: string;
    /** `failed` keeps routines whose most recent run failed. */
    outcome?: "failed";
    runs?: boolean;
  },
  device?: string,
): Promise<RoutinePage> {
  const q = new URLSearchParams();
  q.set("page", "1");
  if (params?.project_id) q.set("project_id", params.project_id);
  if (params?.enabled != null) q.set("enabled", params.enabled ? "true" : "false");
  if (params?.limit) q.set("limit", String(params.limit));
  if (params?.cursor) q.set("cursor", params.cursor);
  if (params?.q) q.set("q", params.q);
  if (params?.cwd) q.set("cwd", params.cwd);
  if (params?.outcome === "failed") q.set("outcome", "failed");
  if (params?.runs) q.set("runs", "1");
  const qs = q.toString();
  return apiFetch<RoutinePage>(routinePath(`/api/routines${qs ? `?${qs}` : ""}`, device));
}

export function getRoutine(id: string, device?: string): Promise<Routine> {
  return apiFetch<Routine>(routinePath(`/api/routines/${encodeURIComponent(id)}`, device));
}

export function createRoutine(body: CreateRoutineBody, device?: string): Promise<Routine> {
  return apiFetch<Routine>(routinePath("/api/routines", device), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function patchRoutine(
  id: string,
  body: PatchRoutineBody,
  device?: string,
): Promise<Routine> {
  return apiFetch<Routine>(routinePath(`/api/routines/${encodeURIComponent(id)}`, device), {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

/**
 * Ask the daemon what a rule means: the instant its next run would land on.
 * The form shows this rather than computing it, so the preview cannot disagree
 * with the schedule create would store.
 *
 * No device: this is arithmetic on a rule nothing has saved yet, touching no
 * store and no machine fact, and the form asks on every keystroke. Relaying it
 * would put a round trip between a person and a calendar they are typing.
 */
export function previewRoutine(recurrence: string): Promise<RoutinePreview> {
  return apiFetch<RoutinePreview>("/api/routines/preview", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ recurrence }),
  });
}

export function deleteRoutine(id: string, device?: string): Promise<void> {
  return apiFetch<void>(routinePath(`/api/routines/${encodeURIComponent(id)}`, device), {
    method: "DELETE",
  });
}

export function runRoutineNow(id: string, device?: string): Promise<Task> {
  return apiFetch<Task>(routinePath(`/api/routines/${encodeURIComponent(id)}/run-now`, device), {
    method: "POST",
  });
}

export function getRoutineUnreadCount(device?: string): Promise<{ count: number }> {
  return apiFetch<{ count: number }>(routinePath("/api/routines/unread-count", device));
}

export function markRoutineRunRead(taskId: string, device?: string): Promise<Task> {
  return apiFetch<Task>(
    routinePath(`/api/routines/runs/${encodeURIComponent(taskId)}/read`, device),
    { method: "POST" },
  );
}

export function markAllRoutineRunsRead(device?: string): Promise<{ marked: number }> {
  return apiFetch<{ marked: number }>(routinePath("/api/routines/mark-all-read", device), {
    method: "POST",
  });
}

export function listEvalSuites(): Promise<string[]> {
  return apiFetch<string[]>("/api/evals/suites");
}

export function listEvalRuns(limit = 100): Promise<EvalRun[]> {
  return apiFetch<EvalRun[]>(`/api/evals/runs?limit=${limit}`);
}

export function getEvalRun(id: string): Promise<{ run: EvalRun; results: EvalResult[] }> {
  return apiFetch<{ run: EvalRun; results: EvalResult[] }>(
    `/api/evals/runs/${encodeURIComponent(id)}`,
  );
}

export function createEvalRun(body: EvalRunRequest): Promise<EvalRun> {
  return apiFetch<EvalRun>("/api/evals/runs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function compareEvalRuns(body: EvalCompareRequest): Promise<{ runs: EvalRun[] }> {
  return apiFetch<{ runs: EvalRun[] }>("/api/evals/compare", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function replayTask(id: string, body: ReplayRequest): Promise<Record<string, unknown>> {
  return apiFetch<Record<string, unknown>>(`/api/tasks/${encodeURIComponent(id)}/replay`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function getA2ATask(id: string): Promise<A2ATask> {
  return apiFetch<A2ATask>(`/a2a/v1/tasks/${encodeURIComponent(id)}`);
}

/** Definitions only need scheduling state on a run read, not another prompt copy. */
const ROUTINE_FEED_PAGE = 50;

export function listRoutineRuns(
  limit = ROUTINE_FEED_PAGE,
  device?: string,
  cursor = "",
  routineId = "",
): Promise<RoutinePage> {
  const params = new URLSearchParams({
    page: "1",
    limit: "1",
    runs: "1",
    runs_limit: String(limit),
  });
  if (cursor) params.set("runs_cursor", cursor);
  if (routineId) params.set("routine_id", routineId);
  return apiFetch<RoutinePage>(routinePath(`/api/routines?${params}`, device));
}

export function decideApproval(id: string, decision: "approved" | "denied"): Promise<Approval> {
  const body: ApprovalDecisionRequest = { decision };
  return apiFetch<Approval>(`/api/approvals/${encodeURIComponent(id)}/decision`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function recentCwds(): Promise<string[]> {
  return apiFetch<string[]>("/api/recent-cwds");
}

/** One directory listing on one machine. */
export type MachineDirs = {
  path: string;
  /** What "up" means from here. Absent at a root: the boundary, not an error. */
  parent?: string;
  /** Where that machine works. It travels with every answer. */
  roots?: string[];
  /** The directories inside `path`, by name. Never files. */
  entries?: string[];
  /** The list stopped at the machine's own cap. */
  truncated?: boolean;
};

/**
 * What is inside a directory on one machine.
 *
 * An empty `path` is not a directory: it is the question "where may I look at
 * all", answered with that machine's own roots. Which is why this is the call a
 * browser makes first — it needs somewhere to start before it can descend.
 */
export function machineDirs(device: string | undefined, path: string): Promise<MachineDirs> {
  const query = path ? `?path=${encodeURIComponent(path)}` : "";
  return apiFetch<MachineDirs>(`/api/machines/${machineRef(device)}/dirs${query}`);
}

/** The branches one repository has, as one machine sees them. */
export type MachineRepoBranches = {
  /** The repository spelled as a remote that machine will fetch — ask the next
   * question in these words, not in the words that were typed. */
  clone_url: string;
  /** Where a session starts when nobody picks a branch. */
  default_branch?: string;
  branches?: string[];
  truncated?: boolean;
};

/**
 * What branches a repository has, without that machine having to clone it.
 *
 * The repository is named and not located: the machine decides what the name
 * means on itself, which remote to reach, and with whose credentials.
 */
export function machineRepoBranches(
  device: string | undefined,
  repo: string,
): Promise<MachineRepoBranches> {
  return apiFetch<MachineRepoBranches>(
    `/api/machines/${machineRef(device)}/repo/branches?repo=${encodeURIComponent(repo)}`,
  );
}

/** Where one machine put a repository it fetched. */
export type PreparedRepo = {
  /** An absolute path inside that machine's roots, ready to be a cwd. */
  path: string;
  /** What is checked out there, which is not always what was asked for. */
  branch?: string;
  /** This call is what fetched it, as opposed to finding it already there. */
  cloned?: boolean;
};

/**
 * Ask one machine to make a repository available on itself.
 *
 * There is no path in the request and a path in the answer, deliberately: where
 * the checkout goes is the machine's decision, because a Hub that could name the
 * destination could write anywhere under a root.
 */
export function prepareMachineRepo(
  device: string | undefined,
  repo: string,
  branch?: string,
): Promise<PreparedRepo> {
  return apiFetch<PreparedRepo>(`/api/machines/${machineRef(device)}/repo/prepare`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ repo, branch: branch ?? "" }),
  });
}

export type GitBranch = {
  name: string;
  current: boolean;
};

export type GitBranchStatus = {
  cwd: string;
  is_git: boolean;
  current?: string;
  detached?: boolean;
  dirty?: boolean;
  branches: GitBranch[];
  reason?: string;
};

/**
 * The branches one directory has, on one machine.
 *
 * `device` names the machine the directory is on. Omitted, empty, or "self" is
 * the daemon serving this console; anything else is a machine the Hub has a
 * channel to, and the question is forwarded to it. The answer is the same shape
 * either way, because the control drawing it is the same control — but it is
 * that machine's answer about that machine's directory, which for a checkout of
 * the same repository is a different answer.
 */
export function listGitBranches(cwd: string, device?: string): Promise<GitBranchStatus> {
  const q = new URLSearchParams({ cwd });
  const id = (device ?? "").trim();
  if (id) q.set("device", id);
  return apiFetch<GitBranchStatus>(`/api/git/branches?${q.toString()}`);
}

export function checkoutGitBranch(
  cwd: string,
  branch: string,
  device?: string,
): Promise<{ cwd: string; current: string }> {
  const id = (device ?? "").trim();
  return apiFetch<{ cwd: string; current: string }>("/api/git/checkout", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(id ? { cwd, branch, device: id } : { cwd, branch }),
  });
}

/** Max single attachment size (must match server maxUploadBytes). */
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024; // 20 MiB

export type Upload = {
  /** Stored filename (used in the URL). */
  id: string;
  /** Original client filename. */
  name: string;
  mime: string;
  size: number;
  /** GET path to preview/download the file. */
  url: string;
  /** Absolute on-disk path — agents read files by path. */
  path: string;
};

/** Attach Bearer token as ?token= so <img src> / <a href> can load private uploads. */
export function authenticatedURL(path: string): string {
  if (!path) return path;
  if (/^https?:\/\//i.test(path) || path.startsWith("blob:") || path.startsWith("data:")) {
    return path;
  }
  const token = getToken();
  if (!token) return path;
  const join = path.includes("?") ? "&" : "?";
  return withRelayCredentials(`${path}${join}token=${encodeURIComponent(token)}`);
}

export function formatBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "—";
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}

export function isImageMime(mime: string | undefined | null): boolean {
  return !!mime && mime.startsWith("image/");
}

/** How long one upload may take before the request is abandoned. */
const UPLOAD_TIMEOUT_MS = 120_000;

/**
 * The fetch credentials mode the endpoint used. XHR sends same-origin
 * credentials either way; `withCredentials` only governs a cross-origin
 * response, so the mapping stays visible here.
 */
const UPLOAD_CREDENTIALS: RequestCredentials = "same-origin";

/**
 * POST /api/uploads, reporting how much of the body has left the browser.
 *
 * `fetch` has no upload-progress event, so this request uses XHR. Everything
 * the fetch path guaranteed is preserved: the bearer header, the relay query,
 * credentials, the 20 MiB guard, 401 → `notifyUnauthorized()`, and `ApiError`
 * with the server's text. It times out, and a removed placeholder aborts it.
 */
export function uploadFileWithProgress(
  file: File,
  onProgress?: (percent: number) => void,
  opts: { signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<Upload> {
  if (file.size > MAX_UPLOAD_BYTES) {
    return Promise.reject(new ApiError(413, `File too large (max ${MAX_UPLOAD_BYTES >> 20} MiB)`));
  }
  if (opts.signal?.aborted) {
    return Promise.reject(new DOMException("Upload aborted", "AbortError"));
  }
  return new Promise<Upload>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let settled = false;
    const finish = (run: () => void) => {
      if (settled) return;
      settled = true;
      opts.signal?.removeEventListener("abort", onAbort);
      run();
    };
    const onAbort = () => xhr.abort();

    xhr.open("POST", withRelayCredentials("/api/uploads"), true);
    xhr.withCredentials = UPLOAD_CREDENTIALS === "include";
    xhr.timeout = opts.timeoutMs ?? UPLOAD_TIMEOUT_MS;
    const token = getToken();
    if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
    opts.signal?.addEventListener("abort", onAbort, { once: true });

    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable || event.total <= 0) return;
      const percent = Math.round((event.loaded / event.total) * 100);
      onProgress?.(Math.min(100, Math.max(0, percent)));
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        let parsed: Upload;
        try {
          parsed = JSON.parse(xhr.responseText) as Upload;
        } catch {
          finish(() => reject(new ApiError(xhr.status, "Invalid upload response")));
          return;
        }
        finish(() => resolve(parsed));
        return;
      }
      if (xhr.status === 401) notifyUnauthorized();
      const text = xhr.responseText || xhr.statusText;
      finish(() => reject(new ApiError(xhr.status, text)));
    };
    xhr.onerror = () => finish(() => reject(new ApiError(0, "Network error")));
    xhr.ontimeout = () => finish(() => reject(new ApiError(0, "Upload timed out")));
    xhr.onabort = () => finish(() => reject(new DOMException("Upload aborted", "AbortError")));

    const form = new FormData();
    form.append("file", file);
    xhr.send(form);
  });
}

/** POST /api/uploads — upload a single attachment (multipart). */
export function uploadFile(file: File): Promise<Upload> {
  return uploadFileWithProgress(file);
}

/** @deprecated use uploadFile */
export const uploadImage = uploadFile;

export type Settings = {
  "notify.quota_wait_after_secs"?: string;
  /** Whether this node can send to iPhones; never the key itself. */
  push_apns_configured?: boolean;
  "ui.base_url": string;
  price_table: string;
  agent_limits: string;
  /** JSON array of role presets; see `lib/agentRoles`. */
  agent_roles?: string;
  "provider.kind": string;
  "provider.base_url": string;
  "provider.api_key": string;
  "provider.model": string;
  "provider.stream"?: string;
  "provider.active_id": string;
  "agent.default": string;
  limit_policy?: string;
  "limit_policy.fallback_agents"?: string;
  "agent_sessions.auto_import_mode"?: "prompt" | "enabled" | "disabled";
  network_mode: string;
  connect_url: string;
  token: string;
  "relay.url": string;
  "relay.state": "disabled" | "connecting" | "connected" | "error";
  "relay.connect_url": string;
  "relay.open_url": string;
  "relay.pairing_url": string;
  "relay.last_error"?: string;
  "cloudflare.authenticated"?: boolean;
  "cloudflare.account_id"?: string;
  "cloudflare.account_name"?: string;
  "cloudflare.relay_script_name"?: string;
  "cloudflare.relay_worker_url"?: string;
  "cloudflare.relay_custom_domain"?: string;
  "cloudflare.relay_custom_domain_url"?: string;
  "cloudflare.relay_zone_id"?: string;
  "cloudflare.relay_zone_name"?: string;
  "cloudflare.relay_last_error"?: string;
};

export type SettingsUpdate = Partial<
  Pick<
    Settings,
    | "notify.quota_wait_after_secs"
    | "ui.base_url"
    | "price_table"
    | "agent_limits"
    | "agent_roles"
    | "provider.kind"
    | "provider.base_url"
    | "provider.api_key"
    | "provider.model"
    | "agent.default"
    | "limit_policy"
    | "limit_policy.fallback_agents"
    | "agent_sessions.auto_import_mode"
    | "relay.url"
  >
> & {
  "provider.clear_api_key"?: string;
};

/** Per-agent daily limit status from GET /api/usage/limits. */
export type AgentLimitStatus = {
  agent: string;
  limit_spend_usd?: number | null;
  used_spend_usd: number;
  limit_tokens?: number | null;
  used_tokens: number;
  status: "ok" | "warn" | "over";
  period_start: string;
};

export function getUsageLimits(): Promise<AgentLimitStatus[]> {
  return apiFetch<AgentLimitStatus[]>("/api/usage/limits");
}

export function getSettings(): Promise<Settings> {
  return apiFetch<Settings>("/api/settings");
}

export function updateSettings(body: SettingsUpdate): Promise<Settings> {
  return apiFetch<Settings>("/api/settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function refreshRelayPairing(): Promise<Settings> {
  return apiFetch<Settings>("/api/relay/pairing", { method: "POST" });
}

export type CloudflareOAuthStart = {
  auth_url: string;
};

export type CloudflareAccount = {
  id: string;
  name: string;
};

export type CloudflareZone = {
  id: string;
  name: string;
  status?: string;
};

export function startCloudflareOAuth(): Promise<CloudflareOAuthStart> {
  return apiFetch<CloudflareOAuthStart>("/api/cloudflare/oauth/start", {
    method: "POST",
  });
}

export function listCloudflareAccounts(): Promise<{ accounts: CloudflareAccount[] }> {
  return apiFetch<{ accounts: CloudflareAccount[] }>("/api/cloudflare/accounts");
}

export function listCloudflareZones(accountID?: string): Promise<{ zones: CloudflareZone[] }> {
  const qs = accountID ? `?account_id=${encodeURIComponent(accountID)}` : "";
  return apiFetch<{ zones: CloudflareZone[] }>(`/api/cloudflare/zones${qs}`);
}

export function deployCloudflareRelay(body: {
  account_id?: string;
  script_name?: string;
}): Promise<Settings> {
  return apiFetch<Settings>("/api/cloudflare/relay/deploy", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function bindCloudflareRelayDomain(body: {
  account_id?: string;
  zone_id?: string;
  hostname?: string;
  script_name?: string;
}): Promise<Settings> {
  return apiFetch<Settings>("/api/cloudflare/relay/domain", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export type AgentSession = {
  id: string;
  agent_id: string;
  /** Machine whose agent owns this session. Absent means this machine: either
   *  the row predates the column, or a standalone daemon indexed it. */
  device_id?: string;
  external_ref: string;
  title: string;
  cwd: string;
  project_id?: string;
  project_label?: string;
  status: string;
  capabilities?: string[];
  source_cursor?: string;
  content_digest?: string;
  first_seen_at: number;
  last_seen_at: number;
  updated_at: number;
  linked: boolean;
};

export type AgentSessionHistoryItem = {
  agent_id: string;
  external_ref: string;
  message_id: string;
  kind?: "message" | "tool_call" | "tool_result" | "reasoning";
  role: "user" | "assistant" | "tool";
  tool_name?: string;
  text: string;
  occurred_at: number;
  source_rev: string;
  /** text is the beginning of a longer message, cut by the length limit of the
   *  machine that sent it — the rest of this message is not in this item. */
  truncated?: boolean;
};

export type AgentSessionHistoryPage = {
  items: AgentSessionHistoryItem[];
  next_cursor?: string;
  /** Where the page immediately older than this one begins. Empty means this
   *  page starts at the beginning of the transcript. */
  prev_cursor?: string;
  source_rev?: string;
  /** This page is not the whole rest of the transcript, and there is no cursor
   *  to continue from: the machine that holds the session could not send more
   *  than this in one answer. */
  truncated?: boolean;
};

export type AgentSessionListPage = {
  items: AgentSession[];
  next_cursor?: string;
};

export type AgentSessionBinding = {
  id: string;
  task_id: string;
  agent_session_id: string;
  role: string;
  state: string;
  workspace_id?: string;
  first_turn_seq: number;
  last_turn_seq: number;
  attached_at: number;
  detached_at?: number | null;
  last_error?: string;
};

export function listAgentSessions(params?: {
  agent?: string;
  q?: string;
  cwd?: string;
  linked?: boolean;
  limit?: number;
}): Promise<AgentSession[]> {
  const query = new URLSearchParams();
  if (params?.agent) query.set("agent", params.agent);
  if (params?.q?.trim()) query.set("q", params.q.trim());
  if (params?.cwd) query.set("cwd", params.cwd);
  if (params?.linked !== undefined) query.set("linked", String(params.linked));
  if (params?.limit) query.set("limit", String(params.limit));
  const suffix = query.toString();
  return apiFetch<AgentSession[]>(`/api/agent-sessions${suffix ? `?${suffix}` : ""}`);
}

export function listAgentSessionsPage(params?: {
  agent?: string;
  q?: string;
  cwd?: string;
  linked?: boolean;
  limit?: number;
  before?: string;
}): Promise<AgentSessionListPage> {
  const query = new URLSearchParams();
  if (params?.agent) query.set("agent", params.agent);
  if (params?.q?.trim()) query.set("q", params.q.trim());
  if (params?.cwd) query.set("cwd", params.cwd);
  if (params?.linked !== undefined) query.set("linked", String(params.linked));
  if (params?.limit) query.set("limit", String(params.limit));
  if (params?.before) query.set("before", params.before);
  const suffix = query.toString();
  return apiFetch<AgentSessionListPage>(`/api/agent-sessions/page${suffix ? `?${suffix}` : ""}`);
}

export function getAgentSession(id: string): Promise<AgentSession> {
  return apiFetch<AgentSession>(`/api/agent-sessions/${encodeURIComponent(id)}`);
}

export type AgentSessionImportResult = {
  imported: number;
  providers: Record<string, number>;
  errors?: Record<string, string>;
  /**
   * A machine had more sessions than one import carries, so the list is not all
   * of them. It is a separate field rather than an entry in `errors`: nothing
   * failed, and a caller counting failures must not be told that something did.
   */
  truncated?: boolean;
};

let agentSessionImportTail: Promise<void> = Promise.resolve();
const agentSessionImportInFlight = new Map<string, Promise<AgentSessionImportResult>>();

/**
 * Import provider sessions, from this machine or from one this Hub can ask.
 *
 * `deviceId` names the machine whose sessions to read. Absent or "self" is the
 * daemon serving this console, which is what every caller meant before the
 * parameter existed; another machine's id makes the Hub ask that machine and
 * land the rows under its id, so the session list can show a Mac's sessions on
 * a phone.
 *
 * The two are one call rather than two because they are one question — "read
 * the sessions on that machine and remember them" — and because the console
 * reads one result shape either way.
 */
export function importAgentSessions(
  agents?: string[],
  deviceId?: string,
): Promise<AgentSessionImportResult> {
  const key =
    (deviceId?.trim() || "*") +
    "|" +
    (agents?.length
      ? [...agents]
          .map((agent) => agent.trim())
          .filter(Boolean)
          .sort()
          .join(",")
      : "*");
  const existing = agentSessionImportInFlight.get(key);
  if (existing) {
    return existing;
  }
  const body: { agents?: string[]; device_id?: string } = {};
  if (agents?.length) body.agents = agents;
  if (deviceId?.trim()) body.device_id = deviceId.trim();
  const promise = agentSessionImportTail.then(() =>
    apiFetch<AgentSessionImportResult>("/api/agent-sessions/import", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  agentSessionImportInFlight.set(key, promise);
  agentSessionImportTail = promise.then(
    () => undefined,
    () => undefined,
  );
  void promise.then(
    () => {
      if (agentSessionImportInFlight.get(key) === promise) {
        agentSessionImportInFlight.delete(key);
      }
    },
    () => {
      if (agentSessionImportInFlight.get(key) === promise) {
        agentSessionImportInFlight.delete(key);
      }
    },
  );
  return promise;
}

export function getAgentSessionHistory(
  id: string,
  params?: { cursor?: string; before?: string; tail?: boolean; limit?: number },
): Promise<AgentSessionHistoryPage> {
  const query = new URLSearchParams();
  if (params?.cursor) query.set("cursor", params.cursor);
  if (params?.before) query.set("before", params.before);
  if (params?.tail) query.set("tail", "true");
  if (params?.limit) query.set("limit", String(params.limit));
  const suffix = query.toString();
  return apiFetch<AgentSessionHistoryPage>(
    `/api/agent-sessions/${encodeURIComponent(id)}/history${suffix ? `?${suffix}` : ""}`,
  );
}

export function attachAgentSession(
  id: string,
  body: {
    task_id?: string;
    prompt?: string;
    cwd?: string;
    title?: string;
    permission_mode?: string;
  },
): Promise<{ task: Task; binding: AgentSessionBinding }> {
  return apiFetch<{ task: Task; binding: AgentSessionBinding }>(
    `/api/agent-sessions/${encodeURIComponent(id)}/attach`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
}

/** Model spec with tier and cost label for routing decisions. */
export type ModelSpec = {
  id: string;
  tier: string; // smart | balanced | fast | free
  cost_label: string; // paid | company | free | unknown
};

/** One registered cognition provider (API key masked on read). */
export type ProviderEntry = {
  id: string;
  name: string;
  kind: string;
  base_url: string;
  api_key?: string;
  model: string;
  stream?: boolean;
  active: boolean;
  // Routing fields: agents this provider supports and model list for auto routing.
  supports_agents?: string[];
  models?: ModelSpec[];
};

export type ProvidersResponse = {
  active_id: string;
  providers: ProviderEntry[];
};

export type ProviderWrite = {
  id?: string;
  name?: string;
  kind?: string;
  base_url: string;
  api_key?: string;
  model: string;
  stream?: boolean;
  active?: boolean;
  clear_api_key?: boolean;
  // Routing fields.
  supports_agents?: string[];
  models?: ModelSpec[];
};

export function listProviders(): Promise<ProvidersResponse> {
  return apiFetch<ProvidersResponse>("/api/providers");
}

export function createProvider(body: ProviderWrite): Promise<ProvidersResponse> {
  return apiFetch<ProvidersResponse>("/api/providers", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function updateProvider(id: string, body: ProviderWrite): Promise<ProvidersResponse> {
  return apiFetch<ProvidersResponse>(`/api/providers/${encodeURIComponent(id)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function deleteProvider(id: string): Promise<ProvidersResponse> {
  return apiFetch<ProvidersResponse>(`/api/providers/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

export function activateProvider(id: string): Promise<ProvidersResponse> {
  return apiFetch<ProvidersResponse>(`/api/providers/${encodeURIComponent(id)}/activate`, {
    method: "POST",
  });
}

export type ProviderModelsQuery = {
  id?: string;
  kind?: string;
  base_url: string;
  api_key?: string;
};

/** Discovers models the provider's base_url supports (GET {base_url}/models). */
export function listProviderModels(body: ProviderModelsQuery): Promise<{ models: string[] }> {
  return apiFetch<{ models: string[] }>("/api/providers/models", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export type NotifyChannelResult = {
  channel: string;
  device?: string;
  ok: boolean;
  status?: string;
  error?: string;
};

export type NotifyTestResponse = {
  ok: boolean;
  results: NotifyChannelResult[];
};

/** POST /api/notify/test — send a test notification through the node. */
export function testNotify(channel?: "desktop" | "all"): Promise<NotifyTestResponse> {
  return apiFetch<NotifyTestResponse>("/api/notify/test", {
    method: "POST",
    ...(channel
      ? {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ channel }),
        }
      : {}),
  });
}

/**
 * Native push devices registered with this node.
 *
 * The device token is deliberately absent: it is a capability, and the settings
 * page only needs to know which phone this is and whether it last worked.
 */
export type PushDevice = {
  id: string;
  platform: string;
  name: string;
  environment: "sandbox" | "production" | string;
  created_at: number;
  updated_at: number;
  last_ok_at: number;
  last_error: string;
};

export type PushDevicesResponse = {
  devices: PushDevice[];
  apns_configured: boolean;
};

export type PushDeviceRegistration = {
  install_id: string;
  platform: "ios";
  token: string;
  environment: "sandbox" | "production";
  name?: string;
};

export function listPushDevices(): Promise<PushDevicesResponse> {
  return apiFetch<PushDevicesResponse>("/api/push/devices");
}

export function registerPushDevice(body: PushDeviceRegistration): Promise<{ id: string }> {
  return apiFetch<{ id: string }>("/api/push/devices", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function deletePushDevice(id: string, headers?: HeadersInit): Promise<void> {
  return apiFetch<void>(`/api/push/devices/${encodeURIComponent(id)}`, {
    method: "DELETE",
    ...(headers ? { headers } : {}),
  });
}

export type PushTestResponse = NotifyTestResponse & {
  configured: boolean;
  /** The node deleted this row because Apple will never accept the token. */
  expired?: boolean;
};

/** POST /api/push/devices/test — one explicit send to one registered phone. */
export function testPushDevice(id: string): Promise<PushTestResponse> {
  return apiFetch<PushTestResponse>("/api/push/devices/test", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id }),
  });
}

export type UsageRow = {
  date: string;
  agent: string;
  tasks: number;
} & UsageTotals;

export type UsageTotals = {
  tokens_in: number;
  tokens_out: number;
  cost_usd?: number | null;
  request_count: number;
  reasoning_output_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  cache_eligible_input_tokens: number;
  cache_hit_rate?: number | null;
  cache_coverage?: number | null;
  cache_status: "reported" | "unknown" | "unsupported" | "mixed";
};

export type UsageModelSubtotal = {
  model: string;
} & UsageTotals;

export type UsageCostSourceSubtotal = {
  cost_source: string;
} & UsageTotals;

export type TaskUsage = {
  task_id: string;
  model_subtotals: UsageModelSubtotal[];
  cost_source_subtotals: UsageCostSourceSubtotal[];
  /** The prompt of the most recent request, i.e. how full the window is. */
  context?: UsageContext;
  /**
   * The model's maximum input tokens, resolved server-side from the price
   * table. 0 or absent means unknown: show usage without a denominator.
   */
  context_window?: number;
} & UsageTotals;

export type UsageContext = {
  tokens: number;
  model: string;
};

export function getTaskUsage(id: string): Promise<TaskUsage> {
  return apiFetch<TaskUsage>(`/api/tasks/${encodeURIComponent(id)}/usage`);
}

export function getUsageSummary(days = 30): Promise<UsageRow[]> {
  return apiFetch<UsageRow[]>(`/api/usage/summary?days=${days}`);
}

export type EventStreamOptions = {
  onMessage: (msg: WSMessage) => void;
  /** Fired when a stream opens, including after a reconnect. */
  onOpen?: () => void;
  onStatus?: (status: "connecting" | "connected" | "disconnected") => void;
  /**
   * Fired when the stream is not viable on this network. The caller is expected
   * to switch to the long poll; the stream stops retrying at that point.
   */
  onUnavailable?: () => void;
};

/** How long the stream may stay silent before it is considered broken. */
const STREAM_FIRST_BYTE_TIMEOUT = 5_000;
const STREAM_IDLE_TIMEOUT = 45_000;
/** Attempts that never deliver a byte before we stop trying. */
const STREAM_MAX_BARREN_ATTEMPTS = 2;

/**
 * Follow the Hub's event stream (Server-Sent Events) and hand every message to
 * `onMessage` in the same envelope the WebSocket bus uses.
 *
 * Events are an accelerant, never the truth: the caller still catches up through
 * listSessions. That is what makes it safe to give up on this stream — a client
 * that only long-polls loses latency, not correctness.
 *
 * Two watchdogs exist because a buffering proxy looks exactly like a healthy
 * connection from here: bytes that never arrive. If the server's opening frame
 * does not show up quickly, or a live stream goes quiet for too long, the
 * connection is treated as blocked rather than left hanging.
 */
export function streamEvents(opts: EventStreamOptions): () => void {
  let stopped = false;
  let attempt = 0;
  let barrenAttempts = 0;
  let everOpened = false;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let controller: AbortController | null = null;

  // The connection indicator belongs to whoever owns the fallback: a stream
  // that gives up is not a console that has gone offline.
  const setStatus = (s: "connecting" | "connected" | "disconnected") => {
    opts.onStatus?.(s);
  };

  const scheduleRetry = () => {
    if (stopped) return;
    // Exponential backoff, capped: a daemon restart is seconds, a laptop that
    // woke from sleep is not, and neither should hammer the Hub.
    const delay = Math.min(15_000, 1000 * 2 ** Math.min(attempt, 4));
    attempt += 1;
    retry = setTimeout(run, delay);
  };

  const run = async () => {
    if (stopped) return;
    setStatus("connecting");
    controller = new AbortController();
    const headers = new Headers({ Accept: "text/event-stream" });
    const token = getToken();
    if (token) headers.set("Authorization", `Bearer ${token}`);

    let sawBytes = false;
    let accepted = false;
    let idle: ReturnType<typeof setTimeout> | null = null;
    const armWatchdog = (ms: number) => {
      if (idle) clearTimeout(idle);
      idle = setTimeout(() => controller?.abort(), ms);
    };

    try {
      const res = await fetch(withRelayCredentials("/api/events"), {
        credentials: "same-origin",
        headers,
        signal: controller.signal,
      });
      if (res.status === 401 || res.status === 403) {
        // Retrying an unauthorized stream would trip the daemon's auth-failure
        // blocker, and no amount of retrying fixes it.
        stopped = true;
        setStatus("disconnected");
        notifyUnauthorized();
        return;
      }
      if (!res.ok || !res.body) throw new Error(`stream failed: ${res.status}`);

      // The Hub took the request. From here on, silence means something
      // different than it does for a request that never arrived.
      accepted = true;
      armWatchdog(STREAM_FIRST_BYTE_TIMEOUT);
      attempt = 0;
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!sawBytes) {
          sawBytes = true;
          barrenAttempts = 0;
          setStatus("connected");
          if (everOpened) {
            // Reconnect: pages that fetched a snapshot self-heal.
            useAppStore.getState().noteReconnect();
          }
          everOpened = true;
          opts.onOpen?.();
        }
        armWatchdog(STREAM_IDLE_TIMEOUT);
        buffer += decoder.decode(value, { stream: true });
        // Frames are separated by a blank line; a chunk boundary can split one.
        let boundary = buffer.indexOf("\n\n");
        while (boundary !== -1) {
          const frame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          dispatchFrame(frame, opts.onMessage);
          boundary = buffer.indexOf("\n\n");
        }
      }
    } catch {
      // Aborted by a watchdog, offline, or the stream ended: all the same here.
    } finally {
      if (idle) clearTimeout(idle);
    }
    if (stopped) return;
    setStatus("disconnected");
    if (!sawBytes && accepted) {
      // The Hub accepted the stream and then said nothing: something between
      // the two is buffering responses (a CDN in front of the Hub), and no
      // number of retries will fix that. Fall back to long-polling.
      barrenAttempts += 1;
      if (barrenAttempts >= STREAM_MAX_BARREN_ATTEMPTS) {
        stopped = true;
        opts.onUnavailable?.();
        return;
      }
    }
    scheduleRetry();
  };

  void run();

  return () => {
    stopped = true;
    if (retry) clearTimeout(retry);
    controller?.abort();
  };
}

/** Parse one SSE frame: `event:` names the kind, `data:` carries the envelope. */
function dispatchFrame(frame: string, onMessage: (msg: WSMessage) => void): void {
  let data = "";
  for (const rawLine of frame.split("\n")) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    if (line === "" || line.startsWith(":")) continue; // heartbeat / comment
    if (line.startsWith("data:")) {
      data += line.slice(5).trimStart();
    }
  }
  if (!data) return;
  const msg = parseWSMessage(data);
  if (msg) onMessage(msg);
}

export function formatCost(cost?: number | null): string {
  if (cost == null) return "—";
  if (cost < 0.01) return `$${cost.toFixed(4)}`;
  return `$${cost.toFixed(3)}`;
}

export function formatElapsed(task: Task, now = Date.now()): string {
  const start = task.started_at ?? task.created_at;
  const end = task.finished_at ?? now;
  const ms = Math.max(0, end - start);
  return formatSeconds(Math.floor(ms / 1000));
}

export function isTerminal(status: string): boolean {
  return status === "succeeded" || status === "failed" || status === "canceled";
}

export type TerminalProfile = {
  id: string;
  name: string;
  executable: string;
  default: boolean;
};

export type TerminalSession = {
  id: string;
  profile_id: string;
  name: string;
  cwd: string;
  status: "running" | "exited" | "closing";
  exit_code?: number | null;
  created_at: number;
};

export type CreateTerminalSessionBody = {
  profile_id: string;
  cwd: string;
  cols: number;
  rows: number;
};

export function listTerminalProfiles(): Promise<{
  profiles: TerminalProfile[];
  default_profile_id: string;
}> {
  return apiFetch<{
    profiles: TerminalProfile[];
    default_profile_id: string;
  }>("/api/terminal/profiles");
}

export function listTerminalSessions(): Promise<TerminalSession[]> {
  return apiFetch<TerminalSession[]>("/api/terminal/sessions");
}

export function createTerminalSession(body: CreateTerminalSessionBody): Promise<TerminalSession> {
  return apiFetch<TerminalSession>("/api/terminal/sessions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export function deleteTerminalSession(id: string): Promise<void> {
  return apiFetch<void>(`/api/terminal/sessions/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });
}

/** Extract tool name + input from an approval payload (Claude permission shape). */
export function parseApprovalPayload(payload: unknown): {
  toolName: string;
  input: Record<string, unknown>;
} {
  const p = (payload ?? {}) as Record<string, unknown>;
  const toolName = String(p.tool_name ?? p.toolName ?? p.name ?? p.tool ?? t("api.unknownTool"));
  let input: Record<string, unknown> = {};
  if (p.input && typeof p.input === "object" && !Array.isArray(p.input)) {
    input = p.input as Record<string, unknown>;
  } else {
    // Whole payload is the input (minus known meta keys).
    const { tool_name: _a, toolName: _b, name: _c, tool: _d, tool_use_id: _e, ...rest } = p;
    input = rest;
  }
  return { toolName, input };
}

/** Build a temporary optimistic task row for New Task UX. */
export function optimisticTask(partial: {
  id: string;
  agent?: string;
  cwd: string;
  prompt: string;
  title?: string;
}): Task {
  const now = Date.now();
  const title =
    partial.title ||
    (partial.prompt.length > 80 ? partial.prompt.slice(0, 80) : partial.prompt) ||
    t("api.newTask");
  return {
    id: partial.id,
    title,
    agent: partial.agent || "auto",
    cwd: partial.cwd,
    prompt: partial.prompt,
    status: "queued",
    tokens_in: 0,
    tokens_out: 0,
    created_at: now,
    event_epoch: 0,
  };
}

// ---------------------------------------------------------------------------
// Routing API types and functions
// ---------------------------------------------------------------------------

export type RoutingAgentOption = {
  id: string;
  name: string;
  supported_kinds: string[];
  compatible_count: number;
};

export type RoutingProviderOption = {
  id: string;
  name: string;
  kind: string;
  enabled: boolean;
  supports_agents: string[];
  model_count: number;
  models: ModelSpec[];
};

export type RoutingTeamOption = {
  id: string;
  name: string;
  alias?: string;
  enabled: boolean;
  default_objective?: string;
};

export type RoutingOptions = {
  agents: RoutingAgentOption[];
  providers: RoutingProviderOption[];
  teams: RoutingTeamOption[];
  defaults: RoutingDefaults;
};

export type RoutingDefaults = {
  enabled: boolean;
  default_team: string;
  objective: string;
  max_attempts_per_step: number;
  terminal_limit_policy: string;
  manual_fallback: boolean;
  quality_floor?: "light" | "medium" | "heavy" | "";
  force_phases?: string[];
};

export type RoutingProviderProfile = {
  id: string;
  name: string;
  kind: string;
  supports_agents: string[];
  enabled: boolean;
  models: RoutingModelSpec[];
};

export type RoutingModelSpec = {
  id: string;
  tier: string;
  cost_label: string;
};

export type RoutingTeamProfile = {
  id: string;
  name: string;
  alias?: string;
  default_objective?: string;
  enabled: boolean;
  phases: Record<string, RoutingPhasePolicy>;
};

export type RoutingPhasePolicy = {
  agent: string;
  tier: string;
  provider_priority: string[];
  fallback: string[];
};

export type RoutingPreviewPhase = {
  phase: string;
  agent: string;
  provider: string;
  model: string;
  tier: string;
  status: string;
  fallback_summary?: string;
  skipped?: { provider: string; model: string; reason: string }[];
};

export type RoutingPreview = {
  mode: string;
  team?: string;
  objective?: string;
  agent?: string;
  provider?: string;
  model?: string;
  phases: RoutingPreviewPhase[];
  blocked: boolean;
  blocked_reason?: string;
};

/** GET /api/routing/options — available agents, providers, teams, and defaults. */
export function getRoutingOptions(): Promise<RoutingOptions> {
  return apiFetch<RoutingOptions>("/api/routing/options");
}

/** GET /api/routing/preview — resolve a dispatch selection to a preview. */
export function getRoutingPreview(params: {
  mode: string;
  team?: string;
  objective?: string;
  agent?: string;
  provider?: string;
  model?: string;
  prompt?: string;
  routine?: boolean;
}): Promise<RoutingPreview> {
  const q = new URLSearchParams({ mode: params.mode });
  if (params.team) q.set("team", params.team);
  if (params.objective) q.set("objective", params.objective);
  if (params.agent) q.set("agent", params.agent);
  if (params.provider) q.set("provider", params.provider);
  if (params.model) q.set("model", params.model);
  if (params.prompt) q.set("prompt", params.prompt);
  if (params.routine) q.set("routine", "1");
  return apiFetch<RoutingPreview>(`/api/routing/preview?${q.toString()}`);
}

/** GET /api/routing/defaults — routing defaults. */
export function getRoutingDefaults(): Promise<RoutingDefaults> {
  return apiFetch<RoutingDefaults>("/api/routing/defaults");
}

/** PUT /api/routing/defaults — update routing defaults. */
export function updateRoutingDefaults(body: RoutingDefaults): Promise<RoutingDefaults> {
  return apiFetch<RoutingDefaults>("/api/routing/defaults", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** GET /api/routing/profiles — team routing profiles. */
export function getRoutingProfiles(): Promise<{ profiles: RoutingTeamProfile[] }> {
  return apiFetch<{ profiles: RoutingTeamProfile[] }>("/api/routing/profiles");
}

/** PUT /api/routing/profiles — update team routing profiles. */
export function updateRoutingProfiles(
  profiles: RoutingTeamProfile[],
): Promise<{ profiles: RoutingTeamProfile[] }> {
  return apiFetch<{ profiles: RoutingTeamProfile[] }>("/api/routing/profiles", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ profiles }),
  });
}

/** GET /api/routing/provider-profiles — routing provider profiles. */
export function getRoutingProviderProfiles(): Promise<{ profiles: RoutingProviderProfile[] }> {
  return apiFetch<{ profiles: RoutingProviderProfile[] }>("/api/routing/provider-profiles");
}

/** PUT /api/routing/provider-profiles — update routing provider profiles. */
export function updateRoutingProviderProfiles(
  profiles: RoutingProviderProfile[],
): Promise<{ profiles: RoutingProviderProfile[] }> {
  return apiFetch<{ profiles: RoutingProviderProfile[] }>("/api/routing/provider-profiles", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ profiles }),
  });
}
