import { useCallback, useEffect, useState } from "react";
import {
  getMachineTask,
  isTerminal,
  listMachineTaskEvents,
  type Task,
  type TaskEvent,
} from "../api/client";
import { highestContiguousSeq, mergeEventsBySeq } from "../lib/eventStream";

export type RemoteTaskRun = {
  task: Task | null;
  events: TaskEvent[];
  loaded: boolean;
  error: unknown;
  /** Re-read now, after a failed first load. */
  retry: () => void;
};

const POLL_MS = 3000;
const RETRY_MS = 5000;
const EVENT_PAGE = 50;

const EMPTY: RemoteTaskRun = {
  task: null,
  events: [],
  loaded: false,
  error: null,
  retry: () => undefined,
};

export function useRemoteTaskRun(device: string, id: string): RemoteTaskRun {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<Omit<RemoteTaskRun, "retry">>({
    task: null,
    events: [],
    loaded: false,
    error: null,
  });

  const retry = useCallback(() => setAttempt((n) => n + 1), []);

  useEffect(() => {
    if (!device || !id) {
      setState({ task: null, events: [], loaded: false, error: null });
      return;
    }
    let live = true;
    let timer: number | undefined;
    let running = false;
    let events: TaskEvent[] = [];
    let cursor = 0;
    setState({ task: null, events: [], loaded: false, error: null });

    const schedule = (delay: number) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void load(), delay);
    };

    const load = async () => {
      if (running || !live) return;
      running = true;
      try {
        const task = await getMachineTask(device, id);
        let page: TaskEvent[] = [];
        do {
          const before = cursor;
          page = await listMachineTaskEvents(device, id, cursor, EVENT_PAGE);
          if (!live) return;
          events = mergeEventsBySeq(events, page);
          cursor = highestContiguousSeq(events);
          if (!isTerminal(task.status) || page.length < EVENT_PAGE || cursor === before) {
            break;
          }
        } while (live);
        if (!live) return;
        setState({ task, events, loaded: true, error: null });
        if (!isTerminal(task.status)) schedule(POLL_MS);
      } catch (e) {
        if (!live) return;
        setState((prev) => ({ ...prev, error: e }));
        schedule(RETRY_MS);
      } finally {
        running = false;
      }
    };

    void load();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [device, id, attempt]);

  if (!device || !id) return EMPTY;
  return { ...state, retry };
}
