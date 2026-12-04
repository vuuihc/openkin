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
  type FollowUpRequest,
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
  PullRequestObservation,
  GHStatus,
  TaskPullRequestSnapshot,
  PublishReport,
} from "./contract";

const TOKEN_KEY = "kin_token";
const RELAY_ROOM_KEY = "kin_relay_room";
const RELAY_KEY_KEY = "kin_relay_key";

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function removeStorage(...keys: string[]): void {
  try {
    for (const key of keys) localStorage.removeItem(key);
  } catch {
    // ignore
  }
}

/** Read token from localStorage (set via ?token= capture). */
export const getToken = (): string | null => readStorage(TOKEN_KEY);

export function setToken(token: string): void {
  localStorage.setItem(TOKEN_KEY, token);
}

export const clearToken = (): void => removeStorage(TOKEN_KEY);

export function isAuthenticated(): boolean {
  return !!getToken() || useAppStore.getState().account.authenticated;
}

function clearRelayCookie(): void {
  try {
    document.cookie = "kin_relay=; Path=/; Max-Age=0; Secure; SameSite=Lax";
  } catch {
    // ignore
  }
}

function saveRelayParams(params: URLSearchParams, includeToken = true): boolean {
  const token = includeToken ? params.get("token") : null;
  const room = params.get("room");
  const key = params.get("key");
  if (token) setToken(token);
  if (room) localStorage.setItem(RELAY_ROOM_KEY, room);
  if (key) localStorage.setItem(RELAY_KEY_KEY, key);
  return Boolean(token || room || key);
}

/** Adopt a master Relay URL emitted by the authenticated Settings API. */
export function adoptRelayURL(raw: string): void {
  const value = raw.trim();
  if (!value) {
    removeStorage(RELAY_ROOM_KEY, RELAY_KEY_KEY);
    clearRelayCookie();
    return;
  }
  saveRelayParams(new URL(value, window.location.href).searchParams);
}

function withRelayCredentials(path: string): string {
  const room = readStorage(RELAY_ROOM_KEY);
  const key = readStorage(RELAY_KEY_KEY);
  if (!room && !key) return path;
  const [base, hash = ""] = path.split("#", 2);
  const [pathname, query = ""] = base.split("?", 2);
  const params = new URLSearchParams(query);
  if (room && !params.has("room")) params.set("room", room);
  if (key && !params.has("key")) params.set("key", key);
  const qs = params.toString();
  return `${pathname}${qs ? `?${qs}` : ""}${hash ? `#${hash}` : ""}`;
}

function stripURLParams(params: URLSearchParams, ...keys: string[]): void {
  for (const key of keys) params.delete(key);
  const qs = params.toString();
  const next = window.location.pathname + (qs ? `?${qs}` : "") + window.location.hash;
  window.history.replaceState({}, "", next);
}

export function captureTokenFromURL(): void {
  const params = new URLSearchParams(window.location.search);
  if (!saveRelayParams(params)) return;
  stripURLParams(params, "token", "room", "key");
}

async function exchangePairingSecret(
  endpoint: URL,
  secret: string,
  recovery = false,
): Promise<string | null> {
  try {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        ...(recovery ? { "X-Kin-Pairing-Recovery": "1" } : {}),
      },
      body: JSON.stringify({ secret }),
    });
    if (!response.ok) return null;
    const body: unknown = await response.json();
    return body && typeof body === "object" && "token" in body && typeof body.token === "string"
      ? body.token
      : null;
  } catch {
    return null;
  }
}

/** Exchange the one-time token embedded in daemon QR links before API use. */
export async function bootstrapTokenFromURL(): Promise<void> {
  const params = new URLSearchParams(window.location.search);
  const secret = params.get("token");
  if (!secret || params.get("pairing") !== "1") {
    captureTokenFromURL();
    return;
  }
  saveRelayParams(params, false);
  const endpoint = new URL(window.location.href);
  endpoint.pathname = "/api/pairing/exchange";
  endpoint.search = queryString({
    room: params.get("room") || undefined,
    key: params.get("key") || undefined,
  });

  const token =
    (await exchangePairingSecret(endpoint, secret)) ??
    (await exchangePairingSecret(endpoint, secret, true));
  if (!token) {
    clearToken();
    return;
  }
  setToken(token);
  stripURLParams(params, "token", "pairing", "room", "key");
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
  if (account.enabled) {
    requireAccount(gateFor(account) === "claim" ? "claim" : "login");
    return;
  }
  // Funnel every API-layer 401 into the global connect screen.
  requireToken("unauthorized");
}

function authHeaders(base?: HeadersInit): Headers {
  const headers = new Headers(base);
  const token = getToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  return headers;
}

type QueryVal = string | number | boolean | undefined;

function queryString(params?: Record<string, QueryVal>): string {
  if (!params) return "";
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined) q.set(k, String(v));
  }
  const s = q.toString();
  return s ? `?${s}` : "";
}

const enc = encodeURIComponent;
const taskUrl = (id: string, suffix = "") => `/api/tasks/${enc(id)}${suffix}`;
const projectUrl = (id: string, suffix = "") => `/api/projects/${enc(id)}${suffix}`;
const workspaceUrl = (taskId: string, workspaceId: string, suffix: string) =>
  taskUrl(taskId, `/workspaces/${enc(workspaceId)}${suffix}`);
const machineUrl = (device: string | undefined, suffix: string) =>
  `/api/machines/${machineRef(device)}${suffix}`;

export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = authHeaders(init.headers);
  if (!headers.has("Accept")) headers.set("Accept", "application/json");
  const res = await fetch(withRelayCredentials(path), {
    credentials: "same-origin",
    ...init,
    headers,
  });
  if (!res.ok) throw await apiErrorFromResponse(res);
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

const apiGet = <T>(
  path: string,
  params?: Record<string, QueryVal>,
  init?: RequestInit,
): Promise<T> => apiFetch<T>(`${path}${queryString(params)}`, init);

const apiSend = <T>(
  method: "POST" | "PUT" | "PATCH",
  path: string,
  body?: unknown,
  init?: RequestInit,
): Promise<T> =>
  apiFetch<T>(path, {
    ...init,
    method,
    ...(body !== undefined
      ? {
          headers: { "Content-Type": "application/json", ...init?.headers },
          body: JSON.stringify(body),
        }
      : {}),
  });

const apiDelete = <T = void>(path: string, headers?: HeadersInit): Promise<T> =>
  apiFetch<T>(path, { method: "DELETE", ...(headers ? { headers } : {}) });

async function apiErrorFromResponse(res: Response): Promise<ApiError> {
  if (res.status === 401) notifyUnauthorized();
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

export class FileBytesTimeoutError extends Error {
  constructor(message = "file read timed out") {
    super(message);
    this.name = "FileBytesTimeoutError";
  }
}

export async function fetchFileBytes(
  path: string,
  options: { timeoutMs?: number } = {},
): Promise<Blob> {
  const controller = options.timeoutMs === undefined ? null : new AbortController();
  const timer =
    controller === null ? null : setTimeout(() => controller.abort(), options.timeoutMs);
  try {
    const res = await fetch(withRelayCredentials(path), {
      credentials: "same-origin",
      headers: authHeaders(),
      ...(controller === null ? {} : { signal: controller.signal }),
    });
    if (!res.ok) throw await apiErrorFromResponse(res);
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
  permission_modes?: string[];
  /** Product family and transport, when the source knows them. */
  family?: string;
  transport?: "native" | "acp" | "cli";
};

export const listAgents = (): Promise<AgentInfo[]> => apiGet("/api/agents");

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
  revoked_at?: number;
};

export const listMachines = (): Promise<MachineInfo[]> => apiGet("/api/machines");

export type ServerVersion = {
  version?: string;
  desktop_id?: string;
  desktop_name?: string;
};

export const serverVersion = (): Promise<ServerVersion> => apiGet("/api/version");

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

export const listAgentProviders = (): Promise<AgentProvider[]> => apiGet("/api/agent-providers");

/** Best-effort install/auth/version metadata from GET /api/agents/management. */
export type AgentManagement = {
  id: string;
  version?: string;
  auth_status: "signed_in" | "not_signed_in" | "unknown";
  auth_detail?: string;
  install_cmd?: string;
  update_cmd?: string;
};

export const listAgentManagement = (refresh = false): Promise<AgentManagement[]> =>
  apiGet("/api/agents/management", refresh ? { refresh: 1 } : undefined);

export const listTasks = (params?: {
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
}): Promise<Task[]> =>
  apiGet("/api/tasks", {
    status: params?.status || undefined,
    limit: params?.limit || undefined,
    page: 1,
    before: params?.before || undefined,
    order: params?.order || undefined,
    q: params?.q?.trim() || undefined,
    routine_id: params?.routineId || undefined,
    archived: params?.archived ? 1 : undefined,
  });

export const getTask = (id: string): Promise<Task> => apiGet(taskUrl(id));

export const getMachineTask = (device: string, id: string): Promise<Task> =>
  apiGet(`/api/machines/${enc(device)}/tasks/${enc(id)}`);

/** One page of that machine's transcript, after `sinceSeq`. */
export const listMachineTaskEvents = (
  device: string,
  id: string,
  sinceSeq = 0,
  limit = 50,
): Promise<TaskEvent[]> =>
  apiGet(`/api/machines/${enc(device)}/tasks/${enc(id)}/events`, {
    since_seq: sinceSeq > 0 ? sinceSeq : undefined,
    limit: limit > 0 ? limit : undefined,
  });

export type SessionChangePage = {
  sessions: Task[];
  deleted: string[];
  next_cursor: number;
  has_more: boolean;
};

/** What changed after `updatedSince`, oldest change first. */
export const listSessions = (params?: {
  updatedSince?: number;
  limit?: number;
}): Promise<SessionChangePage> =>
  apiGet("/api/sessions", {
    updated_since: params?.updatedSince || undefined,
    limit: params?.limit || undefined,
  });

/** Wait (bounded) for something to change, then return the same page shape. */
export const waitSessions = (params?: {
  updatedSince?: number;
  timeoutSeconds?: number;
  signal?: AbortSignal;
}): Promise<SessionChangePage> =>
  apiGet(
    "/api/sessions/wait",
    {
      updated_since: params?.updatedSince || undefined,
      timeout: params?.timeoutSeconds || undefined,
    },
    { signal: params?.signal },
  );

/** The current end of the feed. Read it before taking a snapshot. */
export const getSessionCursor = (): Promise<number> =>
  apiGet<{ cursor: number }>("/api/sessions/cursor").then((r) => r.cursor ?? 0);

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
  truncated?: boolean;
};

const treePathParam = (path?: string) => (path && path !== "." ? path : undefined);

export const listTaskWorkspaces = (taskId: string): Promise<WorkspaceGeneration[]> =>
  apiGet(taskUrl(taskId, "/workspaces"));

export const listWorkspaceTree = (
  taskId: string,
  workspaceId: string,
  path?: string,
  side?: string,
): Promise<WorkspaceTreeResponse> =>
  apiGet(workspaceUrl(taskId, workspaceId, "/tree"), {
    path: treePathParam(path),
    side: side || undefined,
  });

export const readWorkspaceFile = (
  taskId: string,
  workspaceId: string,
  path: string,
  side?: string,
): Promise<WorkspaceFileResponse> =>
  apiGet(workspaceUrl(taskId, workspaceId, "/file"), { path, side: side || undefined });

export const writeWorkspaceFile = (
  taskId: string,
  workspaceId: string,
  path: string,
  content: string,
): Promise<WorkspaceFileResponse> =>
  apiSend("PUT", workspaceUrl(taskId, workspaceId, "/file"), { path, content });

export const getWorkspaceDiff = (
  taskId: string,
  workspaceId: string,
): Promise<WorkspaceDiffResponse> => apiGet(workspaceUrl(taskId, workspaceId, "/diff"));

export const listTaskSourceTree = (taskId: string, path?: string): Promise<WorkspaceTreeResponse> =>
  apiGet(taskUrl(taskId, "/source/tree"), { path: treePathParam(path) });

export const readTaskSourceFile = (taskId: string, path: string): Promise<WorkspaceFileResponse> =>
  apiGet(taskUrl(taskId, "/source/file"), { path });

export const searchTaskSourceFiles = (
  taskId: string,
  query: string,
): Promise<WorkspaceFilesResponse> => apiGet(taskUrl(taskId, "/source/files"), { q: query });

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

export const searchTranscript = (query: string, limit = 8): Promise<TranscriptSearchResponse> =>
  apiGet("/api/search/transcript", { q: query, limit });

export const getTaskSourceChanges = (taskId: string): Promise<WorkspaceDiffResponse> =>
  apiGet(taskUrl(taskId, "/source/changes"));

// ---- Legacy workspace routes (delegate to current generation) ----

export const listTaskWorkspace = (
  taskId: string,
  path?: string,
): Promise<TaskWorkspaceListResponse> =>
  apiGet(taskUrl(taskId, "/workspace/list"), { path: treePathParam(path) });

export const readTaskWorkspaceFile = (
  taskId: string,
  path: string,
): Promise<TaskWorkspaceFileResponse> => apiGet(taskUrl(taskId, "/workspace/file"), { path });

export const writeTaskWorkspaceFile = (
  taskId: string,
  path: string,
  content: string,
): Promise<TaskWorkspaceFileResponse> =>
  apiSend("PUT", taskUrl(taskId, "/workspace/file"), { path, content });

/** Restore isolated task files to a checkpoint (event_seq 0 = initial). */
export const restoreTaskWorkspace = (taskId: string, eventSeq = 0): Promise<Task> =>
  apiSend("POST", taskUrl(taskId, "/workspace/restore"), { event_seq: eventSeq });

export const createTask = (body: CreateTaskBody): Promise<Task> =>
  apiSend("POST", "/api/tasks", body);

export const cancelTask = (id: string): Promise<Task> => apiSend("POST", taskUrl(id, "/cancel"));

export const deleteTask = (id: string): Promise<void> => apiDelete(taskUrl(id));

/** Put one conversation away. The row leaves every list; nothing is deleted. */
export const archiveTask = (id: string): Promise<Task> => apiSend("POST", taskUrl(id, "/archive"));

/** Bring an archived conversation back into the list. */
export const unarchiveTask = (id: string): Promise<Task> =>
  apiSend("POST", taskUrl(id, "/unarchive"));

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

export const getSessionShare = (id: string): Promise<SessionShareState> =>
  apiGet(taskUrl(id, "/share"));

export const createSessionShare = (id: string): Promise<SessionShareCreated> =>
  apiSend("POST", taskUrl(id, "/share"));

export const revokeSessionShare = (id: string): Promise<{ revoked: number }> =>
  apiDelete(taskUrl(id, "/share"));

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
  if (opts?.permission_mode !== undefined) body.permission_mode = opts.permission_mode;
  if (opts?.interrupt) body.interrupt = true;
  return apiSend("POST", taskUrl(id, "/prompt"), body);
}

/** Rewind a terminal task to a user turn and re-run (same task id). */
export const retryTask = (id: string, opts?: { from_seq?: number }): Promise<Task> =>
  apiSend("POST", taskUrl(id, "/retry"), opts?.from_seq != null ? { from_seq: opts.from_seq } : {});

/** Continue after a provider rate-limit: wait | continue | switch | dismiss. */
export const limitContinue = (
  id: string,
  body: { action: "wait" | "continue" | "switch" | "dismiss"; agent?: string; reset_at?: number },
): Promise<Task> => apiSend("POST", taskUrl(id, "/limit/continue"), body);

/** Branch a new task from a transcript prefix (optionally continue with prompt). */
export const forkTask = (
  id: string,
  opts?: { from_seq?: number; prompt?: string; agent?: string },
): Promise<Task> =>
  apiSend("POST", taskUrl(id, "/fork"), {
    ...(opts?.from_seq != null ? { from_seq: opts.from_seq } : {}),
    ...(opts?.prompt ? { prompt: opts.prompt } : {}),
    ...(opts?.agent ? { agent: opts.agent } : {}),
  });

export const listEvents = (id: string, sinceSeq = 0): Promise<TaskEvent[]> =>
  apiGet(taskUrl(id, "/events"), sinceSeq > 0 ? { since_seq: sinceSeq } : undefined);

export const listWorkerSteps = (id: string): Promise<WorkerStep[]> =>
  apiGet<WorkerStepsResponse>(taskUrl(id, "/workers")).then((r) => r.steps);

export const cancelWorkerStep = (
  taskId: string,
  executionId: string,
  stepIndex: number,
): Promise<void> =>
  apiSend("POST", taskUrl(taskId, `/workers/${enc(executionId)}/${stepIndex}/cancel`));

export async function getTaskLimitWait(id: string): Promise<TaskLimitWait | null> {
  try {
    return await apiGet<TaskLimitWait>(taskUrl(id, "/limit-wait"));
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

export const listApprovals = (status?: string): Promise<Approval[]> =>
  apiGet("/api/approvals", status ? { status } : undefined);

export const listQueuedPrompts = (id: string): Promise<QueuedPrompt[]> =>
  apiGet(taskUrl(id, "/prompts"));

export const withdrawQueuedPrompt = (id: string, promptId: number): Promise<void> =>
  apiDelete(taskUrl(id, `/prompts/${enc(String(promptId))}`));

export const reorderQueuedPrompts = (id: string, ids: number[]): Promise<QueuedPrompt[]> =>
  apiSend("PUT", taskUrl(id, "/prompts/order"), { ids });

export const getTaskPullRequest = (
  id: string,
  signal?: AbortSignal,
): Promise<TaskPullRequestSnapshot> => apiGet(taskUrl(id, "/pr"), undefined, { signal });

/** Query GitHub now and wait. Spends rate limit, so only on an explicit tap. */
export const refreshTaskPullRequest = (id: string): Promise<TaskPullRequestSnapshot> =>
  apiSend("POST", taskUrl(id, "/pr/refresh"));

export const publishTaskPullRequest = (
  id: string,
  words: { title: string; body: string },
): Promise<PublishReport> => apiSend("POST", taskUrl(id, "/pr/publish"), words);

export const createTaskBranch = (id: string): Promise<{ cwd?: string; current?: string }> =>
  apiSend("POST", taskUrl(id, "/branch"));

export const listUserQuestions = (status?: string): Promise<UserQuestion[]> =>
  apiGet("/api/user-questions", status ? { status } : undefined);

export const answerUserQuestion = (
  id: string,
  body: { selected?: string[]; other_text?: string },
): Promise<UserQuestion> =>
  apiSend("POST", `/api/user-questions/${enc(id)}/answer`, {
    selected: body.selected ?? [],
    other_text: body.other_text ?? "",
  });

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

export const listArtifacts = (status?: string): Promise<Artifact[]> =>
  apiGet("/api/artifacts", status ? { status } : undefined);

export const getArtifact = (id: string): Promise<Artifact> => apiGet(`/api/artifacts/${enc(id)}`);

/** Fetch artifact body as plain text (never JSON). */
export async function getArtifactContent(id: string): Promise<string> {
  const res = await fetch(`/api/artifacts/${enc(id)}/content`, {
    headers: authHeaders({ Accept: "text/plain" }),
    credentials: "same-origin",
  });
  if (!res.ok) throw await apiErrorFromResponse(res);
  return res.text();
}

export const createArtifact = (body: {
  title: string;
  kind: string;
  content: string;
  source_task_id?: string;
  status?: string;
}): Promise<Artifact> => apiSend("POST", "/api/artifacts", body);

export const setArtifactStatus = (id: string, status: string): Promise<Artifact> =>
  apiSend("POST", `/api/artifacts/${enc(id)}/status`, { status });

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

export const listProjects = (status: string = "active"): Promise<Project[]> =>
  apiGet("/api/projects", status ? { status } : undefined);

export const getProject = (id: string): Promise<Project> => apiGet(projectUrl(id));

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

export const getProjectPulse = (id: string, windowDays = 90): Promise<ProjectPulse> =>
  apiGet(projectUrl(id, "/pulse"), { window_days: windowDays });

export const refreshProjectPulse = (
  id: string,
  body: { window_days?: number; write?: boolean } = {},
): Promise<{
  pulse: ProjectPulse;
  markdown: string;
  updated_at: number;
  written: boolean;
}> => apiSend("POST", projectUrl(id, "/pulse/refresh"), body);

export const ensureProject = (body: {
  path: string;
  name?: string;
  mode?: ProjectMode | string;
}): Promise<Project> => apiSend("POST", "/api/projects/ensure", body);

export const createProject = (body: {
  name?: string;
  mode?: ProjectMode | string;
  roots?: string[];
}): Promise<Project> => apiSend("POST", "/api/projects", body);

export const patchProject = (
  id: string,
  body: {
    name?: string;
    mode?: ProjectMode | string;
    status?: string;
    soft_progress?: string;
    roots?: string[];
  },
): Promise<Project> => apiSend("PATCH", projectUrl(id), body);

export const getOnePager = (id: string): Promise<OnePager> => apiGet(projectUrl(id, "/one-pager"));

export const putOnePager = (id: string, markdown: string, updatedAt?: number): Promise<OnePager> =>
  apiSend("PUT", projectUrl(id, "/one-pager"), { markdown, updated_at: updatedAt });

export const listProjectTasks = (id: string, limit = 50): Promise<Task[]> =>
  apiGet(projectUrl(id, "/tasks"), { limit });

export const listProjectArtifacts = (id: string, limit = 30): Promise<Artifact[]> =>
  apiGet(projectUrl(id, "/artifacts"), { limit });

export const findProjectByRoot = (path: string): Promise<ProjectByRoot> =>
  apiGet("/api/projects/by-root", { path });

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

/** Empty `model` clears it back to the agent default; empty `recurrence` hands schedule back to `interval_secs`. */
export type PatchRoutineBody = Partial<CreateRoutineBody>;

/** What a rule means before it is saved, as the daemon reads it. */
export type RoutinePreview = {
  next_due_at: number;
};

const routineUrl = (suffix = "", device?: string, params?: Record<string, QueryVal>): string =>
  `/api/routines${suffix}${queryString({
    ...params,
    device: device || undefined,
  })}`;

export const listRoutines = (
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
): Promise<RoutinePage> =>
  apiGet(
    routineUrl("", device, {
      page: 1,
      project_id: params?.project_id || undefined,
      enabled: params?.enabled != null ? (params.enabled ? "true" : "false") : undefined,
      limit: params?.limit || undefined,
      cursor: params?.cursor || undefined,
      q: params?.q || undefined,
      cwd: params?.cwd || undefined,
      outcome: params?.outcome === "failed" ? "failed" : undefined,
      runs: params?.runs ? 1 : undefined,
    }),
  );

export const getRoutine = (id: string, device?: string): Promise<Routine> =>
  apiGet(routineUrl(`/${enc(id)}`, device));

export const createRoutine = (body: CreateRoutineBody, device?: string): Promise<Routine> =>
  apiSend("POST", routineUrl("", device), body);

export const patchRoutine = (
  id: string,
  body: PatchRoutineBody,
  device?: string,
): Promise<Routine> => apiSend("PATCH", routineUrl(`/${enc(id)}`, device), body);

export const previewRoutine = (recurrence: string): Promise<RoutinePreview> =>
  apiSend("POST", "/api/routines/preview", { recurrence });

export const deleteRoutine = (id: string, device?: string): Promise<void> =>
  apiDelete(routineUrl(`/${enc(id)}`, device));

export const runRoutineNow = (id: string, device?: string): Promise<Task> =>
  apiSend("POST", routineUrl(`/${enc(id)}/run-now`, device));

export const getRoutineUnreadCount = (device?: string): Promise<{ count: number }> =>
  apiGet(routineUrl("/unread-count", device));

export const markRoutineRunRead = (taskId: string, device?: string): Promise<Task> =>
  apiSend("POST", routineUrl(`/runs/${enc(taskId)}/read`, device));

export const markAllRoutineRunsRead = (device?: string): Promise<{ marked: number }> =>
  apiSend("POST", routineUrl("/mark-all-read", device));

export const getA2ATask = (id: string): Promise<A2ATask> => apiGet(`/a2a/v1/tasks/${enc(id)}`);

/** Definitions only need scheduling state on a run read, not another prompt copy. */
const ROUTINE_FEED_PAGE = 50;

export const listRoutineRuns = (
  limit = ROUTINE_FEED_PAGE,
  device?: string,
  cursor = "",
  routineId = "",
): Promise<RoutinePage> =>
  apiGet(
    routineUrl("", device, {
      page: 1,
      limit: 1,
      runs: 1,
      runs_limit: limit,
      runs_cursor: cursor || undefined,
      routine_id: routineId || undefined,
    }),
  );

export const decideApproval = (id: string, decision: "approved" | "denied"): Promise<Approval> => {
  const body: ApprovalDecisionRequest = { decision };
  return apiSend("POST", `/api/approvals/${enc(id)}/decision`, body);
};

export const recentCwds = (): Promise<string[]> => apiGet("/api/recent-cwds");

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

export const machineDirs = (device: string | undefined, path: string): Promise<MachineDirs> =>
  apiGet(machineUrl(device, "/dirs"), path ? { path } : undefined);

/** The branches one repository has, as one machine sees them. */
export type MachineRepoBranches = {
  clone_url: string;
  /** Where a session starts when nobody picks a branch. */
  default_branch?: string;
  branches?: string[];
  truncated?: boolean;
};

export const machineRepoBranches = (
  device: string | undefined,
  repo: string,
): Promise<MachineRepoBranches> => apiGet(machineUrl(device, "/repo/branches"), { repo });

/** Where one machine put a repository it fetched. */
export type PreparedRepo = {
  /** An absolute path inside that machine's roots, ready to be a cwd. */
  path: string;
  /** What is checked out there, which is not always what was asked for. */
  branch?: string;
  /** This call is what fetched it, as opposed to finding it already there. */
  cloned?: boolean;
};

export const prepareMachineRepo = (
  device: string | undefined,
  repo: string,
  branch?: string,
): Promise<PreparedRepo> =>
  apiSend("POST", machineUrl(device, "/repo/prepare"), { repo, branch: branch ?? "" });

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

export const listGitBranches = (cwd: string, device?: string): Promise<GitBranchStatus> => {
  const id = (device ?? "").trim();
  return apiGet("/api/git/branches", { cwd, device: id || undefined });
};

export const checkoutGitBranch = (
  cwd: string,
  branch: string,
  device?: string,
): Promise<{ cwd: string; current: string }> => {
  const id = (device ?? "").trim();
  return apiSend("POST", "/api/git/checkout", id ? { cwd, branch, device: id } : { cwd, branch });
};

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

const UPLOAD_CREDENTIALS: RequestCredentials = "same-origin";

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

export const getUsageLimits = (): Promise<AgentLimitStatus[]> => apiGet("/api/usage/limits");

export const getSettings = (): Promise<Settings> => apiGet("/api/settings");

export const updateSettings = (body: SettingsUpdate): Promise<Settings> =>
  apiSend("PUT", "/api/settings", body);

export const refreshRelayPairing = (): Promise<Settings> => apiSend("POST", "/api/relay/pairing");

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

export const startCloudflareOAuth = (): Promise<CloudflareOAuthStart> =>
  apiSend("POST", "/api/cloudflare/oauth/start");

export const listCloudflareAccounts = (): Promise<{ accounts: CloudflareAccount[] }> =>
  apiGet("/api/cloudflare/accounts");

export const listCloudflareZones = (accountID?: string): Promise<{ zones: CloudflareZone[] }> =>
  apiGet("/api/cloudflare/zones", accountID ? { account_id: accountID } : undefined);

export const deployCloudflareRelay = (body: {
  account_id?: string;
  script_name?: string;
}): Promise<Settings> => apiSend("POST", "/api/cloudflare/relay/deploy", body);

export const bindCloudflareRelayDomain = (body: {
  account_id?: string;
  zone_id?: string;
  hostname?: string;
  script_name?: string;
}): Promise<Settings> => apiSend("POST", "/api/cloudflare/relay/domain", body);

export type AgentSession = {
  id: string;
  agent_id: string;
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
  truncated?: boolean;
};

export type AgentSessionHistoryPage = {
  items: AgentSessionHistoryItem[];
  next_cursor?: string;
  prev_cursor?: string;
  source_rev?: string;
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

const agentSessionQuery = (params?: {
  agent?: string;
  q?: string;
  cwd?: string;
  linked?: boolean;
  limit?: number;
  before?: string;
}): Record<string, QueryVal> => ({
  agent: params?.agent || undefined,
  q: params?.q?.trim() || undefined,
  cwd: params?.cwd || undefined,
  linked: params?.linked !== undefined ? String(params.linked) : undefined,
  limit: params?.limit || undefined,
  before: params?.before || undefined,
});

export const listAgentSessions = (params?: {
  agent?: string;
  q?: string;
  cwd?: string;
  linked?: boolean;
  limit?: number;
}): Promise<AgentSession[]> => apiGet("/api/agent-sessions", agentSessionQuery(params));

export const listAgentSessionsPage = (params?: {
  agent?: string;
  q?: string;
  cwd?: string;
  linked?: boolean;
  limit?: number;
  before?: string;
}): Promise<AgentSessionListPage> => apiGet("/api/agent-sessions/page", agentSessionQuery(params));

export const getAgentSession = (id: string): Promise<AgentSession> =>
  apiGet(`/api/agent-sessions/${enc(id)}`);

export type AgentSessionImportResult = {
  imported: number;
  providers: Record<string, number>;
  errors?: Record<string, string>;
  truncated?: boolean;
};

let agentSessionImportTail: Promise<void> = Promise.resolve();
const agentSessionImportInFlight = new Map<string, Promise<AgentSessionImportResult>>();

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
  if (existing) return existing;
  const body: { agents?: string[]; device_id?: string } = {};
  if (agents?.length) body.agents = agents;
  if (deviceId?.trim()) body.device_id = deviceId.trim();
  const promise = agentSessionImportTail.then(() =>
    apiSend<AgentSessionImportResult>("POST", "/api/agent-sessions/import", body),
  );
  agentSessionImportInFlight.set(key, promise);
  agentSessionImportTail = promise.then(
    () => undefined,
    () => undefined,
  );
  void promise.finally(() => {
    if (agentSessionImportInFlight.get(key) === promise) {
      agentSessionImportInFlight.delete(key);
    }
  });
  return promise;
}

export const getAgentSessionHistory = (
  id: string,
  params?: { cursor?: string; before?: string; tail?: boolean; limit?: number },
): Promise<AgentSessionHistoryPage> =>
  apiGet(`/api/agent-sessions/${enc(id)}/history`, {
    cursor: params?.cursor || undefined,
    before: params?.before || undefined,
    tail: params?.tail ? "true" : undefined,
    limit: params?.limit || undefined,
  });

export const attachAgentSession = (
  id: string,
  body: {
    task_id?: string;
    prompt?: string;
    cwd?: string;
    title?: string;
    permission_mode?: string;
  },
): Promise<{ task: Task; binding: AgentSessionBinding }> =>
  apiSend("POST", `/api/agent-sessions/${enc(id)}/attach`, body);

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
};

export const listProviders = (): Promise<ProvidersResponse> => apiGet("/api/providers");

export const createProvider = (body: ProviderWrite): Promise<ProvidersResponse> =>
  apiSend("POST", "/api/providers", body);

export const updateProvider = (id: string, body: ProviderWrite): Promise<ProvidersResponse> =>
  apiSend("PUT", `/api/providers/${enc(id)}`, body);

export const deleteProvider = (id: string): Promise<ProvidersResponse> =>
  apiDelete(`/api/providers/${enc(id)}`);

export const activateProvider = (id: string): Promise<ProvidersResponse> =>
  apiSend("POST", `/api/providers/${enc(id)}/activate`);

export type ProviderModelsQuery = {
  id?: string;
  kind?: string;
  base_url: string;
  api_key?: string;
};

/** Discovers models the provider's base_url supports (GET {base_url}/models). */
export const listProviderModels = (body: ProviderModelsQuery): Promise<{ models: string[] }> =>
  apiSend("POST", "/api/providers/models", body);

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
export const testNotify = (channel?: "desktop" | "all"): Promise<NotifyTestResponse> =>
  apiSend("POST", "/api/notify/test", channel ? { channel } : undefined);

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

export const listPushDevices = (): Promise<PushDevicesResponse> => apiGet("/api/push/devices");

export const registerPushDevice = (body: PushDeviceRegistration): Promise<{ id: string }> =>
  apiSend("POST", "/api/push/devices", body);

export const deletePushDevice = (id: string, headers?: HeadersInit): Promise<void> =>
  apiDelete(`/api/push/devices/${enc(id)}`, headers);

export type PushTestResponse = NotifyTestResponse & {
  configured: boolean;
  /** The node deleted this row because Apple will never accept the token. */
  expired?: boolean;
};

/** POST /api/push/devices/test — one explicit send to one registered phone. */
export const testPushDevice = (id: string): Promise<PushTestResponse> =>
  apiSend("POST", "/api/push/devices/test", { id });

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
  context_window?: number;
} & UsageTotals;

export type UsageContext = {
  tokens: number;
  model: string;
};

export const getTaskUsage = (id: string): Promise<TaskUsage> => apiGet(taskUrl(id, "/usage"));

export const getUsageSummary = (days = 30): Promise<UsageRow[]> =>
  apiGet("/api/usage/summary", { days });

export type EventStreamOptions = {
  onMessage: (msg: WSMessage) => void;
  /** Fired when a stream opens, including after a reconnect. */
  onOpen?: () => void;
  onStatus?: (status: "connecting" | "connected" | "disconnected") => void;
  onUnavailable?: () => void;
};

/** How long the stream may stay silent before it is considered broken. */
const STREAM_FIRST_BYTE_TIMEOUT = 5_000;
const STREAM_IDLE_TIMEOUT = 45_000;
/** Attempts that never deliver a byte before we stop trying. */
const STREAM_MAX_BARREN_ATTEMPTS = 2;

export function streamEvents(opts: EventStreamOptions): () => void {
  let stopped = false;
  let attempt = 0;
  let barrenAttempts = 0;
  let everOpened = false;
  let retry: ReturnType<typeof setTimeout> | null = null;
  let controller: AbortController | null = null;

  const setStatus = (s: "connecting" | "connected" | "disconnected") => {
    opts.onStatus?.(s);
  };

  const scheduleRetry = () => {
    if (stopped) return;
    const delay = Math.min(15_000, 1000 * 2 ** Math.min(attempt, 4));
    attempt += 1;
    retry = setTimeout(run, delay);
  };

  const run = async () => {
    if (stopped) return;
    setStatus("connecting");
    controller = new AbortController();
    const headers = authHeaders({ Accept: "text/event-stream" });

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
        stopped = true;
        setStatus("disconnected");
        notifyUnauthorized();
        return;
      }
      if (!res.ok || !res.body) throw new Error(`stream failed: ${res.status}`);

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

export const listTerminalProfiles = (): Promise<{
  profiles: TerminalProfile[];
  default_profile_id: string;
}> => apiGet("/api/terminal/profiles");

export const listTerminalSessions = (): Promise<TerminalSession[]> =>
  apiGet("/api/terminal/sessions");

export const createTerminalSession = (body: CreateTerminalSessionBody): Promise<TerminalSession> =>
  apiSend("POST", "/api/terminal/sessions", body);

export const deleteTerminalSession = (id: string): Promise<void> =>
  apiDelete(`/api/terminal/sessions/${enc(id)}`);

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
