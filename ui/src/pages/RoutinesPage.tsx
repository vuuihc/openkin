import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import {
  ApiError,
  createRoutine,
  deleteRoutine,
  getRoutine,
  isAuthenticated,
  listRoutines,
  patchRoutine,
  runRoutineNow,
  type Routine,
} from "../api/client";
import {
  defaultNextRunLocal,
  parseLocalDateTime,
  toLocalInputValue,
} from "../components/routine/RoutineScheduleFields";
import RoutineEditor, { type FormDraft } from "../components/routine/RoutineEditor";
import RoutineList, {
  ROUTINE_STATUS_FILTERS,
  type RoutineStatusFilter,
} from "../components/routine/RoutineList";
import { directoryOptions } from "../lib/routineDirectories";
import { localTimeZone, serializeRoutineRule, type RoutineRule } from "../lib/routineRecurrence";
import { PageListSkeleton, SlowConnectHint } from "../components/Skeleton";
import Button from "../components/ui/Button";
import SheetSelect from "../components/ui/SheetSelect";
import { getKeyedScroll, setKeyedScroll } from "../lib/sessionScroll";
import { useLeaveGuard } from "../hooks/useLeaveGuard";
import { useMachines } from "../hooks/useMachines";
import { useRoutinePreview } from "../hooks/useRoutinePreview";
import { useSlowHint } from "../hooks/useSlowHint";
import { useT } from "../i18n/react";
import { catalogFor, isRemoteDevice } from "../lib/devices";
import { isPhoneLayout } from "../lib/phoneNavigation";
import {
  machineForRoutineDevice,
  readRoutineDevice,
  resolveRoutineDevice,
  THIS_MACHINE,
  writeRoutineDevice,
} from "../lib/routineDevice";
import {
  getDraftPermissionMode,
  normalizePermissionMode,
  type PermissionMode,
} from "../lib/permissionMode";
import { modelsForAgent } from "../lib/agentModels";
import { DEFAULT_CONVERSATION_MODE, type ConversationMode } from "../lib/routineConversation";
import { routineForm, routinePatch, routineTitle } from "../lib/routineEdit";
import { useAppStore } from "../store/appStore";

export function normalizeRoutineStatus(raw: string | null): RoutineStatusFilter {
  return (ROUTINE_STATUS_FILTERS as readonly string[]).includes(raw ?? "")
    ? (raw as RoutineStatusFilter)
    : "";
}

/** The request parameters one filter pair turns into. */
function routineFilterParams(status: RoutineStatusFilter, cwd: string) {
  const directory = cwd.trim();
  if (status === "failed") {
    return { outcome: "failed" as const, ...(directory ? { cwd: directory } : {}) };
  }
  const enabled: boolean | undefined =
    status === "enabled" ? true : status === "paused" ? false : undefined;
  return {
    ...(enabled !== undefined ? { enabled } : {}),
    ...(directory ? { cwd: directory } : {}),
  };
}

function routineCursorKey(query: string, status: RoutineStatusFilter, cwd: string): string {
  return JSON.stringify([query, status, cwd.trim()]);
}

export default function RoutinesPage() {
  const tr = useT();
  const location = useLocation();
  const navigate = useNavigate();
  const [routines, setRoutines] = useState<Routine[]>([]);
  const [routineQuery, setRoutineQuery] = useState("");
  const [routineCursor, setRoutineCursor] = useState("");
  const routineCursorScope = useRef("");
  const [routineHasMore, setRoutineHasMore] = useState(false);
  const [directoryCwds, setDirectoryCwds] = useState<string[]>([]);
  const [loadingMoreRoutines, setLoadingMoreRoutines] = useState(false);
  const olderRoutinesSeq = useRef(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [loadedDevice, setLoadedDevice] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const pushToast = useAppStore((s) => s.pushToast);
  const reconnectGen = useAppStore((s) => s.reconnectGen);
  const slow = useSlowHint(loading);

  // Create form (mirrors New chat footer controls)
  const [cwd, setCwd] = useState("");
  const [prompt, setPrompt] = useState("");
  const [title, setTitle] = useState("");
  const [permissionMode, setPermissionMode] = useState<PermissionMode>(() =>
    getDraftPermissionMode(),
  );
  const [conversationMode, setConversationMode] =
    useState<ConversationMode>(DEFAULT_CONVERSATION_MODE);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [justCreatedId, setJustCreatedId] = useState<string | null>(null);
  const openDraftRef = useRef<string | null>(null);
  const formFocusFrame = useRef<number | null>(null);
  const [intervalSecs, setIntervalSecs] = useState(86400);
  const [routineRule, setRoutineRule] = useState<RoutineRule | null>(null);
  // The zone the rule's time is expressed in; null = the browser's zone.
  const [ruleZone, setRuleZone] = useState<string | null>(null);
  const [nextRunLocal, setNextRunLocal] = useState(() => defaultNextRunLocal());
  const [agentId, setAgentId] = useState("");
  const [searchParams, setSearchParams] = useSearchParams();
  const status = normalizeRoutineStatus(searchParams.get("status"));
  const cwdFilter = (searchParams.get("cwd") ?? "").trim();
  const [deviceId, setDeviceId] = useState<string>(
    () => searchParams.get("device")?.trim() || readRoutineDevice(),
  );
  const deviceTouched = useRef(false);
  const writingURL = useRef(false);
  const {
    machines,
    agents: localAgents,
    loading: machinesLoading,
    failed: machinesFailed,
  } = useMachines();
  const machine = machineForRoutineDevice(machines, deviceId);
  const machineOffline = !!machine && !machine.isSelf && !machine.online;
  const deviceRef = useRef(deviceId);
  deviceRef.current = deviceId;
  const viewGeneration = useRef(0);
  const renderedDevice = useRef(deviceId);
  if (renderedDevice.current !== deviceId) {
    renderedDevice.current = deviceId;
    viewGeneration.current += 1;
  }
  const currentView = () => ({
    deviceId,
    generation: viewGeneration.current,
  });
  const isCurrentView = (view: { deviceId: string; generation: number }) =>
    view.deviceId === deviceRef.current && view.generation === viewGeneration.current;
  const machineAgents = useMemo(() => catalogFor(machine, localAgents), [machine, localAgents]);
  const [model, setModel] = useState("");
  const [creating, setCreating] = useState(false);
  const formLocked = creating || machineOffline;
  // The routine the form is editing; null means it is creating a new one.
  const [editing, setEditing] = useState<Routine | null>(null);
  const editSeq = useRef(0);
  const formRef = useRef<HTMLElement | null>(null);
  const titleRef = useRef<HTMLInputElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  // The machine whose saved offset this mount has already applied.
  const restoredKey = useRef<string | null>(null);
  const formScrolled = useRef(false);
  const toggleRef = useRef<HTMLButtonElement | null>(null);
  // The create draft an edit temporarily took over (see `closeForm`).
  const createDraftRef = useRef<FormDraft | null>(null);

  const loadSeq = useRef(0);
  const [failedAt, setFailedAt] = useState(0);
  const retryDelay = useRef(15_000);
  const [ownMachineRoutines, setOwnMachineRoutines] = useState<{
    count: number;
    more: boolean;
  } | null>(null);
  const ownMachineSeq = useRef(0);
  const load = useCallback(async () => {
    if (!isAuthenticated()) return;
    if (machinesLoading) return;
    const seq = ++loadSeq.current;
    ++olderRoutinesSeq.current;
    const query = routineQuery.trim() || undefined;
    const filters = routineFilterParams(status, cwdFilter);
    const unfiltered = !query && status === "" && cwdFilter === "";
    try {
      const [rs, all] = await Promise.all([
        listRoutines({ limit: 100, q: query, ...filters }, deviceId),
        unfiltered
          ? Promise.resolve(null)
          : listRoutines({ limit: 100 }, deviceId).catch(() => null),
      ]);
      if (seq !== loadSeq.current) return;
      setRoutines(rs.routines ?? []);
      setLoadedDevice(deviceId);
      const directorySource = unfiltered ? rs : all;
      if (directorySource) {
        setDirectoryCwds((directorySource.routines ?? []).map((r) => r.cwd));
      }
      routineCursorScope.current = routineCursorKey(query ?? "", status, cwdFilter);
      setRoutineCursor(rs.next_cursor ?? "");
      setRoutineHasMore(rs.has_more);
      ++olderRoutinesSeq.current;
      setLoadingMoreRoutines(false);
      setError(null);
      setFailedAt(0);
    } catch (e) {
      if (seq !== loadSeq.current) return;
      setLoadingMoreRoutines(false);
      if (e instanceof ApiError && e.status === 401) return;
      setError(e instanceof Error ? e.message : tr("routines.loadFailed"));
      setFailedAt(Date.now());
    } finally {
      if (seq === loadSeq.current) setLoading(false);
    }
  }, [tr, routineQuery, deviceId, machinesLoading, status, cwdFilter]);

  const loadingRef = useRef(loading);
  loadingRef.current = loading;
  const loadedDeviceRef = useRef(loadedDevice);
  loadedDeviceRef.current = loadedDevice;
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const save = () => {
      if (loadingRef.current || loadedDeviceRef.current !== deviceRef.current) return;
      setKeyedScroll(`routines:${deviceRef.current}`, el.scrollTop);
    };
    el.addEventListener("scroll", save, { passive: true });
    return () => el.removeEventListener("scroll", save);
  }, []);

  useLayoutEffect(() => {
    if (loading || error || loadedDevice !== deviceId) return;
    if (restoredKey.current === deviceId) return;
    restoredKey.current = deviceId;
    if (formScrolled.current) return;
    const el = scrollRef.current;
    if (!el) return;
    const saved = getKeyedScroll(`routines:${deviceId}`);
    if (saved === null || saved <= 0) return;
    el.scrollTop = Math.min(saved, Math.max(0, el.scrollHeight - el.clientHeight));
  }, [loading, error, deviceId, loadedDevice]);

  const consumedStateKey = useRef<string | null>(null);
  useEffect(() => {
    if (consumedStateKey.current === location.key) return;
    consumedStateKey.current = location.key;
    const raw = (location.state as { createdId?: unknown } | null)?.createdId;
    if (typeof raw !== "string" || raw === "") return;
    setJustCreatedId(raw);
    navigate(
      { pathname: location.pathname, search: location.search, hash: location.hash },
      { replace: true, state: null },
    );
  }, [location, navigate]);

  const revealedCreated = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (!justCreatedId || revealedCreated.current === justCreatedId) return;
    if (loading || error || loadedDevice !== deviceId) return;
    if (!routines.some((r) => r.id === justCreatedId)) return;
    const row = scrollRef.current?.querySelector<HTMLElement>('[data-just-created="true"]');
    if (!row) return;
    revealedCreated.current = justCreatedId;
    row.scrollIntoView?.({ block: "nearest" });
  }, [justCreatedId, routines, loading, error, loadedDevice, deviceId]);

  const loadMoreRoutines = async () => {
    const query = routineQuery.trim();
    if (
      !routineCursor ||
      !routineHasMore ||
      loadingMoreRoutines ||
      routineCursorScope.current !== routineCursorKey(query, status, cwdFilter)
    )
      return;
    const view = currentView();
    setLoadingMoreRoutines(true);
    const seq = loadSeq.current;
    const olderSeq = ++olderRoutinesSeq.current;
    try {
      const page = await listRoutines(
        {
          limit: 100,
          cursor: routineCursor,
          q: query || undefined,
          ...routineFilterParams(status, cwdFilter),
        },
        deviceId,
      );
      if (olderSeq !== olderRoutinesSeq.current || seq !== loadSeq.current || !isCurrentView(view))
        return;
      setRoutines((current) => [...current, ...(page.routines ?? [])]);
      setRoutineCursor(page.next_cursor ?? "");
      setRoutineHasMore(page.has_more);
    } catch (e) {
      if (olderSeq !== olderRoutinesSeq.current || seq !== loadSeq.current || !isCurrentView(view))
        return;
      pushToast(e instanceof Error ? e.message : tr("routines.actionFailed"), "error");
    } finally {
      if (olderSeq === olderRoutinesSeq.current && seq === loadSeq.current && isCurrentView(view))
        setLoadingMoreRoutines(false);
    }
  };

  useEffect(() => {
    void load();
  }, [load, reconnectGen]);

  useEffect(() => {
    if (machinesLoading || machinesFailed || deviceTouched.current) return;
    const resolved = resolveRoutineDevice(machines, deviceId);
    if (resolved === deviceId) return;
    setDeviceId(resolved);
    writeRoutineDevice(resolved);
  }, [machinesLoading, machinesFailed, machines, deviceId]);

  useEffect(() => {
    const seq = ++ownMachineSeq.current;
    if (machinesLoading || machinesFailed || machine?.isSelf) {
      setOwnMachineRoutines(null);
      return;
    }
    let live = true;
    void listRoutines({ limit: 100 }, THIS_MACHINE)
      .then((page) => {
        if (!live || seq !== ownMachineSeq.current) return;
        const count = page.routines?.length ?? 0;
        setOwnMachineRoutines(count > 0 ? { count, more: page.has_more } : null);
      })
      .catch(() => {
        if (live && seq === ownMachineSeq.current) setOwnMachineRoutines(null);
      });
    return () => {
      live = false;
    };
  }, [machinesLoading, machinesFailed, machine?.isSelf]);

  const updateSearchParams = useCallback(
    (mutate: (params: URLSearchParams) => void, replace = true) => {
      setSearchParams(
        (prev) => {
          const params = new URLSearchParams(prev);
          mutate(params);
          return params;
        },
        { replace },
      );
    },
    [setSearchParams],
  );

  useEffect(() => {
    if (writingURL.current) {
      writingURL.current = false;
      return;
    }
    const fromURL = searchParams.get("device")?.trim();
    const syncDeviceParam = (resolved: string) => {
      writingURL.current = true;
      updateSearchParams((params) => params.set("device", resolved));
    };
    if (!fromURL) {
      if (machinesLoading || machinesFailed) return;
      const resolved = resolveRoutineDevice(machines, deviceId);
      if (resolved !== deviceId) setDeviceId(resolved);
      writeRoutineDevice(resolved);
      syncDeviceParam(resolved);
      return;
    }
    if (fromURL === deviceId) return;
    if (machinesLoading || machinesFailed) {
      setDeviceId(fromURL);
      return;
    }
    const resolved = resolveRoutineDevice(machines, fromURL);
    setDeviceId(resolved);
    writeRoutineDevice(resolved);
    if (resolved !== fromURL) syncDeviceParam(resolved);
  }, [searchParams, deviceId, machinesLoading, machinesFailed, machines, updateSearchParams]);

  useEffect(() => {
    if (!failedAt) {
      retryDelay.current = 15_000;
      return;
    }
    const timer = setTimeout(() => {
      retryDelay.current = Math.min(retryDelay.current * 2, 120_000);
      void load();
    }, retryDelay.current);
    return () => clearTimeout(timer);
  }, [failedAt, load]);

  useEffect(() => {
    ++editSeq.current;
    setRoutines([]);
    setRoutineCursor("");
    routineCursorScope.current = "";
    setRoutineHasMore(false);
    setDirectoryCwds([]);
    setError(null);
    setFailedAt(0);
    setLoading(true);
    setLoadingMoreRoutines(false);
    setCreating(false);
    setBusy({});
    setShowCreate(false);
    setEditing(null);
    createDraftRef.current = null;
    openDraftRef.current = null;
    setSelectedId(null);
    resetForm();
    setCwd("");
    setAgentId("");
    setPermissionMode(getDraftPermissionMode());
    setIntervalSecs(86400);
  }, [deviceId]);

  const selected = useMemo(
    () => routines.find((r) => r.id === selectedId) ?? null,
    [routines, selectedId],
  );
  const availableAgents = useMemo(() => machineAgents.filter((a) => a.available), [machineAgents]);
  useEffect(() => {
    if (availableAgents.length === 0) return;
    setAgentId((cur) => {
      if (cur) return cur;
      const def = availableAgents.find((a) => a.default) ?? availableAgents[0];
      return def?.id ?? "";
    });
  }, [availableAgents]);
  const modelAgent = machineAgents.find((a) => a.id === agentId);

  const rulePayload = useMemo(() => {
    if (!routineRule || routineRule.kind === "once") return "";
    return serializeRoutineRule(routineRule, null, ruleZone ?? localTimeZone());
  }, [routineRule, ruleZone]);
  const rulePreviewAt = useRoutinePreview(rulePayload);
  const conversationCwd = (cwd || editing?.cwd || "").trim();
  const conversationHint =
    conversationMode === "fresh"
      ? tr("routines.conversationFreshHint", {
          cwd: conversationCwd || tr("routines.conversationCurrentDirectory"),
        })
      : tr("routines.conversationContinueHint");

  const errText = (e: unknown) => (e instanceof Error ? e.message : tr("routines.actionFailed"));

  const reloadIfFiltered = (fallback: () => void) => {
    if (status !== "" || cwdFilter !== "") void load();
    else fallback();
  };

  const runRowAction = async (
    r: Routine,
    fn: (view: { deviceId: string; generation: number }) => Promise<void>,
  ) => {
    const view = currentView();
    setBusy((b) => ({ ...b, [r.id]: true }));
    try {
      await fn(view);
    } catch (e) {
      if (isCurrentView(view)) pushToast(errText(e), "error");
    } finally {
      if (isCurrentView(view)) setBusy((b) => ({ ...b, [r.id]: false }));
    }
  };

  const onToggle = (r: Routine) =>
    runRowAction(r, async (view) => {
      const updated = await patchRoutine(r.id, { enabled: !r.enabled }, view.deviceId);
      if (!isCurrentView(view)) return;
      reloadIfFiltered(() => setRoutines((list) => list.map((x) => (x.id === r.id ? updated : x))));
    });

  const onDelete = async (r: Routine) => {
    if (!window.confirm(tr("routines.deleteConfirm", { title: r.title || r.id }))) return;
    await runRowAction(r, async (view) => {
      await deleteRoutine(r.id, view.deviceId);
      if (!isCurrentView(view)) return;
      setRoutines((list) => list.filter((x) => x.id !== r.id));
      if (editing?.id === r.id) closeForm(true);
      if (selectedId === r.id) setSelectedId(null);
    });
  };

  const onRunNow = (r: Routine) =>
    runRowAction(r, async (view) => {
      await runRoutineNow(r.id, view.deviceId);
      if (!isCurrentView(view)) return;
      pushToast(tr("routines.runStarted"), "info");
    });

  const resetForm = () => {
    setTitle("");
    setPrompt("");
    setModel("");
    setConversationMode(DEFAULT_CONVERSATION_MODE);
    setRoutineRule(null);
    setRuleZone(null);
    setNextRunLocal(defaultNextRunLocal());
  };

  const formDraft = (): FormDraft => ({
    title,
    prompt,
    cwd,
    agentId,
    model,
    permissionMode,
    conversationMode,
    intervalSecs,
    rule: routineRule,
    ruleZone,
    nextRunLocal,
  });

  const draftKey = (draft: FormDraft): string => JSON.stringify(draft);

  const applyDraft = (draft: FormDraft) => {
    setTitle(draft.title);
    setPrompt(draft.prompt);
    setCwd(draft.cwd);
    setAgentId(draft.agentId);
    setModel(draft.model);
    setPermissionMode(draft.permissionMode);
    setConversationMode(draft.conversationMode);
    setIntervalSecs(draft.intervalSecs);
    setRoutineRule(draft.rule);
    setRuleZone(draft.ruleZone);
    setNextRunLocal(draft.nextRunLocal);
  };

  // The editor reports one patch per edit; each field still has its own state.
  const applyPatch = (patch: Partial<FormDraft>) => applyDraft({ ...formDraft(), ...patch });

  const closeForm = (force = false): boolean => {
    const dirty = openDraftRef.current !== null && draftKey(formDraft()) !== openDraftRef.current;
    if (!force && dirty && !window.confirm(tr("routines.discardConfirm"))) return false;
    openDraftRef.current = null;
    setShowCreate(false);
    requestAnimationFrame(() => toggleRef.current?.focus());
    if (!editing) return true;
    const draft = createDraftRef.current;
    createDraftRef.current = null;
    setEditing(null);
    if (draft) applyDraft(draft);
    return true;
  };

  const focusFormSoon = (scrollToForm: boolean) => {
    if (formFocusFrame.current !== null) cancelAnimationFrame(formFocusFrame.current);
    formFocusFrame.current = requestAnimationFrame(() => {
      formFocusFrame.current = null;
      const active = document.activeElement;
      if (scrollToForm) {
        formScrolled.current = true;
        const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
        formRef.current?.scrollIntoView?.({
          block: "start",
          behavior: reduce ? "auto" : "smooth",
        });
      }
      if (
        !(active instanceof HTMLElement) ||
        active === document.body ||
        !formRef.current?.contains(active)
      ) {
        titleRef.current?.focus();
      }
    });
  };

  useEffect(
    () => () => {
      editSeq.current += 1; // a late detail belongs to the screen that asked
      if (formFocusFrame.current !== null) cancelAnimationFrame(formFocusFrame.current);
    },
    [],
  );

  const formDirty =
    showCreate && openDraftRef.current !== null && draftKey(formDraft()) !== openDraftRef.current;

  useLeaveGuard(() => closeForm(), formDirty);

  const openCreate = () => {
    ++editSeq.current;
    const restored = editing ? createDraftRef.current : null;
    if (editing && !closeForm()) return;
    openDraftRef.current = draftKey(restored ?? formDraft());
    setShowCreate(true);
    focusFormSoon(false);
  };

  const openEdit = async (r: Routine) => {
    if (showCreate) return; // two drafts share this form; keep the visible one
    const currentEditing = editing;
    if (!currentEditing) createDraftRef.current = formDraft();
    const view = currentView();
    const seq = ++editSeq.current;
    const full = await getRoutine(r.id, view.deviceId).catch((error: unknown) => {
      if (isCurrentView(view) && seq === editSeq.current) {
        pushToast(error instanceof Error ? error.message : tr("routines.actionFailed"), "error");
      }
      return null;
    });
    if (!full || !isCurrentView(view) || seq !== editSeq.current) return;
    const draft = routineForm(full);
    const next: FormDraft = {
      title: draft.title,
      prompt: draft.prompt,
      cwd: draft.cwd,
      agentId: draft.agent,
      model: draft.model,
      permissionMode: normalizePermissionMode(draft.permissionMode),
      conversationMode: draft.conversationMode,
      intervalSecs: draft.intervalSecs,
      rule: draft.rule,
      ruleZone: draft.ruleZone,
      nextRunLocal:
        draft.nextRunMs != null
          ? toLocalInputValue(new Date(draft.nextRunMs))
          : defaultNextRunLocal(),
    };
    setEditing(full);
    applyDraft(next);
    openDraftRef.current = draftKey(next);
    setShowCreate(true);
    setSelectedId(r.id);
    focusFormSoon(true);
  };

  const onSubmit = async () => {
    if (machineOffline) {
      pushToast(tr("routines.offlineBanner"), "error");
      return;
    }
    const p = prompt.trim();
    if (!p) {
      pushToast(tr("routines.needPrompt"), "error");
      return;
    }
    if (!cwd.trim()) {
      pushToast(tr("routines.needCwd"), "error");
      return;
    }
    const nextMs = parseLocalDateTime(nextRunLocal);
    if (routineRule?.kind === "once" && nextMs == null) {
      pushToast(tr("routines.needNextRun"), "error");
      return;
    }
    const view = currentView();
    setCreating(true);
    try {
      if (editing) {
        const patch = routinePatch(editing, {
          title,
          prompt: p,
          cwd,
          agent: agentId,
          model,
          permissionMode,
          conversationMode,
          intervalSecs,
          rule: routineRule,
          nextRunMs: nextMs,
          ruleZone,
        });
        if (!patch) {
          closeForm(true);
          return;
        }
        const updated = await patchRoutine(editing.id, patch, view.deviceId);
        if (!isCurrentView(view)) return;
        setRoutines((list) => list.map((x) => (x.id === updated.id ? updated : x)));
        closeForm(true);
        pushToast(tr("routines.saved"), "info");
        return;
      }
      const recurrence = serializeRoutineRule(routineRule, nextMs);
      const r = await createRoutine(
        {
          title: routineTitle(title, p),
          cwd: cwd.trim(),
          prompt: p,
          ...(recurrence
            ? { recurrence }
            : { interval_secs: intervalSecs, ...(nextMs != null ? { next_due_at: nextMs } : {}) }),
          agent: agentId || undefined,
          ...(model.trim() ? { model: model.trim() } : {}),
          permission_mode: permissionMode,
          conversation_mode: conversationMode,
        },
        view.deviceId,
      );
      if (!isCurrentView(view)) return;
      reloadIfFiltered(() => setRoutines((list) => [r, ...list]));
      setJustCreatedId(r.id);
      closeForm(true);
      resetForm();
      pushToast(tr("routines.created"), "info");
    } catch (e) {
      if (isCurrentView(view)) pushToast(errText(e), "error");
    } finally {
      if (isCurrentView(view)) setCreating(false);
    }
  };

  const machineOptions = useMemo(() => {
    const rows = machines.map((m) => ({
      id: m.isSelf ? THIS_MACHINE : m.id,
      label: m.isSelf
        ? tr("machine.thisMachine")
        : `${m.label}${m.online ? "" : ` · ${tr("machine.offline")}`}`,
    }));
    // Before the list arrives there is still one machine: this one.
    return rows.length > 0 ? rows : [{ id: THIS_MACHINE, label: tr("machine.thisMachine") }];
  }, [machines, tr]);

  const directoryChoices = useMemo(() => directoryOptions(directoryCwds), [directoryCwds]);

  const writeFilters = (next: { status?: RoutineStatusFilter; cwd?: string }) =>
    updateSearchParams((params) => {
      if (next.status !== undefined) {
        if (next.status) params.set("status", next.status);
        else params.delete("status");
      }
      if (next.cwd !== undefined) {
        if (next.cwd) params.set("cwd", next.cwd);
        else params.delete("cwd");
      }
    });

  const chooseMachine = (id: string) => {
    if (id === (deviceId || THIS_MACHINE)) return;
    if (showCreate && !closeForm()) return;
    deviceTouched.current = true;
    if (editing) {
      createDraftRef.current = null;
      setEditing(null);
    }
    setShowCreate(false);
    resetForm();
    setCwd("");
    setAgentId("");
    writeRoutineDevice(id);
    writingURL.current = true;
    updateSearchParams((params) => {
      params.set("device", id);
      params.delete("cwd");
    }, isPhoneLayout());
    window.dispatchEvent(new Event("kin:routine-unread-changed"));
    setDeviceId(id);
  };

  return (
    <div
      ref={scrollRef}
      className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden kin-scroll phone-footer-clearance phone-approval-clearance"
    >
      <div className="mx-auto max-w-5xl px-4 py-6 md:px-6">
        <div className="flex items-start justify-between gap-3">
          <div className="hidden md:block">
            <h1 className="text-hero font-bold tracking-tight text-kin-text">
              {tr("routines.title")}
            </h1>
            <p className="mt-1 text-strong text-kin-secondary">{tr("routines.subtitle")}</p>
          </div>
          <div className="flex w-full items-center gap-2 md:w-auto md:shrink-0">
            {/* Secondary in both states: the list header's create is a peer
                control, not the page's one filled action. */}
            <Button
              ref={toggleRef}
              variant="secondary"
              aria-expanded={showCreate}
              aria-controls={showCreate ? "routine-form" : undefined}
              disabled={creating || (machineOffline && !showCreate)}
              onClick={() => (showCreate ? closeForm() : openCreate())}
              className="flex-1 md:flex-none"
            >
              {showCreate ? tr("routines.cancel") : tr("routines.createEntry")}
            </Button>
          </div>
        </div>

        {/* Which machine's routines this page is showing. Above the list
            because everything below it — the routines, their runs, the form's
            directories and agents — is that machine's, not this console's. */}
        <div className="mt-3 flex flex-wrap items-center gap-2 text-body text-kin-secondary">
          <span className="text-kin-muted">{tr("routines.machineLabel")}</span>
          <SheetSelect
            label={tr("machine.title")}
            // This machine has three spellings; the picker has one row for it.
            value={machine?.isSelf ? THIS_MACHINE : deviceId || THIS_MACHINE}
            display={
              !machine && !machinesLoading && isRemoteDevice(deviceId)
                ? machinesFailed
                  ? // The list failed; the id is still what the page is
                    // reading, and calling it "gone" would invent a fact.
                    deviceId
                  : tr("machine.gone", { name: deviceId })
                : undefined
            }
            placeholder={machinesLoading ? tr("machine.detecting") : undefined}
            options={machineOptions}
            disabled={creating || machinesLoading}
            className="text-kin-text"
            onChange={chooseMachine}
          />
        </div>

        {machineOffline && (
          <div
            role="status"
            className="mt-3 rounded-xl border border-kin-orange/40 bg-kin-orange/10 px-4 py-3 text-body leading-5 text-kin-orange-ink"
          >
            {tr("routines.offlineBanner")}
          </div>
        )}

        {ownMachineRoutines && (
          <p className="mt-2 text-body text-kin-secondary">
            {tr("routines.ownMachineHasRoutines", {
              count: ownMachineRoutines.more
                ? `${ownMachineRoutines.count}+`
                : ownMachineRoutines.count,
            })}{" "}
            <button
              type="button"
              onClick={() => chooseMachine(THIS_MACHINE)}
              className="min-h-11 text-kin-blue-ink hover:underline sm:min-h-0"
            >
              {tr("routines.ownMachineView")}
            </button>
          </p>
        )}

        {showCreate && (
          <RoutineEditor
            value={formDraft()}
            editing={editing}
            onChange={applyPatch}
            onSubmit={() => void onSubmit()}
            onCancel={() => closeForm()}
            creating={creating}
            formLocked={formLocked}
            agents={availableAgents}
            models={modelsForAgent(machineAgents, agentId)}
            modelSource={modelAgent?.model_list_source}
            modelStatus={modelAgent?.model_list_status}
            deviceId={deviceId}
            nextRunPreview={rulePreviewAt}
            conversationHint={conversationHint}
            sectionRef={formRef}
            titleRef={titleRef}
          />
        )}

        {loading && (
          <div className="mt-8">
            <SlowConnectHint show={slow} />
            <div className="mt-4">
              <PageListSkeleton rows={3} label={tr("common.loading")} />
            </div>
          </div>
        )}

        {!loading && error && (
          <div className="mt-6 rounded-xl border border-kin-red/40 bg-kin-red/10 px-4 py-3 text-strong leading-5 text-kin-red-ink">
            <p>{error}</p>
            <Button
              variant="secondary"
              className="mt-2 text-kin-red-ink"
              onClick={() => {
                setLoading(true);
                void load();
              }}
            >
              {tr("routines.retry")}
            </Button>
          </div>
        )}

        {!loading && !error && (
          <>
            {/* Two columns only where the list column still fits a routine
                row: at 820px the aside starved it into two-letter truncations,
                so the runs link stays under the selected row until lg. */}
            <div className="mt-8 lg:grid lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start lg:gap-6">
              <RoutineList
                routines={routines}
                query={routineQuery}
                onQueryChange={setRoutineQuery}
                status={status}
                onStatusChange={(next) => writeFilters({ status: next })}
                cwd={cwdFilter}
                directories={directoryChoices}
                onCwdChange={(next) => writeFilters({ cwd: next })}
                onClearFilters={() => writeFilters({ status: "", cwd: "" })}
                selectedId={selectedId}
                justCreatedId={justCreatedId}
                busy={busy}
                creating={creating}
                machineOffline={machineOffline}
                hasMore={routineHasMore}
                loadingMore={loadingMoreRoutines}
                onSelect={(r) => setSelectedId(r.id)}
                onCreate={openCreate}
                onRunNow={(r) => void onRunNow(r)}
                onEdit={(r) => void openEdit(r)}
                onToggle={(r) => void onToggle(r)}
                onDelete={(r) => void onDelete(r)}
                onLoadMore={() => void loadMoreRoutines()}
                renderRowExtra={(r) =>
                  selectedId === r.id ? (
                    <div className="mt-3 lg:hidden">
                      <RoutineRunsLink routine={r} tr={tr} />
                    </div>
                  ) : null
                }
                tr={tr}
              />
              <aside className="hidden lg:sticky lg:top-4 lg:block">
                {selected ? (
                  <section
                    aria-labelledby={`runs-link-${selected.id}`}
                    className="rounded-2xl border border-[var(--kin-hairline)] bg-[var(--kin-fill)] p-3"
                  >
                    <h2
                      id={`runs-link-${selected.id}`}
                      className="truncate text-strong font-medium text-kin-text"
                    >
                      {routineLabel(selected)}
                    </h2>
                    <RoutineRunsLink routine={selected} tr={tr} className="mt-2" />
                  </section>
                ) : (
                  <p className="rounded-2xl border border-dashed border-[var(--kin-hairline-strong)] px-4 py-6 text-body text-kin-secondary">
                    {tr("routines.pickRoutine")}
                  </p>
                )}
              </aside>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

function routineLabel(routine: Routine): string {
  return routine.title || routine.prompt.slice(0, 48);
}

function RoutineRunsLink({
  routine,
  tr,
  className,
}: {
  routine: Routine;
  tr: (key: string, vars?: Record<string, string | number>) => string;
  className?: string;
}) {
  return (
    <Link
      to={`/sessions?routine=${encodeURIComponent(routine.id)}`}
      aria-label={tr("routines.viewRunsFor", { title: routineLabel(routine) })}
      className={[
        "inline-flex min-h-11 items-center text-body font-medium text-kin-blue-ink hover:underline lg:min-h-0",
        className ?? "",
      ].join(" ")}
    >
      {tr("routines.viewRuns")} →
    </Link>
  );
}
