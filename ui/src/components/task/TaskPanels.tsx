import type { Task, TaskEvent, TaskUsage } from "../../api/client";
import type { ChangedFile } from "../../lib/changedFiles";
import { isPanelAvailable, type PanelContext, type PanelId } from "../../lib/panels";
import type { PublishDraft } from "../../lib/publishDraft";
import { useT } from "../../i18n/react";
import PanelSurface from "../layout/PanelSurface";
import PublishPanel from "../pr/PublishPanel";
import PullRequestPanel from "../pr/PullRequestPanel";
import ChangedFilesBar from "../workspace/ChangedFilesBar";
import WorkspacePanel from "../workspace/WorkspacePanel";
import TaskUsageSummary from "../usage/TaskUsageSummary";

export type TaskPanelsProps = {
  task: Task;
  /** The machine the session runs on, or null when it runs on this one. */
  machine: { text: string; known: boolean } | null;
  /** The panel the page resolved for this view, if any. */
  panel: PanelId | null;
  active?: boolean;
  topInset?: boolean;
  /** What the panel registry was asked about — publish's gate is read from it. */
  panelCtx: PanelContext;
  usage: TaskUsage | null;
  usageLoading: boolean;
  /** Task event stream, for the workspace panel's diff reconstruction. */
  events: TaskEvent[];
  changedFiles: ChangedFile[];
  /** A keep/discard bulk action is in flight. */
  reviewBusy: boolean;
  /** The session's turn has ended; keep/discard review actions apply. */
  terminal: boolean;
  workspaceOpenPath: string | null;
  workspaceOpenNonce: number;
  /** Bumps when an applied link says the list: the panel leaves its file. */
  workspaceShowListNonce?: number;
  selectedWorkspaceId: string | null | undefined;
  onSelectWorkspace: (id: string | null) => void;
  onOpenPath: (path: string) => void;
  /** A file picked inside the panel; the page writes the address. */
  onPanelSelectPath?: (path: string) => void;
  onOpenFilesPanel: () => void;
  onOpenPr: () => void;
  onShowFiles: () => void;
  onKeepAll: () => void | Promise<void>;
  onDiscardAll: () => void | Promise<void>;
  onPublish: () => void;
  onFindFile: () => void;
  onSendFollowUp?: (text: string) => Promise<void>;
  onClosePanel: () => void;
  /** The agent's last answer, as the publish tab's opening draft. */
  publishDraft: PublishDraft;
  onPublishRowChanged: () => void;
};

export default function TaskPanels({
  task,
  machine,
  panel,
  active = true,
  topInset = true,
  panelCtx,
  usage,
  usageLoading,
  events,
  changedFiles,
  reviewBusy,
  terminal,
  workspaceOpenPath,
  workspaceOpenNonce,
  workspaceShowListNonce,
  selectedWorkspaceId,
  onSelectWorkspace,
  onOpenPath,
  onPanelSelectPath,
  onOpenFilesPanel,
  onOpenPr,
  onShowFiles,
  onKeepAll,
  onDiscardAll,
  onPublish,
  onFindFile,
  onSendFollowUp,
  onClosePanel,
  publishDraft,
  onPublishRowChanged,
}: TaskPanelsProps) {
  const tr = useT();
  const filesOpen = panel === "files";
  const prOpen = panel === "pr";
  const publishOffered = machine !== null && isPanelAvailable("publish", panelCtx);
  const publishOpen = panel === "publish" && publishOffered;

  return (
    <>
      {/* Session side rail — usage + diffs, floats over the chat instead of squeezing its width (Codex-style).

          It yields to an open panel. The rail is anchored to the page's right
          edge, which from `lg` up is where the panel column now sits: leaving
          both would float the rail over the panel's own close button, and the
          panel already shows the changed files the rail repeats. */}
      {panel === null && (
        <aside
          className="hidden min-[1600px]:flex absolute top-14 right-3 bottom-3 z-10 w-inspector-rail flex-col gap-2.5 rounded-xl bg-[var(--kin-inspector)] backdrop-blur-md shadow-e2 px-3 py-3 min-h-0 overflow-y-auto kin-scroll"
          aria-label={tr("task.sessionRail")}
        >
          <TaskUsageSummary usage={usage} loading={usageLoading} variant="card" />
          <ChangedFilesBar
            files={changedFiles}
            onOpenPath={onOpenPath}
            onOpenPanel={onOpenFilesPanel}
            reviewActions={terminal}
            onKeepAll={onKeepAll}
            onDiscardAll={onDiscardAll}
            actionsBusy={reviewBusy}
            variant="card"
          />
        </aside>
      )}

      {(filesOpen || prOpen || publishOpen) && (
        <PanelSurface
          label={
            prOpen ? tr("pr.title") : publishOpen ? tr("publish.title") : tr("workspace.title")
          }
          shape="column"
          hidden={!active}
          topInset={topInset}
        >
          <div className="h-full w-full">
            <WorkspacePanel
              taskId={task.id}
              cwd={task.cwd}
              active={active}
              openPath={workspaceOpenPath}
              openNonce={workspaceOpenNonce}
              showListNonce={workspaceShowListNonce}
              onSelectPath={onPanelSelectPath}
              events={events}
              changedFiles={changedFiles}
              selectedWorkspaceId={selectedWorkspaceId}
              currentWorkspaceId={task.current_workspace_id}
              onSelectWorkspace={onSelectWorkspace}
              reviewActions={terminal}
              onDiscardAll={onDiscardAll}
              actionsBusy={reviewBusy}
              onOpenPublish={publishOffered ? onPublish : undefined}
              onFindFile={onFindFile}
              onSendFollowUp={onSendFollowUp}
              onClose={onClosePanel}
              surface={prOpen ? "pr" : publishOpen ? "publish" : "files"}
              prPane={
                prOpen ? (
                  <PullRequestPanel
                    taskId={task.id}
                    active={active}
                    elsewhere={machine}
                    onClose={onClosePanel}
                    embedded
                  />
                ) : undefined
              }
              publishPane={
                publishOpen ? (
                  <PublishPanel
                    taskId={task.id}
                    machine={machine}
                    repo={task.workspace_repo ?? undefined}
                    branch={task.workspace_branch ?? undefined}
                    draft={publishDraft}
                    onRowChanged={onPublishRowChanged}
                    // The container owns the skin, the strip and the one close.
                    embedded
                  />
                ) : undefined
              }
              onOpenPr={onOpenPr}
              onShowFiles={onShowFiles}
            />
          </div>
        </PanelSurface>
      )}
    </>
  );
}
