import { extractPrimaryToolPath } from "../../lib/changedFiles";
import { formatDuration } from "../../lib/duration";
import { shortPath } from "../../lib/paths";
import { useT } from "../../i18n/react";
import Button from "../ui/Button";
import { prettyToolName, type ToolStep } from "./transcriptProjection";

const STATUS_META = {
  error: { dot: "bg-kin-red", labelKey: "chat.progress.failed" },
  running: { dot: "bg-kin-blue animate-breathe", labelKey: "chat.progress.running" },
  done: { dot: "bg-kin-green", labelKey: "chat.progress.done" },
} as const;

function ToolPathAction({
  filePath,
  onOpenPath,
  canOpenPath,
  inline,
}: {
  filePath?: string | null;
  onOpenPath?: (path: string) => void;
  canOpenPath?: (path: string) => boolean;
  inline: boolean;
}) {
  const tr = useT();
  if (!filePath || !onOpenPath) return null;
  if (!(canOpenPath?.(filePath) ?? true)) {
    return (
      <span
        className={`${inline ? "flex-none max-w-[40%] truncate pt-0.5" : "block"} font-mono text-caption text-kin-muted`}
        title={filePath}
      >
        {tr("workspace.outsideWorkspace")}
      </span>
    );
  }
  return (
    <Button
      variant="quiet"
      className={`${inline ? "flex-none max-w-[40%] pt-0.5" : ""} justify-start rounded-md p-0 text-left font-mono text-caption font-normal hover:bg-transparent hover:underline`}
      title={filePath}
      onClick={(e) => {
        if (inline) e.stopPropagation();
        onOpenPath(filePath);
      }}
    >
      <span className={`${inline ? "block truncate" : ""} text-kin-blue-ink`}>
        {inline ? shortPath(filePath, 28) : `${tr("workspace.openFile")} · ${shortPath(filePath, 48)}`}
      </span>
    </Button>
  );
}

export default function ToolStepRow({
  tool,
  index,
  depth = 0,
  open,
  onToggle,
  onOpenPath,
  canOpenPath,
}: {
  tool: ToolStep;
  /** The step's number in the box; 0 for a nested row, which shows a tick instead. */
  index: number;
  /** Nesting under the call that spawned it; 0 is the main thread. */
  depth?: number;
  open: boolean;
  onToggle: () => void;
  onOpenPath?: (path: string) => void;
  /** Whether the checkout can open this path; absent means today's answer. */
  canOpenPath?: (path: string) => boolean;
}) {
  const tr = useT();
  const filePath = extractPrimaryToolPath(tool.name, tool.input);
  const hasDetail = Boolean(tool.output?.trim()) || tool.input != null;
  // A nested row is indented under its parent, and its payload follows it in.
  const indent = depth > 0 ? { paddingLeft: 12 + depth * 16 } : undefined;
  const detailIndent = depth > 0 ? { paddingLeft: 40 + depth * 16 } : undefined;
  const meta = STATUS_META[tool.status];
  const detailBlocks = [
    tool.input != null ? { label: tr("chat.progress.input"), text: formatToolJson(tool.input), maxH: "max-h-28" } : null,
    tool.output?.trim() ? { label: tr("chat.progress.output"), text: tool.output, maxH: "max-h-36" } : null,
  ].filter((block): block is { label: string; text: string; maxH: string } => block !== null);

  return (
    <div className="text-body">
      {/* A full-width disclosure row on the console's facade: the button is the
          hit area the facade draws its focus ring and phone floor around, and
          the row's own geometry (padding, gap, alignment) sits on the content
          span inside it, which is where Astryx puts a button's children. */}
      <Button
        variant="quiet"
        onClick={() => hasDetail && onToggle()}
        className={`flex w-full justify-start rounded-sm p-0 text-left font-normal hover:bg-transparent ${hasDetail ? "cursor-pointer" : "cursor-default"}`}
        style={indent}
        aria-expanded={open}
      >
        <span className={`flex w-full items-start gap-2 px-3 py-1.5 ${hasDetail ? "hover:bg-kin-fill" : ""}`}>
          <span
            className="flex-none w-5 text-caption tabular-nums text-kin-muted pt-0.5"
            aria-hidden={depth > 0 ? true : undefined}
          >
            {depth > 0 ? "↳" : index}
          </span>
          <span className={`mt-1.5 w-1.5 h-1.5 rounded-full flex-none ${meta.dot}`} title={tr(meta.labelKey)} />
          <span className="font-mono text-caption text-kin-muted flex-none pt-px">
            {prettyToolName(tool.name)}
          </span>
          {tool.sidechain && (
            <span className="flex-none rounded bg-[var(--kin-fill-strong)] px-1 text-micro text-kin-muted">
              {tr("chat.progress.subagent")}
            </span>
          )}
          <span className="flex-1 min-w-0 whitespace-normal break-words text-kin-secondary">
            {tool.summary}
          </span>
          {tool.status !== "running" && tool.durationMs != null && (
            <span
              className="flex-none text-caption tabular-nums text-kin-muted pt-0.5"
              data-tool-duration={tool.durationMs}
            >
              {formatDuration(tool.durationMs)}
            </span>
          )}
          <ToolPathAction filePath={filePath} onOpenPath={onOpenPath} canOpenPath={canOpenPath} inline />
          {hasDetail && (
            <span className="flex-none text-caption text-kin-muted pt-0.5">
              {open ? tr("chat.progress.hide") : tr("chat.progress.details")}
            </span>
          )}
        </span>
      </Button>
      {open && hasDetail && (
        <div className="px-3 pb-2 pl-10 space-y-1.5" style={detailIndent}>
          <ToolPathAction filePath={filePath} onOpenPath={onOpenPath} canOpenPath={canOpenPath} inline={false} />
          {detailBlocks.map((block) => (
            <div key={block.label}>
              <div className="text-micro font-semibold uppercase tracking-label text-kin-muted mb-0.5">
                {block.label}
              </div>
              <pre
                className={`overflow-x-auto ${block.maxH} text-caption font-mono text-kin-secondary whitespace-pre-wrap break-all rounded-md bg-[var(--kin-fill)] px-2 py-1.5`}
              >
                {block.text}
              </pre>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function formatToolJson(input: unknown): string {
  if (typeof input === "string") return input;
  try {
    return JSON.stringify(input, null, 2);
  } catch {
    return String(input);
  }
}
