import type { CSSProperties, ReactNode } from "react";
import { Link } from "react-router-dom";
import type { Task } from "../../api/client";
import { taskDisplayTitle } from "../../lib/taskTitle";
import { useLocalTaskTitles } from "../../lib/taskTitles";
import { useT } from "../../i18n/react";
import {
  IconArchive,
  IconBack,
  IconMore,
  IconPanel,
  IconPullRequest,
  IconRestore,
  IconSessions,
  IconShare,
  IconTrash,
} from "../icons";
import MobileHeader, { MobileHeaderButton } from "../mobile/MobileHeader";
import Button from "../ui/Button";

function StatusPill({ degraded }: { degraded: boolean }) {
  const tr = useT();
  return (
    <span
      data-task-status={degraded ? "reconnect" : "running"}
      className={[
        "inline-flex flex-none items-center whitespace-nowrap rounded-full px-2 py-0.5",
        "text-micro font-semibold leading-flush tabular-nums",
        degraded ? "bg-kin-orange/10 text-kin-orange-ink" : "bg-kin-blue/10 text-kin-blue-ink",
      ].join(" ")}
    >
      {degraded ? tr("task.reconnect") : tr("task.running")}
    </span>
  );
}

function SubagentCount({ count }: { count: number }) {
  const tr = useT();
  return (
    <span className="inline-flex flex-none items-center whitespace-nowrap text-micro text-kin-muted tabular-nums">
      {tr("task.subagentCount", { count })}
    </span>
  );
}

function VerbContent({ children }: { children: ReactNode }) {
  return <span className="inline-flex items-center gap-1.5 whitespace-nowrap">{children}</span>;
}

function HeaderBtn({
  pressed,
  label,
  title = label,
  onClick,
  disabled,
  className = "text-kin-secondary hover:text-kin-text",
  children,
}: {
  pressed?: boolean;
  label?: string;
  title?: string;
  onClick: () => void;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const tone =
    pressed === undefined
      ? className
      : pressed
        ? "border-kin-blue/50 bg-kin-blue/15 text-kin-text"
        : "text-kin-secondary hover:text-kin-text";
  return (
    <Button
      variant="secondary"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={pressed}
      aria-label={label}
      title={title}
      className={`flex-none h-11 min-w-11 gap-1.5 rounded-md px-2 text-body font-normal disabled:opacity-40 ${tone}`}
    >
      {children}
    </Button>
  );
}

export type TaskHeaderProps = {
  task: Task;
  hostAgentName: string;
  hostAgentAvatar: { initials: string; className: string };
  project: string;
  /** The session's turn has ended; Stop is hidden and no status is shown. */
  terminal: boolean;
  /** Connected to the daemon's live stream but not receiving it. */
  degraded: boolean;
  subagentsRunning?: number;
  filesOpen: boolean;
  /** The read-only pull-request panel is the surface in front. */
  prOpen: boolean;
  panelOpen: boolean;
  archiving: boolean;
  deleting: boolean;
  stopping: boolean;
  onToggleWorkspace: () => void;
  onTogglePr: () => void;
  onShare: () => void;
  onToggleArchive: () => void | Promise<void>;
  onDelete: () => void | Promise<void>;
  onStop: () => void | Promise<void>;
  onBack: () => void;
  onOpenActions: () => void;
  onShowList: () => void;
  topInset?: boolean;
  compact?: boolean;
  phone?: boolean;
  /** Files this turn changed, shown beside the files entry's name. */
  changedFileCount?: number;
};

export default function TaskHeader({
  task,
  hostAgentName,
  hostAgentAvatar,
  project,
  terminal,
  degraded,
  subagentsRunning = 0,
  filesOpen,
  prOpen,
  panelOpen,
  archiving,
  deleting,
  stopping,
  onToggleWorkspace,
  onTogglePr,
  onShare,
  onToggleArchive,
  onDelete,
  onStop,
  onBack,
  onOpenActions,
  onShowList,
  topInset = true,
  compact = false,
  phone = false,
  changedFileCount = 0,
}: TaskHeaderProps) {
  const tr = useT();
  const filesName = tr("workspace.title");
  const filesLabel =
    changedFileCount > 0 ? tr("workspace.filesCount", { count: changedFileCount }) : filesName;
  const [localTitles] = useLocalTaskTitles();
  const title = taskDisplayTitle(task, localTitles);
  const archiveLabel = task.archived_at ? tr("task.unarchiveSession") : tr("task.archiveSession");

  if (phone) {
    return (
      <>
        {/*
          The phone's one bar: back, the session's title, the 文件 entry and the
          ⋯ that opens the same action sheet the chip row used to. The chip row
          was a second 44px line holding a host badge, a project link, a status
          word and the overflow trigger — on a 390px screen it took two rows and
          its own horizontal scroll, and the title above it was truncated to
          make room. Everything but the title is now one tap away.
        */}
        {/* 43 px + the hairline is the 44 px reading bar; `box-content` keeps a
          notch's safe-area inset outside it. */}
        {/* One text line, not two — the story's frame 01 draws exactly this
          band: back · title · 文件 · ⋯. A title plus the live pill, the
          subagent count and the project needed ~37 of those 43 px, so the
          title sat on the bar's top edge and the pill on its hairline; the
          reading walk scored that density as crammed (KIN-QUALITY-001, D16).
          The live run keeps its existing homes — the composer's Stop while a
          turn runs and the transcript's activity line — and a degraded stream
          keeps the shell's reconnect strip, so the bar adds no status, badge
          or second line of its own. */}
        <MobileHeader
          topInset={topInset}
          className="box-content h-[43px] [&>div]:h-full [&>div]:min-h-0"
          title={title}
          leading={
            <MobileHeaderButton label={tr("app.back")} onClick={onBack}>
              <IconBack size={20} strokeWidth={2} />
            </MobileHeaderButton>
          }
          trailing={
            <>
              {/*
                The files entry is a glyph, not a second "文件" word. The
                action sheet below already has a row whose text is exactly
                that word; two controls with the same visible name made the
                sheet's row unreachable by name (the walk pressed the covered
                header one and timed out), and a phone has no hover to tell
                them apart. The accessible name stays the same word.
              */}
              <MobileHeaderButton label={filesName} onClick={onToggleWorkspace} tone="muted">
                <IconPanel size={19} />
              </MobileHeaderButton>
              <MobileHeaderButton
                label={tr("task.sessionActions")}
                onClick={onOpenActions}
                tone="muted"
              >
                <IconMore size={19} />
              </MobileHeaderButton>
            </>
          }
        />
      </>
    );
  }

  return (
    <>
      {/* Desktop's bar. Same content as before; the phone branch above owns
          the small widths now, so the mobile-only controls are gone. */}
      <div
        data-task-header="desktop"
        /* `h-11` is the 44 px chrome (hairline included); `min-h-11` stays for the walk's selector. */
        className="@container hidden md:flex min-h-11 h-11 flex-none items-center px-5 border-b border-[var(--kin-hairline)]"
        style={{ WebkitAppRegion: "drag" } as CSSProperties}
      >
        {compact ? (
          <>
            <div
              className="min-w-0 flex-1 truncate text-strong font-semibold text-kin-text"
              title={title}
            >
              {title}
            </div>
            <div
              className="ml-2 flex flex-none items-center gap-2 whitespace-nowrap text-body text-kin-muted"
              style={{ WebkitAppRegion: "no-drag" } as CSSProperties}
            >
              {/* A label, not a third action. */}
              <span className="max-w-[8rem] truncate text-kin-secondary" title={project}>
                {project}
              </span>
              <HeaderBtn
                pressed={filesOpen}
                label={filesName}
                title={tr("workspace.toggle")}
                onClick={onToggleWorkspace}
              >
                <VerbContent>
                  <IconPanel size={16} />
                  <span>{filesLabel}</span>
                </VerbContent>
              </HeaderBtn>
              <HeaderBtn label={tr("task.sessionActions")} onClick={onOpenActions}>
                <IconMore size={18} />
              </HeaderBtn>
            </div>
          </>
        ) : (
          <>
            {/* The title keeps a readable floor rather than yielding to the verbs:
            with a panel open at 1100px the row is ~700px wide, and a `flex-1`
            title with no floor collapsed to its first character. The action
            cluster is the one that scrolls when space runs out. */}
            <div className="min-w-cell flex-1">
              <div className="text-strong font-semibold text-kin-text truncate">{title}</div>
            </div>
            <div
              className="ml-2 flex min-w-0 items-center gap-2 overflow-x-auto kin-scroll whitespace-nowrap text-body text-kin-muted"
              style={{ WebkitAppRegion: "no-drag" } as CSSProperties}
            >
              <span
                className="inline-flex items-center gap-1.5 rounded-md border border-[var(--kin-hairline-strong)] bg-[var(--kin-fill)] px-2 py-1"
                title={tr("newChat.hostAgent", { name: hostAgentName })}
              >
                <span
                  className={`w-4 h-4 rounded-md inline-flex items-center justify-center text-micro font-semibold ${hostAgentAvatar.className}`}
                >
                  {hostAgentAvatar.initials}
                </span>
                <span className="hidden @min-[1140px]:inline">
                  {tr("newChat.hostAgent", { name: hostAgentName })}
                </span>
              </span>
              {/* The list column yielded to an open panel; this is its way back.
              It is desktop-only because the phone has no list column to
              reveal — its list is a page, not a column (TASTE 3). */}
              {panelOpen && (
                <HeaderBtn label={tr("nav.showList")} onClick={onShowList}>
                  <VerbContent>
                    <IconSessions size={13} />
                    <span>{tr("nav.showList")}</span>
                  </VerbContent>
                </HeaderBtn>
              )}
              <HeaderBtn
                pressed={filesOpen}
                label={filesName}
                title={tr("workspace.toggle")}
                onClick={onToggleWorkspace}
              >
                <VerbContent>
                  <IconPanel size={13} />
                  {/* Below the container's verb floor the verbs keep their
                  icon, accessible name and tooltip but give up the word, so
                  the row narrows with the column instead of clipping. The
                  count stays in the visible label when both fit. */}
                  <span className="hidden @min-[1140px]:inline">{filesLabel}</span>
                </VerbContent>
              </HeaderBtn>
              {/* The pull request is a sibling surface to the workspace, in the
              same right-side container (TASTE 17), so its toggle is that
              toggle's peer rather than a row inside the file tree. */}
              <HeaderBtn pressed={prOpen} label={tr("pr.title")} onClick={onTogglePr}>
                <VerbContent>
                  <IconPullRequest size={13} />
                  <span className="hidden @min-[1140px]:inline">{tr("pr.title")}</span>
                </VerbContent>
              </HeaderBtn>
              <HeaderBtn label={tr("task.share")} title={tr("task.shareTitle")} onClick={onShare}>
                <VerbContent>
                  <IconShare size={13} />
                  <span className="hidden @min-[1140px]:inline">{tr("task.share")}</span>
                </VerbContent>
              </HeaderBtn>
              <HeaderBtn
                label={archiveLabel}
                disabled={archiving}
                onClick={() => void onToggleArchive()}
              >
                {task.archived_at ? <IconRestore size={13} /> : <IconArchive size={13} />}
              </HeaderBtn>
              <HeaderBtn
                label={tr("task.deleteSession")}
                disabled={deleting}
                onClick={() => void onDelete()}
                className="text-kin-secondary hover:text-kin-red-ink hover:border-kin-red/35"
              >
                <IconTrash size={13} />
              </HeaderBtn>
              {task.project_id ? (
                <Link
                  to={`/sessions?project=${encodeURIComponent(task.project_id)}`}
                  title={project}
                  className="inline-flex min-h-11 min-w-11 max-w-[10rem] flex-none items-center justify-center rounded-md px-2 text-kin-secondary hover:text-kin-text hover:underline md:max-w-none"
                >
                  <span className="min-w-0 truncate">{project}</span>
                </Link>
              ) : (
                <span className="max-w-[10rem] md:max-w-none truncate" title={project}>
                  {project}
                </span>
              )}
              {!terminal && (
                <>
                  {/* The count merges into the live-state cluster the pill already
                  leads: same row, same moment, no new container. */}
                  {subagentsRunning > 0 && <SubagentCount count={subagentsRunning} />}
                  <StatusPill degraded={degraded} />
                  <Button
                    variant="secondary"
                    onClick={() => void onStop()}
                    disabled={stopping}
                    className="flex-none h-11 text-body font-semibold text-kin-red-ink hover:bg-kin-red/15 disabled:opacity-40 px-2 rounded-md border-kin-red/30 bg-kin-red/10"
                  >
                    {stopping ? tr("task.stopping") : tr("composer.stop")}
                  </Button>
                </>
              )}
            </div>
          </>
        )}
      </div>
    </>
  );
}
