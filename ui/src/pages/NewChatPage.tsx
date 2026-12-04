import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  ApiError,
  createRoutine,
  createTask,
  findProjectByRoot,
  recentCwds,
  type OnePagerSummary,
  type Project,
  type TaskEvent,
} from "../api/client";
import BranchPicker from "../components/chat/BranchPicker";
import ChatStream from "../components/chat/ChatStream";
import Composer from "../components/chat/Composer";
import RunConfigControl, { RunConfigSheetRow } from "../components/chat/RunConfigSheet";
import { IconMachine, IconRoutines } from "../components/icons";
import RoutineScheduleFields, {
  defaultNextRunLocal,
  parseLocalDateTime,
} from "../components/routine/RoutineScheduleFields";
import { serializeRoutineRule, type RoutineRule } from "../lib/routineRecurrence";
import {
  handOffPendingSend,
  pendingSend as newPendingSend,
  type PendingSend,
} from "../lib/pendingSend";
import ProjectSummaryCard from "../components/project/ProjectSummaryCard";
import PlacePicker, { type Place } from "../components/newchat/PlacePicker";
import { liveResources } from "../api/liveResources";
import { useT } from "../i18n/react";
import { modelsForAgent } from "../lib/agentModels";
import {
  agentAvatarMeta,
  agentDisplayName,
  mentionHints,
  parseAgentDirective,
} from "../lib/agentMention";
import {
  clearDraftPrompt,
  getDraftAttachments,
  getDraftCwd,
  getDraftHost,
  getDraftMachine,
  getDraftModel,
  getDraftPrompt,
  setDraftAttachments,
  setDraftCwd,
  setDraftHost,
  setDraftMachine,
  setDraftModel,
  setDraftPrompt,
} from "../lib/draftChat";
import { forgetPlaceReturn } from "../lib/placeReturn";
import { THIS_MACHINE, writeRoutineDevice } from "../lib/routineDevice";
import { useMachines } from "../hooks/useMachines";
import { useCoarsePointer } from "../hooks/useMediaQuery";
import { useMinWidth } from "../hooks/useMinWidth";
import { catalogFor, cwdOnMachine, findMachine } from "../lib/devices";
import { projectLabel } from "../lib/paths";
import { rememberedProject, rememberProject } from "../lib/placeMemory";
import {
  getDraftPermissionMode,
  permissionModesForAgent,
  setDraftPermissionMode,
  type PermissionMode,
} from "../lib/permissionMode";
import type { NewChatControlId } from "../lib/newChatWorkbench";
import { appliedRole, selectRole } from "../lib/agentRoles";
import { useAgentRoles } from "../hooks/useAgentRoles";
import SheetSelect from "../components/ui/SheetSelect";
import Button from "../components/ui/Button";
import { useAppStore } from "../store/appStore";

/** One empty transcript, shared: the pending send has no events yet. */
const NO_EVENTS: TaskEvent[] = [];

export function RoutineToggle({
  pressed,
  disabled,
  onToggle,
}: {
  pressed: boolean;
  disabled?: boolean;
  onToggle: () => void;
}) {
  const tr = useT();
  const coarse = useCoarsePointer();
  return (
    <Button
      variant="quiet"
      disabled={disabled}
      onClick={onToggle}
      aria-pressed={pressed}
      aria-label={tr("routines.asRoutine")}
      title={`${tr("routines.asRoutine")} — ${tr("routines.asRoutineHint")}`}
      className={[
        "inline-flex flex-none items-center justify-center rounded-full border px-0 py-0 transition-colors",
        coarse ? "h-11 w-11 min-h-11! min-w-11" : "h-[26px] w-[26px] min-h-0! min-w-0",
        pressed
          ? "border-kin-blue/50 bg-kin-blue/15! text-kin-blue-ink!"
          : "border-[var(--kin-hairline-strong)] bg-[var(--kin-fill)]! text-kin-secondary! hover:text-kin-text!",
      ].join(" ")}
    >
      <IconRoutines size={13} />
    </Button>
  );
}

type ProjectLookup =
  | { status: "idle" | "loading" | "missing" }
  | { status: "ready"; project: Project; summary: OnePagerSummary | null }
  | { status: "error"; error: string | null };

const SHEET_CONTROL_LABEL = {
  role: "newChat.rowRole",
  branch: "newChat.rowBranch",
  routine: "newChat.rowRoutine",
} as const;

type SheetControl = keyof typeof SHEET_CONTROL_LABEL;

export default function NewChatPage() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const pushToast = useAppStore((s) => s.pushToast);
  const wsStatus = useAppStore((s) => s.wsStatus);
  const wide = useMinWidth(768);
  const tr = useT();

  const [cwd, setCwd] = useState(() => getDraftCwd() || rememberedProject(getDraftMachine()));
  const [draftValue, setDraftValue] = useState(() => getDraftPrompt());
  const liveDraftRef = useRef(draftValue);
  liveDraftRef.current = draftValue;
  const [previewPrompt, setPreviewPrompt] = useState(() => getDraftPrompt());
  const [initialAttachments] = useState(() => getDraftAttachments());
  const [permissionMode, setPermissionMode] = useState<PermissionMode>(() =>
    getDraftPermissionMode(),
  );
  const [asRoutine, setAsRoutine] = useState(false);
  const agentRoles = useAgentRoles();
  const roleList = agentRoles ?? [];

  const [routineInterval, setRoutineInterval] = useState(86400);
  const [routineRule, setRoutineRule] = useState<RoutineRule | null>(null);
  const [routineNextLocal, setRoutineNextLocal] = useState(() => defaultNextRunLocal());

  const [selectedModel, setSelectedModel] = useState(() => getDraftModel());
  const [selectedHost, setSelectedHost] = useState(() => getDraftHost());
  const [machineId, setMachineId] = useState<string>(() => getDraftMachine());
  const [placeNotice, setPlaceNotice] = useState<string | null>(null);
  const {
    machines,
    agents: localAgents,
    loading: machinesLoading,
    failed: machinesFailed,
    refresh: refreshMachines,
  } = useMachines();
  const [sending, setSending] = useState(false);
  const [pendingSend, setPendingSend] = useState<PendingSend | null>(null);
  const [projectLookup, setProjectLookup] = useState<ProjectLookup>({ status: "idle" });
  const [projectLookupKey, setProjectLookupKey] = useState(0);
  const [dirs, setDirs] = useState<string[]>([]);
  const queryHandled = useRef(false);

  useEffect(() => {
    refreshMachines();
    recentCwds()
      .then(setDirs)
      .catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- machine list is re-read once per open
  }, []);

  const applyCwd = useCallback((next: string) => {
    setCwd(next);
    setDraftCwd(next);
  }, []);

  const applyPromptValue = useCallback((value: string) => {
    setDraftValue(value);
    setPreviewPrompt(value);
    setDraftPrompt(value);
  }, []);

  const resetToLocalPlace = useCallback(
    (notice: string) => {
      setMachineId("");
      setDraftMachine("");
      applyCwd(rememberedProject("") || dirs[0] || "");
      setSelectedHost("");
      setSelectedModel("");
      setPlaceNotice(notice);
    },
    [applyCwd, dirs],
  );

  useEffect(() => {
    const q = params.get("q");
    if (!q) {
      queryHandled.current = false;
    } else if (!queryHandled.current) {
      queryHandled.current = true;
      const existing = liveDraftRef.current;
      const replace =
        existing.trim() === "" ||
        existing === q ||
        (typeof window.confirm === "function" &&
          window.confirm(tr("newChat.replaceDraftWithPrompt")));
      if (replace) applyPromptValue(q);
      // Remove the one-time instruction so reloads and later edits are stable.
      const next = new URLSearchParams(params);
      next.delete("q");
      setParams(next, { replace: true });
    }
    const cwdParam = params.get("cwd");
    if (cwdParam) applyCwd(cwdParam);
  }, [applyCwd, applyPromptValue, params, setParams, tr]);

  const machine = machineId ? findMachine(machines, machineId) : undefined;
  const machineUnread = Boolean(machineId) && !machinesLoading && machinesFailed && !machine;
  const machineGone = Boolean(machineId) && !machinesLoading && !machinesFailed && !machine;
  const isSelf = !machine || machine.isSelf;
  const remote = !isSelf;

  useEffect(() => {
    if (!machineId || machinesLoading || machinesFailed || findMachine(machines, machineId)) return;
    resetToLocalPlace(tr("newChat.placeGone"));
  }, [machineId, machines, machinesLoading, machinesFailed, resetToLocalPlace, tr]);

  useEffect(() => {
    const path = cwd.trim();
    if (remote || machineGone || machineUnread || !path) {
      setProjectLookup({ status: "idle" });
      return;
    }
    let cancelled = false;
    setProjectLookup({ status: "loading" });
    (async () => {
      try {
        const res = await findProjectByRoot(path);
        if (!cancelled) {
          setProjectLookup({
            status: "ready",
            project: res,
            summary: res.one_pager_summary ?? null,
          });
        }
      } catch (e) {
        if (cancelled) return;
        if (e instanceof ApiError && e.status === 404) {
          setProjectLookup({ status: "missing" });
          return;
        }
        setProjectLookup({
          status: "error",
          error: e instanceof Error ? e.message : tr("newChat.projectSummaryError"),
        });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [cwd, remote, machineGone, machineUnread, projectLookupKey, tr]);

  const agents = useMemo(
    () => catalogFor(remote ? machine : undefined, localAgents),
    [remote, machine, localAgents],
  );
  const machineLabel = machine && !machine.isSelf ? machine.label : "";

  const available = useMemo(() => agents.filter((a) => a.available), [agents]);
  const availableIds = useMemo(() => available.map((a) => a.id), [available]);
  const defaultAgent = available.find((a) => a.default) ?? available[0];
  // Prefer explicit host pick; else daemon default; else first available.
  const mainAgentId =
    (selectedHost && availableIds.includes(selectedHost) && selectedHost) ||
    defaultAgent?.id ||
    availableIds[0] ||
    "";
  const mainAgentMeta = available.find((a) => a.id === mainAgentId) ?? defaultAgent;
  const mainAgentName = mainAgentMeta?.name ?? agentDisplayName(mainAgentId || "agent");
  const mainAgentAvatar = agentAvatarMeta(mainAgentId || "agent");
  const hints = mentionHints(availableIds, mainAgentId);
  const allowedPermissionModes = permissionModesForAgent(mainAgentMeta, !remote);
  // A fresh array every render: compare what it says, not its identity.
  const allowedPermissionKey = allowedPermissionModes.join(",");

  useEffect(() => {
    if (machineUnread) return;
    if (!allowedPermissionModes.includes(permissionMode)) {
      setPermissionMode("default");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only the run's capability matters
  }, [allowedPermissionKey, permissionMode, machineUnread]);

  useEffect(() => {
    setDraftModel(selectedModel);
  }, [selectedModel]);
  useEffect(() => {
    setDraftHost(selectedHost);
  }, [selectedHost]);

  // Drop model selection when host agent changes to one without that model.
  useEffect(() => {
    if (machineUnread) return;
    const opts = modelsForAgent(available, mainAgentId);
    if (selectedModel && opts.length > 0 && !opts.some((m) => m.id === selectedModel)) {
      setSelectedModel("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-check when the host agent or the machine's known-ness changes
  }, [mainAgentId, machineUnread]);

  useEffect(() => {
    if (cwd || remote || !dirs[0]) return;
    applyCwd(dirs[0]);
  }, [applyCwd, cwd, dirs, remote]);

  const reconciledMachine = useRef("");
  useEffect(() => {
    if (!remote || !machine) {
      // Re-arm: coming back to this machine must check the directory again.
      reconciledMachine.current = "";
      return;
    }
    if (reconciledMachine.current === machine.id) return;
    reconciledMachine.current = machine.id;
    const next = cwdOnMachine(cwd, machine);
    if (next === cwd) return;
    const remembered = rememberedProject(machine.id);
    if (remembered && cwdOnMachine(remembered, machine) !== remembered) {
      resetToLocalPlace(tr("newChat.placeGoneProject"));
      reconciledMachine.current = "";
      return;
    }
    const replacement =
      remembered && cwdOnMachine(remembered, machine) === remembered ? remembered : next;
    applyCwd(replacement);
    rememberProject(machine.id, replacement);
  }, [applyCwd, cwd, machine, remote, resetToLocalPlace, tr]);

  /** One machine and one project, chosen together. */
  function choosePlace(place: Place) {
    const machineChanged = place.machineId !== machineId;
    setMachineId(place.machineId);
    setDraftMachine(place.machineId);
    applyCwd(place.cwd);
    rememberProject(place.machineId, place.cwd);
    setPlaceNotice(null);
    if (machineChanged) {
      setSelectedHost("");
      setSelectedModel("");
    }
  }

  const placeBlockReason = !cwd.trim()
    ? tr("newChat.chooseCwd")
    : machineGone
      ? tr("machine.goneHint", { name: machineId })
      : machineUnread
        ? tr("machine.listUnavailable")
        : remote && machine && !machine.online
          ? tr("machine.offlineHint", { name: machineLabel })
          : "";

  const readyProjectId = projectLookup.status === "ready" ? projectLookup.project.id : undefined;

  async function onSubmit(text: string) {
    const raw = text.trim();
    if (!raw) return;
    setDraftPrompt(raw);
    if (placeBlockReason) throw new Error(placeBlockReason);

    if (asRoutine) {
      setSending(true);
      try {
        const nextMs = parseLocalDateTime(routineNextLocal);
        const titleRunes = Array.from(raw);
        const title = titleRunes.length > 48 ? titleRunes.slice(0, 48).join("") + "…" : raw;
        const recurrence = serializeRoutineRule(routineRule, nextMs);
        const routine = await createRoutine(
          {
            title,
            cwd: cwd.trim(),
            prompt: raw,
            ...(recurrence
              ? { recurrence }
              : {
                  interval_secs: routineInterval,
                  ...(nextMs != null ? { next_due_at: nextMs } : {}),
                }),
            agent: mainAgentId || undefined,
            ...(selectedModel.trim() ? { model: selectedModel.trim() } : {}),
            permission_mode: permissionMode,
            project_id: readyProjectId,
          },
          machineId || undefined,
        );
        writeRoutineDevice(machineId || THIS_MACHINE);
        clearDraftPrompt();
        forgetPlaceReturn();
        setAsRoutine(false);
        navigate(`/routines`, { replace: true, state: { createdId: routine.id } });
        pushToast(tr("routines.created"), "info");
      } catch (err) {
        // Hand it back: the composer restores the prompt and says what failed.
        throw err instanceof Error ? err : new Error(tr("routines.actionFailed"));
      } finally {
        setSending(false);
      }
      return;
    }
    if (available.length === 0) {
      throw new Error(
        remote ? tr("machine.noAgents", { name: machineLabel }) : tr("newChat.noAgents"),
      );
    }

    const plan = parseAgentDirective(raw, availableIds);

    let agent: string = mainAgentId;
    // No main at all — last resort single @ worker as the whole session.
    if (!agent && plan.agent) agent = plan.agent;
    if (!agent) {
      throw new Error(tr("newChat.noAgentInstall"));
    }

    // Keep full raw prompt so backend can parse multi-@ plans.
    const prompt = raw;

    setSending(true);
    const sent = newPendingSend(raw, NO_EVENTS);
    setPendingSend(sent);
    try {
      const task = await createTask({
        agent,
        cwd: cwd.trim(),
        prompt,
        permission_mode: permissionMode,
        project_id: remote ? undefined : readyProjectId,
        ...(selectedModel.trim() ? { model: selectedModel.trim() } : {}),
        ...(remote ? { executing_device_id: machine.id } : {}),
      });
      liveResources.applyTaskSnapshot(task, liveResources.currentRevision());
      handOffPendingSend(task.id, sent);
      clearDraftPrompt();
      forgetPlaceReturn();
      navigate(`/tasks/${task.id}`, { replace: true });
    } catch (err) {
      setPendingSend(null);
      throw err instanceof Error ? err : new Error(tr("newChat.createFailed"));
    } finally {
      setSending(false);
    }
  }

  const sheetExtraRows = (
    asRoutine ? (["routine"] as const) : (["role", "branch", "routine"] as const)
  ) satisfies readonly NewChatControlId[];
  const visibleSheetExtraRows = sheetExtraRows.filter((id) => id !== "role" || roleList.length > 0);

  function renderControl(control: SheetControl) {
    switch (control) {
      case "role":
        return (
          <SheetSelect
            key={control}
            label={tr("newChat.rowRole")}
            value={appliedRole(previewPrompt, roleList)?.id ?? ""}
            options={[
              { id: "", label: tr("newChat.roleNone") },
              ...roleList.map((role) => ({ id: role.id, label: role.name })),
            ]}
            placeholder={tr("newChat.roleNone")}
            disabled={sending}
            className="max-w-[12rem] text-kin-secondary"
            onChange={(id) => applyPromptValue(selectRole(previewPrompt, roleList, id))}
          />
        );
      case "routine":
        return (
          <RoutineToggle
            key={control}
            pressed={asRoutine}
            disabled={sending}
            onToggle={() => setAsRoutine((v) => !v)}
          />
        );
      case "branch":
        return (
          <BranchPicker
            key={control}
            cwd={cwd}
            device={machineId || undefined}
            compact
            className="max-w-full sm:flex-none"
          />
        );
    }
  }

  const disconnected = wsStatus === "disconnected";
  /** Why the start control is off, in the page's own words. Empty means ready. */
  const sendBlockReason =
    placeBlockReason ||
    (available.length === 0
      ? remote
        ? tr("machine.noAgents", { name: machineLabel })
        : tr("newChat.noAgents")
      : disconnected
        ? tr("newChat.disconnected")
        : "");

  return (
    <div className="flex-1 flex flex-col min-h-0 kin-surface-chat">
      {/* `gap-2` rather than a leading `ml-2` on each child: on a phone the
          title below is `display:none` and the first visible child would
          otherwise start 8px indented, past the gutter every other row uses. */}
      <div className="hidden md:flex h-11 flex-none items-center gap-2 px-4 sm:px-5 border-b border-[var(--kin-hairline)]">
        {/* The phone's shell header shows this same word (`nav.newChat` and
            `newChat.title` are one string), so only the rest of the row — who
            hosts the session, and where it runs — is worth the 44px there. It
            returns at `md`, where the shell header goes away. */}
        <div className="hidden text-strong font-semibold text-kin-text md:block">
          {tr("newChat.title")}
        </div>
        {/* Both labels are user data (an agent name, a machine name) in a
            single-line flex row. Without `min-w-0` a flex child refuses to
            shrink below its content, so a long name runs past the right edge
            and is clipped by `<main>` instead of ending in an ellipsis. */}
        {defaultAgent && (
          <div className="min-w-0 truncate text-body text-kin-muted">
            {tr("newChat.hostAgent", { name: defaultAgent.name })}
          </div>
        )}
        {remote && (
          <>
            <div
              className="inline-flex min-w-0 items-center gap-1 text-body text-kin-secondary"
              title={tr("machine.remoteHint", { name: machineLabel })}
            >
              <IconMachine size={12} className="flex-none" />
              <span className="truncate">{tr("machine.runsOn", { name: machineLabel })}</span>
            </div>
            <Button
              variant="quiet"
              onClick={refreshMachines}
              className="min-h-0! px-0 py-0 text-caption font-normal text-kin-blue-ink! hover:bg-transparent! hover:underline"
            >
              {tr("machine.refresh")}
            </Button>
          </>
        )}
      </div>

      {/* Two regions: the greeting and everything that describes the run
          scroll; the composer is the conversation page's bottom band. Start
          swaps this page for the conversation, so the box being typed into
          keeps its place and its width instead of jumping half a screen. */}
      <div className="flex-1 overflow-y-auto kin-scroll">
        <div className="flex min-h-full flex-col px-4 sm:px-7 pt-10 pb-4 max-md:pt-8">
          {/* The greeting keeps the centre of the space above the rows; the
              place row stays next to the card it decides for, not half a
              screen away from it. */}
          <div className="flex flex-1 items-center justify-center max-md:items-start">
            <div className="w-full max-w-conversation">
              {pendingSend ? (
                <div className="pb-5">
                  <ChatStream
                    events={NO_EVENTS}
                    fallbackUserPrompt={pendingSend.text}
                    fallbackUserPromptImages={pendingSend.images}
                    loading
                    loadingSpeaker={mainAgentId}
                    hostSpeaker={mainAgentId}
                    hostModel={selectedModel || null}
                    messageScope="new-chat"
                  />
                </div>
              ) : (
                <>
                  <div className="text-center">
                    <h1 className="text-hero max-md:text-display font-semibold tracking-tight text-kin-text">
                      {tr("newChat.heroTitle")}
                    </h1>
                    {/* The phone's empty state is one line, not an essay: the card
                      below says who runs and how, and the frame keeps the input
                      visually central. The longer guidance is desktop reference
                      material, where the column has room for it. */}
                    <p className="mt-2 text-strong text-kin-secondary">
                      {tr("newChat.heroSubtitleHost")}
                    </p>
                    {available.length > 1 && (
                      <p className="hidden md:block mt-2 text-caption text-kin-muted">
                        {tr("newChat.hostPickerHint")}
                      </p>
                    )}
                    {(agents.some((a) => !a.available) || available.length === 0) && !remote && (
                      <div className="mt-2 flex justify-center">
                        <Button
                          variant="quiet"
                          className="px-3 py-0 text-body font-normal text-kin-blue-ink! hover:bg-transparent! hover:underline sm:px-0"
                          onClick={() => navigate("/agents", { replace: !wide })}
                        >
                          {tr("agents.manageLink")}
                        </Button>
                      </div>
                    )}
                  </div>

                  {hints.length > 0 && (
                    <div className="mt-6 hidden px-0.5 text-caption text-kin-muted sm:block">
                      {tr("newChat.tip", { hints: hints.join(" · ") })}
                    </div>
                  )}
                </>
              )}
            </div>
          </div>

          {!pendingSend && (
            <div className="mx-auto w-full max-w-conversation">
              <div className="mt-3">
                <PlacePicker
                  machines={machines}
                  value={{ machineId, cwd }}
                  dirs={dirs}
                  loading={machinesLoading}
                  failed={machinesFailed}
                  disabled={sending}
                  onRefresh={refreshMachines}
                  onChange={choosePlace}
                />
              </div>
              {placeNotice ? (
                <p className="mt-1.5 px-1 text-caption text-kin-orange-ink">{placeNotice}</p>
              ) : null}

              {asRoutine && (
                <div className="mt-3 rounded-xl border border-kin-blue/25 bg-kin-blue/5 px-3 py-2.5">
                  <div className="mb-2 text-caption font-medium text-kin-blue-ink">
                    {tr("routines.routineModeOn")}
                  </div>
                  <RoutineScheduleFields
                    compact
                    disabled={sending}
                    intervalSecs={routineInterval}
                    onIntervalChange={setRoutineInterval}
                    nextRunLocal={routineNextLocal}
                    onNextRunLocalChange={setRoutineNextLocal}
                    rule={routineRule}
                    onRuleChange={setRoutineRule}
                  />
                </div>
              )}

              {!remote && cwd.trim() ? (
                <div className="mt-6">
                  {projectLookup.status === "loading" ? (
                    <div className="rounded-xl border border-[var(--kin-hairline)] bg-kin-panel/60 px-4 py-5 text-center text-strong text-kin-muted">
                      {tr("newChat.projectSummaryLoading")}
                    </div>
                  ) : projectLookup.status === "error" ? (
                    <div className="w-full rounded-2xl border border-kin-red/30 bg-kin-panel px-4 py-3 text-left">
                      <p className="text-body text-kin-red-ink">
                        {projectLookup.error || tr("newChat.projectSummaryError")}
                      </p>
                      <Button
                        variant="quiet"
                        className="mt-2 px-0 py-0 text-body font-normal text-kin-blue-ink! hover:bg-transparent! hover:underline"
                        onClick={() => setProjectLookupKey((k) => k + 1)}
                      >
                        {tr("common.retry")}
                      </Button>
                    </div>
                  ) : projectLookup.status === "ready" ? (
                    <ProjectSummaryCard
                      project={projectLookup.project}
                      summary={projectLookup.summary}
                    />
                  ) : (
                    <div className="hidden rounded-xl border border-dashed border-[var(--kin-hairline)] bg-[var(--kin-fill)] px-4 py-5 text-center text-strong text-kin-secondary md:block">
                      {tr("newChat.onePagerNoProject", {
                        project: projectLabel(cwd),
                      })}
                    </div>
                  )}
                </div>
              ) : null}
            </div>
          )}
        </div>
      </div>

      {/* The band the conversation page also pins: same outer padding, same
          inner column, so the composer keeps its place and width when Start
          replaces this page with the conversation. The block reason rides
          above the card, where the conversation puts its own notices. */}
      <div data-kin-bottom-chrome="" className="flex-none px-4 sm:px-7 pb-3 sm:pb-3.5 pt-1.5">
        <div className="max-w-conversation mx-auto space-y-1.5">
          {!pendingSend && sendBlockReason ? (
            <p role="status" className="px-1 text-caption text-kin-secondary">
              {sendBlockReason}
            </p>
          ) : null}
          <Composer
            agents={agents}
            roles={agentRoles}
            hostAgentId={mainAgentId}
            busy={sending}
            disabled={sending}
            focusSignal={wide ? 1 : 0}
            blockSend={Boolean(sendBlockReason)}
            sendLabel={tr("newChat.start")}
            initialValue={draftValue}
            initialAttachments={initialAttachments}
            placeholder={
              asRoutine
                ? tr("routines.promptPlaceholder")
                : tr("newChat.placeholder", { name: mainAgentName })
            }
            onAttachmentsChange={setDraftAttachments}
            onValueChange={applyPromptValue}
            onSubmit={onSubmit}
            footer={
              <RunConfigControl
                agentName={mainAgentName}
                agentId={mainAgentId}
                agentAvatar={mainAgentAvatar}
                model={selectedModel}
                models={modelsForAgent(available, mainAgentId)}
                onModelChange={setSelectedModel}
                permission={permissionMode}
                permissionModes={allowedPermissionModes}
                onPermissionChange={(m) => {
                  setPermissionMode(m);
                  setDraftPermissionMode(m);
                }}
                disabled={sending}
                agents={available}
                onAgentChange={(id) => {
                  setSelectedHost(id);
                  setSelectedModel("");
                }}
                extraRows={
                  <>
                    {visibleSheetExtraRows.map((control) => (
                      <RunConfigSheetRow
                        key={control}
                        label={tr(SHEET_CONTROL_LABEL[control])}
                        control={renderControl(control)}
                      />
                    ))}
                  </>
                }
              />
            }
            footerWide
          />
        </div>
      </div>
    </div>
  );
}
