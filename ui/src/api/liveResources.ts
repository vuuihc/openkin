import {
  getTask,
  listApprovals,
  listEvents,
  listTasks,
  listUserQuestions,
  type Approval,
  type Task,
  type TaskEvent,
  type UserQuestion,
  type WSMessage,
} from "./client";
import { hasSequenceGap, highestContiguousSeq, mergeEventsBySeq } from "../lib/eventStream";

export type TaskListParams = {
  status?: string;
  limit?: number;
  before?: string;
  q?: string;
  /** One routine's runs; `routine_id` on the wire. */
  routineId?: string;
  /** The archive view: archived rows instead of live ones. */
  archived?: boolean;
};

type Resource<T> = {
  data: T;
  loading: boolean;
  error: unknown;
  loaded: boolean;
};

export type TaskListResource = Resource<Task[]> & {
  pageFull: boolean;
};

export type TaskDetailResource = Resource<{
  task: Task | null;
  events: TaskEvent[];
  deleted: boolean;
}>;

export type TaskEventReset = {
  taskId: string;
  lease: number;
  revision: number;
  eventEpoch: number;
  speculativeEventEpoch: number;
  events: TaskEvent[];
};

export type LiveResourceState = {
  taskLists: Readonly<Record<string, TaskListResource>>;
  pending: Resource<{
    approvals: Approval[];
    questions: UserQuestion[];
  }>;
  taskDetails: Readonly<Record<string, TaskDetailResource>>;
};

export type LiveResourceAPI = {
  listTasks: typeof listTasks;
  getTask: typeof getTask;
  listEvents: typeof listEvents;
  listApprovals: typeof listApprovals;
  listUserQuestions: typeof listUserQuestions;
};

const EMPTY_EVENTS: TaskEvent[] = [];
const EMPTY_TASK_LIST: TaskListResource = {
  data: [],
  loading: false,
  error: null,
  loaded: false,
  pageFull: false,
};
const EMPTY_TASK_DETAIL: TaskDetailResource = {
  data: { task: null, events: EMPTY_EVENTS, deleted: false },
  loading: false,
  error: null,
  loaded: false,
};

function sortTasks(tasks: Iterable<Task>, limit?: number): Task[] {
  const sorted = Array.from(tasks).sort((a, b) => b.created_at - a.created_at);
  return limit ? sorted.slice(0, limit) : sorted;
}

function effectiveTaskLimit(params: TaskListParams): number {
  const asked = params.limit ?? 50;
  return asked <= 0 ? 50 : Math.min(asked, 200);
}

function taskMatches(task: Task, params: TaskListParams): boolean {
  if (params.status && task.status !== params.status) return false;
  if (params.routineId && task.routine_id !== params.routineId) return false;
  if (params.before && task.id >= params.before) return false;
  if (params.archived ? !task.archived_at : Boolean(task.archived_at)) return false;
  const query = params.q?.trim().toLowerCase();
  if (!query) return true;
  return [task.title, task.prompt, task.cwd, task.agent, task.id]
    .filter(Boolean)
    .join("\n")
    .toLowerCase()
    .includes(query);
}

export function taskListKey(params: TaskListParams): string {
  return JSON.stringify({
    status: params.status ?? "",
    limit: params.limit ?? 0,
    before: params.before ?? "",
    q: params.q?.trim() ?? "",
    routineId: params.routineId ?? "",
    archived: params.archived ?? false,
  });
}

function upsertSorted<T extends { id: string }>(
  items: readonly T[],
  incoming: T,
  include: boolean,
  compare: (a: T, b: T) => number,
): T[] {
  const next = items.filter((item) => item.id !== incoming.id);
  if (include) next.push(incoming);
  return next.sort(compare);
}

function omitRecordKey<T>(record: Readonly<Record<string, T>>, key: string): Record<string, T> {
  const copy = { ...record };
  delete copy[key];
  return copy;
}

function reconcilePending<T extends { id: string }>(
  result: PromiseSettledResult<T[]>,
  fallback: readonly T[],
  revisions: Map<string, number>,
  startedAt: number,
  isPending: (item: T) => boolean,
  compare: (a: T, b: T) => number,
): T[] {
  const map = new Map(
    (result.status === "fulfilled" ? result.value : fallback).map((item) => [item.id, item]),
  );
  for (const [id, changedAt] of revisions) {
    if (changedAt <= startedAt) continue;
    const current = fallback.find((item) => item.id === id);
    if (current && isPending(current)) map.set(id, current);
    else map.delete(id);
  }
  return Array.from(map.values()).sort(compare);
}

const compareDesc = (a: { created_at: number }, b: { created_at: number }) =>
  b.created_at - a.created_at;
const compareAsc = (a: { created_at: number }, b: { created_at: number }) =>
  a.created_at - b.created_at;
const isPendingApproval = (item: Approval) => item.decision === "pending";
const isPendingQuestion = (item: UserQuestion) => item.status === "pending";

export class LiveResourceStore {
  private state: LiveResourceState = {
    taskLists: {},
    pending: { data: { approvals: [], questions: [] }, loading: false, error: null, loaded: false },
    taskDetails: {},
  };

  private readonly listeners = new Set<() => void>();
  private readonly api: LiveResourceAPI;
  private revision = 0;
  private readonly taskRevisions = new Map<string, number>();
  private readonly eventRevisions = new Map<string, Map<number, number>>();
  private readonly eventEpochs = new Map<string, number>();
  private readonly speculativeEventResets = new Map<string, TaskEventReset>();
  private readonly approvalRevisions = new Map<string, number>();
  private readonly questionRevisions = new Map<string, number>();
  private readonly tasksById = new Map<string, Task>();
  private readonly deletedTasks = new Set<string>();
  private readonly taskListRegistrations = new Map<
    string,
    { params: TaskListParams; count: number }
  >();
  private readonly taskRegistrations = new Map<string, { count: number; lease: number }>();
  private nextTaskLease = 0;
  private pendingRegistrations = 0;
  private readonly inflight = new Map<string, { lease?: number; promise: Promise<void> }>();

  constructor(api: LiveResourceAPI) {
    this.api = api;
  }

  getSnapshot = (): LiveResourceState => this.state;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getTaskList(key: string): TaskListResource {
    return this.state.taskLists[key] ?? EMPTY_TASK_LIST;
  }

  getTaskDetail(taskId: string): TaskDetailResource {
    return this.state.taskDetails[taskId] ?? EMPTY_TASK_DETAIL;
  }

  acquireTaskList(params: TaskListParams): () => void {
    const key = taskListKey(params);
    const registration = this.taskListRegistrations.get(key);
    this.taskListRegistrations.set(key, { params, count: (registration?.count ?? 0) + 1 });
    if (!registration) void this.refreshTaskList(params);
    return () => {
      const current = this.taskListRegistrations.get(key);
      if (!current) return;
      if (current.count > 1) {
        this.taskListRegistrations.set(key, { ...current, count: current.count - 1 });
        return;
      }
      this.taskListRegistrations.delete(key);
      if (key in this.state.taskLists) {
        this.commitState({ taskLists: omitRecordKey(this.state.taskLists, key) });
      }
    };
  }

  acquirePending(): () => void {
    this.pendingRegistrations += 1;
    if (this.pendingRegistrations === 1) void this.refreshPending();
    return () => {
      this.pendingRegistrations = Math.max(0, this.pendingRegistrations - 1);
    };
  }

  acquireTask(taskId: string): () => void {
    const registration = this.taskRegistrations.get(taskId);
    const lease = registration?.lease ?? ++this.nextTaskLease;
    this.taskRegistrations.set(taskId, { count: (registration?.count ?? 0) + 1, lease });
    if (!registration) void this.refreshTask(taskId);
    return () => {
      const current = this.taskRegistrations.get(taskId);
      if (!current || current.lease !== lease) return;
      if (current.count > 1) {
        this.taskRegistrations.set(taskId, { ...current, count: current.count - 1 });
        return;
      }
      this.taskRegistrations.delete(taskId);
      this.eventRevisions.delete(taskId);
      this.eventEpochs.delete(taskId);
      this.speculativeEventResets.delete(taskId);
      this.inflight.delete(`task:${taskId}`);
      this.inflight.delete(`recover:${taskId}`);
      if (taskId in this.state.taskDetails) {
        this.commitState({ taskDetails: omitRecordKey(this.state.taskDetails, taskId) });
      }
    };
  }

  applyChangesSince(
    startedAt: number,
    tasks: readonly Task[],
    deleted: readonly string[],
  ): WSMessage[] {
    const applied: WSMessage[] = [];
    const apply = (id: string, message: WSMessage) => {
      if ((this.taskRevisions.get(id) ?? 0) > startedAt) return;
      this.applyMessage(message);
      applied.push(message);
    };
    for (const task of tasks) apply(task.id, { kind: "task_update", data: task });
    for (const id of deleted) apply(id, { kind: "task_deleted", data: { id } });
    return applied;
  }

  async refreshOpenDetails(taskIds?: readonly string[]): Promise<void> {
    const ids = taskIds
      ? taskIds.filter((id) => this.taskRegistrations.has(id))
      : [...this.taskRegistrations.keys()];
    await Promise.allSettled(ids.map((id) => this.refreshTask(id, true)));
  }

  applyMessage(message: WSMessage): void {
    const revision = ++this.revision;
    switch (message.kind) {
      case "task_update":
        this.applyTaskUpdate(message.data, revision);
        break;
      case "task_deleted":
        this.applyTaskDeletion(message.data.id, revision);
        break;
      case "event":
        this.applyTaskEvent(message.data, revision);
        break;
      case "approval_update":
        this.applyApprovalUpdate(message.data, revision);
        break;
      case "user_question_update":
        this.applyQuestionUpdate(message.data, revision);
        break;
    }
  }

  currentRevision(): number {
    return this.revision;
  }

  applyTaskSnapshot(task: Task, requestRevision: number): void {
    if ((this.taskRevisions.get(task.id) ?? 0) > requestRevision) return;
    this.applyTaskUpdate(task, ++this.revision, true);
  }

  taskSnapshot(taskId: string): Task | null | undefined {
    if (this.deletedTasks.has(taskId)) return null;
    return this.tasksById.get(taskId);
  }

  patchTask(taskId: string, patch: Partial<Task>): void {
    const current = this.state.taskDetails[taskId]?.data.task ?? this.tasksById.get(taskId);
    if (!current) return;
    this.applyTaskUpdate({ ...current, ...patch }, ++this.revision);
  }

  resetTaskEvents(taskId: string): TaskEventReset {
    const revision = ++this.revision;
    const detail = this.getTaskDetail(taskId);
    const eventEpoch = this.eventEpochs.get(taskId) ?? 0;
    const speculativeEventEpoch = eventEpoch + 1;
    const reset = {
      taskId,
      lease: this.taskRegistrations.get(taskId)?.lease ?? 0,
      revision,
      eventEpoch,
      speculativeEventEpoch,
      events: detail.data.events,
    };
    this.speculativeEventResets.set(taskId, reset);
    this.inflight.delete(`task:${taskId}`);
    this.clearEventEpochState(taskId, speculativeEventEpoch, false);
    this.patchTaskDetail(taskId, { events: [] });
    return reset;
  }

  restoreTaskEvents(reset: TaskEventReset): boolean {
    const detail = this.state.taskDetails[reset.taskId];
    if (
      !detail ||
      !this.isCurrentTaskLease(reset.taskId, reset.lease) ||
      (this.eventEpochs.get(reset.taskId) ?? 0) !== reset.speculativeEventEpoch ||
      (this.taskRevisions.get(reset.taskId) ?? 0) > reset.revision ||
      (this.eventRevisions.get(reset.taskId)?.size ?? 0) > 0 ||
      detail.data.events.length > 0
    ) {
      return false;
    }
    this.eventEpochs.set(reset.taskId, reset.eventEpoch);
    this.speculativeEventResets.delete(reset.taskId);
    this.eventRevisions.set(
      reset.taskId,
      new Map(reset.events.map((event) => [event.seq, reset.revision])),
    );
    this.patchTaskDetail(reset.taskId, { events: reset.events });
    return true;
  }

  replaceTaskEvents(
    taskId: string,
    events: TaskEvent[],
    requestRevision = this.revision,
    expectedEpoch = this.eventEpochs.get(taskId) ?? 0,
  ): void {
    if ((this.eventEpochs.get(taskId) ?? 0) !== expectedEpoch) return;
    const detail = this.getTaskDetail(taskId);
    const bySeq = new Map(
      events.filter((e) => e.event_epoch === expectedEpoch).map((e) => [e.seq, e]),
    );
    const revisions = this.eventRevisions.get(taskId);
    for (const event of detail.data.events) {
      if ((revisions?.get(event.seq) ?? 0) > requestRevision) {
        bySeq.set(event.seq, event);
      }
    }
    this.patchTaskDetail(taskId, {
      events: Array.from(bySeq.values()).sort((a, b) => a.seq - b.seq),
    });
  }

  private async runInflight(
    key: string,
    fn: () => Promise<void>,
    opts?: {
      lease?: number;
      forceAfterInflight?: boolean;
      rerun?: () => Promise<void>;
      onFinally?: () => void;
    },
  ): Promise<void> {
    const existing = this.inflight.get(key);
    const leaseValid = () =>
      opts?.lease === undefined ||
      this.isCurrentTaskLease(key.split(":").slice(1).join(":"), opts.lease);
    if (existing && existing.lease === opts?.lease) {
      if (!opts?.forceAfterInflight) return existing.promise;
      await existing.promise;
      return leaseValid() && opts?.rerun ? opts.rerun() : undefined;
    }
    if (existing) this.inflight.delete(key);
    if (!leaseValid()) return;
    const entry: { lease?: number; promise: Promise<void> } = {
      lease: opts?.lease,
      promise: Promise.resolve(),
    };
    entry.promise = fn().finally(() => {
      if (this.inflight.get(key) === entry) this.inflight.delete(key);
      opts?.onFinally?.();
    });
    this.inflight.set(key, entry);
    return entry.promise;
  }

  async refreshTaskList(params: TaskListParams, forceAfterInflight = false): Promise<void> {
    const key = taskListKey(params);
    return this.runInflight(
      `list:${key}`,
      async () => {
        const requiresRegistration = this.taskListRegistrations.has(key);
        const startedAt = this.revision;
        this.commitTaskList(key, { ...this.getTaskList(key), loading: true, error: null });
        try {
          const snapshot = await this.api.listTasks(params);
          if (requiresRegistration && !this.taskListRegistrations.has(key)) return;
          const next = new Map(snapshot.map((task) => [task.id, task]));
          for (const task of snapshot) {
            const previousEpoch = this.currentTaskEpoch(task.id);
            if ((this.taskRevisions.get(task.id) ?? 0) <= startedAt && this.acceptTaskEpoch(task)) {
              this.tasksById.set(task.id, task);
              this.deletedTasks.delete(task.id);
              if ((task.event_epoch ?? 0) > previousEpoch && this.taskRegistrations.has(task.id)) {
                void this.refreshTask(task.id, true);
              }
            }
          }
          for (const [id, changedAt] of this.taskRevisions) {
            if (changedAt <= startedAt) continue;
            const current = this.tasksById.get(id);
            if (!current || this.deletedTasks.has(id) || !taskMatches(current, params)) {
              next.delete(id);
            } else {
              next.set(id, current);
            }
          }
          this.commitTaskList(key, {
            data: sortTasks(next.values(), params.limit),
            loading: false,
            error: null,
            loaded: true,
            pageFull: snapshot.length >= effectiveTaskLimit(params),
          });
        } catch (error: unknown) {
          if (requiresRegistration && !this.taskListRegistrations.has(key)) return;
          this.commitTaskList(key, {
            ...this.getTaskList(key),
            loading: false,
            error,
            loaded: true,
          });
        }
      },
      { forceAfterInflight, rerun: () => this.refreshTaskList(params) },
    );
  }

  async refreshPending(forceAfterInflight = false): Promise<void> {
    return this.runInflight(
      "pending",
      async () => {
        const startedAt = this.revision;
        this.commitState({ pending: { ...this.state.pending, loading: true, error: null } });
        const [approvalResult, questionResult] = await Promise.allSettled([
          this.api.listApprovals("pending"),
          this.api.listUserQuestions("pending"),
        ]);
        const { approvals, questions } = this.state.pending.data;
        const { approvalRevisions: ar, questionRevisions: qr } = this;
        this.commitState({
          pending: {
            data: {
              approvals: reconcilePending(
                approvalResult,
                approvals,
                ar,
                startedAt,
                isPendingApproval,
                compareDesc,
              ),
              questions: reconcilePending(
                questionResult,
                questions,
                qr,
                startedAt,
                isPendingQuestion,
                compareAsc,
              ),
            },
            loading: false,
            error:
              approvalResult.status === "rejected"
                ? approvalResult.reason
                : questionResult.status === "rejected"
                  ? questionResult.reason
                  : null,
            loaded: true,
          },
        });
      },
      { forceAfterInflight, rerun: () => this.refreshPending() },
    );
  }

  async refreshTask(taskId: string, forceAfterInflight = false): Promise<void> {
    const lease = this.taskRegistrations.get(taskId)?.lease;
    if (lease === undefined) return;
    return this.runInflight(
      `task:${taskId}`,
      async () => {
        const startedAt = this.revision;
        const eventEpoch = this.eventEpochs.get(taskId) ?? 0;
        const current = this.getTaskDetail(taskId);
        const cursor = highestContiguousSeq(current.data.events);
        this.setTaskDetail(taskId, { ...current, loading: true, error: null });
        try {
          const { task, events } = await this.fetchConfirmedTask(taskId, cursor, eventEpoch);
          if (!this.isCurrentTaskLease(taskId, lease)) return;
          const incomingEpoch = task.event_epoch ?? 0;
          const currentEpoch = this.eventEpochs.get(taskId) ?? 0;
          this.settleSpeculation(taskId, incomingEpoch);
          if (incomingEpoch < currentEpoch) {
            const reset = this.speculativeEventResets.get(taskId);
            const canReject =
              reset?.lease === lease &&
              startedAt >= reset.revision &&
              reset.eventEpoch === incomingEpoch &&
              reset.speculativeEventEpoch === currentEpoch &&
              (this.taskRevisions.get(taskId) ?? 0) <= reset.revision &&
              (this.eventRevisions.get(taskId)?.size ?? 0) === 0;
            if (!canReject) return;
            this.eventEpochs.set(taskId, incomingEpoch);
            this.eventRevisions.delete(taskId);
            this.speculativeEventResets.delete(taskId);
          }
          if (incomingEpoch < (this.eventEpochs.get(taskId) ?? 0) || !this.acceptTaskEpoch(task)) {
            return;
          }
          const latest = this.getTaskDetail(taskId);
          const taskChanged = (this.taskRevisions.get(taskId) ?? 0) > startedAt;
          this.setTaskDetail(taskId, {
            data: {
              task: taskChanged ? latest.data.task : task,
              events: mergeEventsBySeq(latest.data.events, events),
              deleted: taskChanged ? latest.data.deleted : false,
            },
            loading: false,
            error: null,
            loaded: true,
          });
          if (!taskChanged) {
            this.tasksById.set(taskId, task);
            this.deletedTasks.delete(taskId);
          }
        } catch (error: unknown) {
          if (
            this.isCurrentTaskLease(taskId, lease) &&
            (this.eventEpochs.get(taskId) ?? 0) === eventEpoch
          ) {
            this.setTaskDetail(taskId, {
              ...this.getTaskDetail(taskId),
              loading: false,
              error,
              loaded: true,
            });
          }
        }
      },
      { lease, forceAfterInflight, rerun: () => this.refreshTask(taskId) },
    );
  }

  private async fetchConfirmedTask(
    taskId: string,
    cursor: number,
    eventEpoch: number,
  ): Promise<{ task: Task; events: TaskEvent[] }> {
    let task = await this.api.getTask(taskId);
    let snapshotEpoch = task.event_epoch ?? 0;
    let events = await this.api.listEvents(taskId, snapshotEpoch === eventEpoch ? cursor : 0);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const confirmed = await this.api.getTask(taskId);
      const confirmedEpoch = confirmed.event_epoch ?? 0;
      task = confirmed;
      if (confirmedEpoch === snapshotEpoch) return { task, events };
      snapshotEpoch = confirmedEpoch;
      events = await this.api.listEvents(taskId, 0);
    }
    throw new Error(
      events.some((event) => event.event_epoch !== snapshotEpoch)
        ? "task events changed epoch during refresh"
        : "task event epoch changed during refresh",
    );
  }

  private isCurrentTaskLease(taskId: string, lease: number): boolean {
    return this.taskRegistrations.get(taskId)?.lease === lease;
  }

  private settleSpeculation(taskId: string, incomingEpoch: number): void {
    const reset = this.speculativeEventResets.get(taskId);
    if (reset && incomingEpoch >= reset.speculativeEventEpoch) {
      this.speculativeEventResets.delete(taskId);
    }
  }

  private clearEventEpochState(taskId: string, epoch: number, clearDetailEvents = true): void {
    this.eventEpochs.set(taskId, epoch);
    this.eventRevisions.delete(taskId);
    this.inflight.delete(`recover:${taskId}`);
    if (!clearDetailEvents) return;
    const detail = this.state.taskDetails[taskId];
    if (detail) {
      this.state = {
        ...this.state,
        taskDetails: {
          ...this.state.taskDetails,
          [taskId]: { ...detail, data: { ...detail.data, events: [] } },
        },
      };
    }
  }

  private applyTaskUpdate(task: Task, revision: number, seedDetail = false): void {
    const previousEpoch = this.currentTaskEpoch(task.id);
    if (!this.acceptTaskEpoch(task)) return;
    this.settleSpeculation(task.id, task.event_epoch ?? 0);
    this.taskRevisions.set(task.id, revision);
    this.tasksById.set(task.id, task);
    this.deletedTasks.delete(task.id);
    const detail = this.state.taskDetails[task.id];
    const nextDetail: TaskDetailResource | undefined = detail
      ? { ...detail, data: { ...detail.data, task, deleted: false } }
      : seedDetail
        ? {
            data: { task, events: EMPTY_EVENTS, deleted: false },
            loading: false,
            error: null,
            loaded: false,
          }
        : undefined;
    this.commitTaskChange(
      task.id,
      (resource, params) => {
        if (!params) return resource;
        const next = upsertSorted(resource.data, task, taskMatches(task, params), compareDesc);
        return { ...resource, data: params.limit ? next.slice(0, params.limit) : next };
      },
      nextDetail,
    );
    if ((task.event_epoch ?? 0) > previousEpoch && this.taskRegistrations.has(task.id)) {
      void this.refreshTask(task.id, true);
    }
  }

  private currentTaskEpoch(taskId: string): number {
    return (
      this.eventEpochs.get(taskId) ??
      this.state.taskDetails[taskId]?.data.task?.event_epoch ??
      this.tasksById.get(taskId)?.event_epoch ??
      0
    );
  }

  private acceptTaskEpoch(task: Task): boolean {
    const incoming = task.event_epoch ?? 0;
    const current = this.currentTaskEpoch(task.id);
    if (incoming < current) return false;
    if (incoming === current) {
      if (!this.eventEpochs.has(task.id)) this.eventEpochs.set(task.id, incoming);
      return true;
    }
    this.clearEventEpochState(task.id, incoming);
    return true;
  }

  private applyTaskDeletion(taskId: string, revision: number): void {
    this.taskRevisions.set(taskId, revision);
    this.tasksById.delete(taskId);
    this.deletedTasks.add(taskId);
    const detail = this.state.taskDetails[taskId];
    this.commitTaskChange(
      taskId,
      (resource) => ({ ...resource, data: resource.data.filter((task) => task.id !== taskId) }),
      detail ? { ...detail, data: { ...detail.data, task: null, deleted: true } } : undefined,
    );
  }

  private commitTaskChange(
    taskId: string,
    mapList: (resource: TaskListResource, params: TaskListParams | undefined) => TaskListResource,
    nextDetail: TaskDetailResource | undefined,
  ): void {
    const taskLists: Record<string, TaskListResource> = {};
    for (const [key, resource] of Object.entries(this.state.taskLists)) {
      taskLists[key] = mapList(resource, this.taskListRegistrations.get(key)?.params);
    }
    this.commitState({
      taskLists,
      ...(nextDetail ? { taskDetails: { ...this.state.taskDetails, [taskId]: nextDetail } } : {}),
    });
  }

  private applyTaskEvent(event: TaskEvent, revision: number): void {
    let detail = this.state.taskDetails[event.task_id];
    if (!detail || !this.taskRegistrations.has(event.task_id)) return;
    const currentEpoch = this.eventEpochs.get(event.task_id) ?? 0;
    if (event.event_epoch < currentEpoch) return;
    if (event.event_epoch > currentEpoch) {
      this.clearEventEpochState(event.task_id, event.event_epoch);
      detail = this.state.taskDetails[event.task_id];
      this.emit();
    }
    this.settleSpeculation(event.task_id, event.event_epoch);
    let revisions = this.eventRevisions.get(event.task_id);
    if (!revisions) {
      revisions = new Map();
      this.eventRevisions.set(event.task_id, revisions);
    }
    if (revisions.has(event.seq)) return;
    revisions.set(event.seq, revision);
    const cursor = highestContiguousSeq(detail.data.events);
    this.patchTaskDetail(event.task_id, { events: mergeEventsBySeq(detail.data.events, [event]) });
    if (hasSequenceGap(cursor, event.seq)) {
      const lease = this.taskRegistrations.get(event.task_id)?.lease;
      if (lease !== undefined) void this.recoverEvents(event.task_id, cursor, lease);
    }
  }

  private async recoverEvents(
    taskId: string,
    cursor: number,
    lease: number,
    attempt = 0,
  ): Promise<void> {
    const epoch = this.eventEpochs.get(taskId) ?? 0;
    const stillValid = () =>
      this.isCurrentTaskLease(taskId, lease) && (this.eventEpochs.get(taskId) ?? 0) === epoch;
    return this.runInflight(
      `recover:${taskId}`,
      async () => {
        try {
          const events = await this.api.listEvents(taskId, cursor);
          if (!stillValid()) return;
          const detail = this.getTaskDetail(taskId);
          this.patchTaskDetail(
            taskId,
            {
              events: mergeEventsBySeq(
                detail.data.events,
                events.filter((e) => e.event_epoch === epoch),
              ),
            },
            { error: null },
          );
        } catch (error: unknown) {
          if (attempt >= 2 && stillValid()) {
            this.setTaskDetail(taskId, { ...this.getTaskDetail(taskId), error });
          }
        }
      },
      {
        lease,
        onFinally: () => {
          const detail = this.state.taskDetails[taskId];
          if (!detail || !stillValid() || attempt >= 2) return;
          const contiguous = highestContiguousSeq(detail.data.events);
          if ((detail.data.events.at(-1)?.seq ?? 0) > contiguous) {
            globalThis.setTimeout(
              () => {
                if (this.isCurrentTaskLease(taskId, lease)) {
                  void this.recoverEvents(taskId, contiguous, lease, attempt + 1);
                }
              },
              250 * 2 ** attempt,
            );
          }
        },
      },
    );
  }

  private applyApprovalUpdate(approval: Approval, revision: number): void {
    this.approvalRevisions.set(approval.id, revision);
    this.commitState({
      pending: {
        ...this.state.pending,
        data: {
          ...this.state.pending.data,
          approvals: upsertSorted(
            this.state.pending.data.approvals,
            approval,
            isPendingApproval(approval),
            compareDesc,
          ),
        },
      },
    });
  }

  private applyQuestionUpdate(question: UserQuestion, revision: number): void {
    this.questionRevisions.set(question.id, revision);
    this.commitState({
      pending: {
        ...this.state.pending,
        data: {
          ...this.state.pending.data,
          questions: upsertSorted(
            this.state.pending.data.questions,
            question,
            isPendingQuestion(question),
            compareAsc,
          ),
        },
      },
    });
  }

  private patchTaskDetail(
    taskId: string,
    dataPatch: Partial<TaskDetailResource["data"]>,
    meta?: Partial<Omit<TaskDetailResource, "data">>,
  ): void {
    const detail = this.getTaskDetail(taskId);
    this.setTaskDetail(taskId, {
      ...detail,
      ...meta,
      data: { ...detail.data, ...dataPatch },
    });
  }

  private commitTaskList(key: string, resource: TaskListResource): void {
    this.commitState({ taskLists: { ...this.state.taskLists, [key]: resource } });
  }

  private setTaskDetail(taskId: string, resource: TaskDetailResource): void {
    this.commitState({ taskDetails: { ...this.state.taskDetails, [taskId]: resource } });
  }

  private commitState(patch: Partial<LiveResourceState>): void {
    this.state = { ...this.state, ...patch };
    this.emit();
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }
}

export const liveResources = new LiveResourceStore({
  listTasks,
  getTask,
  listEvents,
  listApprovals,
  listUserQuestions,
});
