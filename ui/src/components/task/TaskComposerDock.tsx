import type { ComponentProps } from "react";
import type { AgentInfo, Task, TaskUsage, Upload } from "../../api/client";
import type { AgentRole } from "../../lib/agentRoles";
import { useMinWidth } from "../../hooks/useMinWidth";
import { useT } from "../../i18n/react";
import Composer from "../chat/Composer";
import RunConfigControl, { RunConfigSheetRow, type RunConfigAvatar } from "../chat/RunConfigSheet";
import BranchPicker from "../chat/BranchPicker";
import RepoChip from "../chat/RepoChip";
import CwdPicker from "../chat/CwdPicker";
import type PermissionModePicker from "../chat/PermissionModePicker";
import type ModelPicker from "../chat/ModelPicker";
import { IconAlert, IconChevronDown, IconMachine } from "../icons";
import Button from "../ui/Button";
import TaskUsageSummary from "../usage/TaskUsageSummary";

type ComposerProps = ComponentProps<typeof Composer>;
type PermissionPickerProps = ComponentProps<typeof PermissionModePicker>;
type ModelPickerProps = ComponentProps<typeof ModelPicker>;

export type TaskComposerDockProps = {
  /** Whether this pane is the one on screen; hides the bottom-chrome marker otherwise. */
  active: boolean;
  task: Task;
  /** The session's turn has ended; the composer asks for a follow-up instead of queueing. */
  terminal: boolean;
  /** The task detail has loaded; until then the composer cannot send. */
  detailLoaded: boolean;
  agents: AgentInfo[];
  agentRoles: readonly AgentRole[] | null;
  hostAgentName: string;
  hostAgentAvatar: RunConfigAvatar;
  sending: boolean;
  stopping: boolean;
  initialValue: string;
  initialAttachments: Upload[];
  focusSignal: number;
  fileSearch?: ComposerProps["fileSearch"];
  onValueChange: (value: string) => void;
  onAttachmentsChange: (attachments: Upload[]) => void;
  onSubmit: ComposerProps["onSubmit"];
  onStop: NonNullable<ComposerProps["onStop"]>;
  composerModel: ModelPickerProps["value"];
  onComposerModelChange: ModelPickerProps["onChange"];
  composerPermissionMode: PermissionPickerProps["value"];
  onComposerPermissionChange: PermissionPickerProps["onChange"];
  taskAgentModels: ModelPickerProps["models"];
  taskAgentModelSource?: ModelPickerProps["source"];
  taskAgentModelStatus?: ModelPickerProps["status"];
  taskPermissionModes: NonNullable<PermissionPickerProps["modes"]>;
  /** The model the transcript reports, named when no explicit model is set. */
  transcriptModel?: string;
  usage: TaskUsage | null;
  usageLoading: boolean;
  /** The machine the session runs on, or null when it runs on this one. */
  machine: { text: string; known: boolean } | null;
  /** How many approvals or questions are waiting on the person. */
  waitingCount: number;
  /** Messages queued behind the running round; Stop drops them. */
  queuedCount?: number;
  /** The oldest waiting entry is an approval, so the band can offer the decision. */
  pendingIsApproval: boolean;
  pendingCardOnScreen: boolean;
  /** That approval is already being answered; the dock's Approve waits with it. */
  pendingApprovalBusy: boolean;
  onRevealFirstPending: () => void;
  /** The page's one decision path, called with the oldest pending approval. */
  onApproveFirstPending?: () => void;
  /** New output landed below the fold; the row above the bands offers it. */
  unseen?: number;
  /** Return the transcript to the newest output (the page's own handler). */
  showNewest?: () => void;
  queuedGuide?: boolean;
};

export default function TaskComposerDock({
  active,
  task,
  terminal,
  detailLoaded,
  agents,
  agentRoles,
  hostAgentName,
  hostAgentAvatar,
  sending,
  stopping,
  initialValue,
  initialAttachments,
  focusSignal,
  fileSearch,
  onValueChange,
  onAttachmentsChange,
  onSubmit,
  onStop,
  composerModel,
  onComposerModelChange,
  composerPermissionMode,
  onComposerPermissionChange,
  taskAgentModels,
  taskPermissionModes,
  transcriptModel,
  usage,
  usageLoading,
  machine,
  waitingCount,
  queuedCount = 0,
  pendingIsApproval,
  pendingCardOnScreen,
  pendingApprovalBusy,
  onRevealFirstPending,
  onApproveFirstPending,
  unseen = 0,
  showNewest,
  queuedGuide = false,
}: TaskComposerDockProps) {
  const tr = useT();
  const rail = useMinWidth(1600);
  // What each round control costs, said where the pointer rests on it: interrupt
  // drops the work in flight and declines what waits on the person; stop also
  // drops the queue.
  const runHints = terminal
    ? undefined
    : {
        interrupt:
          waitingCount > 0
            ? tr("composer.interruptCostWaiting", { count: String(waitingCount) })
            : tr("composer.interruptCost"),
        stop: queuedCount > 0 ? tr("composer.stopCostQueued", { count: String(queuedCount) }) : tr("composer.stop"),
      };

  return (
    <div
      data-kin-bottom-chrome={active ? "" : undefined}
      className="flex-none px-4 sm:px-7 pb-3 sm:pb-3.5 pt-1.5"
    >
      {/* New activity is a row in the bottom lane, never an overlay. The live
          region stays mounted while empty so its arrival is announced. The
          queued confirmation is a second row in the same lane, for the same
          reason: it used to be a toast that covered the composer. */}
      <div
        aria-live="polite"
        className="max-w-conversation mx-auto flex flex-none flex-col items-center"
      >
        {queuedGuide && (
          <div
            data-kin-queued-guide
            data-testid="queued-guide"
            role="status"
            className="mb-1.5 rounded-full bg-kin-elevated px-3.5 py-1 text-caption text-kin-secondary shadow-e2"
          >
            {tr("task.queuedGuide")}
          </div>
        )}
        {unseen > 0 && (
          <Button
            variant="secondary"
            onClick={showNewest}
            className="mb-1.5 rounded-full bg-kin-elevated px-3.5 shadow-e2"
          >
            {/* One nowrap row: preflight makes the icon's svg a block. */}
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
              <IconChevronDown className="w-4 h-4 flex-none" />
              {tr("task.newActivity")}
            </span>
          </Button>
        )}
      </div>
      <div className="max-w-conversation mx-auto space-y-1.5">
        {waitingCount > 0 && pendingIsApproval ? (
          <div className="flex items-center gap-2 rounded-xl border border-kin-orange/40 bg-kin-orange/15 px-3 py-2">
            <IconAlert className="w-4 h-4 flex-none text-kin-orange-ink" />
            <span className="min-w-0 flex-1 truncate text-subtitle font-medium text-kin-orange-ink">
              {tr("approval.cardTitle")}
              {waitingCount > 1 ? ` · +${waitingCount - 1}` : ""}
            </span>
            <Button variant="secondary" onClick={onRevealFirstPending} className="flex-none px-3">
              {tr("task.viewPending")}
            </Button>
            {pendingCardOnScreen ? null : (
              <Button
                variant="approve"
                disabled={pendingApprovalBusy}
                onClick={onApproveFirstPending}
                className="flex-none px-3"
              >
                {tr("chat.approve")}
              </Button>
            )}
          </div>
        ) : waitingCount > 0 ? (
          <Button
            variant="secondary"
            aria-label={tr("task.waitingOnYou", { count: String(waitingCount) })}
            onClick={onRevealFirstPending}
            className="w-full justify-center gap-1.5 rounded-xl border-kin-orange/40 bg-kin-orange/15 px-3 py-2 text-subtitle font-medium text-kin-orange-ink hover:bg-kin-orange/15"
          >
            <IconAlert className="w-4 h-4 flex-none" />
            {tr("task.waitingOnYou", { count: String(waitingCount) })}
          </Button>
        ) : null}
        <Composer
          key={task.id}
          agents={agents}
          roles={agentRoles}
          hostAgentId={task.agent || ""}
          fileSearch={fileSearch}
          busy={sending}
          running={!terminal}
          stopping={stopping}
          disabled={sending || stopping || !detailLoaded}
          initialValue={initialValue}
          initialAttachments={initialAttachments}
          focusSignal={focusSignal}
          placeholder={
            !terminal
              ? tr(waitingCount > 0 ? "composer.queuedWhileWaiting" : "composer.queuedWhileRunning")
              : tr("composer.followUpPlaceholder", { name: hostAgentName })
          }
          onValueChange={onValueChange}
          onAttachmentsChange={onAttachmentsChange}
          onSubmit={onSubmit}
          onStop={onStop}
          runHints={runHints}
          footerWide
          footer={
            active ? (
              <div className="flex min-w-0 flex-1 items-center gap-1 [&>button]:min-w-11">
                <RunConfigControl
                  agentName={hostAgentName}
                  agentId={task.agent || ""}
                  agentAvatar={hostAgentAvatar}
                  model={composerModel}
                  models={taskAgentModels}
                  onModelChange={onComposerModelChange}
                  permission={composerPermissionMode}
                  permissionModes={taskPermissionModes}
                  onPermissionChange={onComposerPermissionChange}
                  disabled={sending || stopping}
                  fallbackModelLabel={transcriptModel}
                  note={tr("runConfig.sessionNote")}
                  extraRows={
                    <>
                      {/* The agent is the sheet's own locked row (no `agents`
                          prop), so it is not repeated here. Where the work is:
                          a session on this machine has no recorded repository
                          and shows no row — its repository is the one the
                          pull-request panel looked up. */}
                      <RunConfigSheetRow
                        label={tr("newChat.rowCwd")}
                        control={
                          <CwdPicker cwd={task.cwd} locked compact onChange={() => undefined} />
                        }
                      />
                      {task.workspace_repo ? (
                        <RunConfigSheetRow
                          label={tr("pr.repoLabel")}
                          control={<RepoChip repo={task.workspace_repo} />}
                        />
                      ) : null}
                      <RunConfigSheetRow
                        label={tr("newChat.rowBranch")}
                        control={
                          <BranchPicker
                            cwd={task.cwd}
                            device={task.executing_device_id}
                            locked
                            compact
                          />
                        }
                      />
                      {machine ? (
                        <RunConfigSheetRow
                          label={tr("newChat.rowMachine")}
                          control={
                            <span
                              className="inline-flex min-w-0 items-center gap-1 text-caption text-kin-secondary"
                              title={tr("machine.remoteHint", { name: machine.text })}
                            >
                              <IconMachine size={12} className="flex-none" />
                              <span className="truncate">
                                {machine.known
                                  ? tr("machine.runsOn", { name: machine.text })
                                  : tr("machine.runsOnUnknown", { name: machine.text })}
                              </span>
                            </span>
                          }
                        />
                      ) : null}
                    </>
                  }
                />
                {!rail && !usageLoading && usage ? (
                  // The rail's own card carries usage above 1600.
                  <TaskUsageSummary
                    usage={usage}
                    loading={usageLoading}
                    variant="phone"
                    className="flex-none"
                  />
                ) : null}
              </div>
            ) : null
          }
        />
      </div>
    </div>
  );
}
