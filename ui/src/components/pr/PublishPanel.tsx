import { useCallback, useEffect, useState } from "react";
import {
  ApiError,
  createTaskBranch,
  publishTaskPullRequest,
  type PublishReport,
} from "../../api/client";
import { useT } from "../../i18n/react";
import { isImeKeyEvent } from "../../lib/ime";
import { shortRepo } from "../../lib/prObservation";
import { blockedHeadline, isSessionRunsHere } from "../../lib/publishBlocked";
import type { PublishDraft } from "../../lib/publishDraft";
import { MAX_TITLE_CHARS, publishWordsRefusal } from "../../lib/publishWords";
import { IconAlert, IconExternal, IconPullRequest, IconSend, IconSpinner, IconX } from "../icons";
import PanelSurface from "../layout/PanelSurface";
import Button from "../ui/Button";

type Props = {
  taskId: string;
  machine: { text: string; known: boolean };
  /** Where the Hub remembers the work being, which is what it draws before asking. */
  repo?: string;
  branch?: string;
  /** The agent's last answer, as the opening draft. Both boxes stay editable. */
  draft: PublishDraft;
  onClose?: () => void;
  onRowChanged?: () => void;
  embedded?: boolean;
};

export default function PublishPanel({
  taskId,
  machine,
  repo,
  branch,
  draft,
  onClose,
  onRowChanged,
  embedded = false,
}: Props) {
  const tr = useT();
  const [title, setTitle] = useState(draft.title);
  const [body, setBody] = useState(draft.body);
  const [busy, setBusy] = useState(false);
  const [escaping, setEscaping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<PublishReport | null>(null);
  const [seenBranch, setSeenBranch] = useState("");
  const shownBranch = seenBranch || branch || "";

  useEffect(() => {
    if (!onClose) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || isImeKeyEvent(event)) return;
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const describe = useCallback(
    (err: unknown) => {
      if (err instanceof ApiError) {
        if (err.status === 503) return tr("publish.unavailable");
        if (isSessionRunsHere(err)) return tr("publish.notHere");
        return err.message;
      }
      return err instanceof Error ? err.message : String(err);
    },
    [tr],
  );

  const publish = useCallback(
    async (words: { title: string; body: string }) => {
      setBusy(true);
      setError(null);
      try {
        const answer = await publishTaskPullRequest(taskId, words);
        setReport(answer);
        if (answer.branch) setSeenBranch(answer.branch);
        if (answer.pushed) {
          onRowChanged?.();
        }
      } catch (err) {
        setReport(null);
        setError(describe(err));
      } finally {
        setBusy(false);
      }
    },
    [taskId, describe, onRowChanged],
  );

  const escape = useCallback(async () => {
    setEscaping(true);
    setError(null);
    try {
      const answer = await createTaskBranch(taskId);
      const current = answer.current ?? "";
      if (current) setSeenBranch(current);
      onRowChanged?.();
      await publish({ title, body });
    } catch (err) {
      setError(describe(err));
    } finally {
      setEscaping(false);
    }
  }, [taskId, title, body, publish, describe, onRowChanged]);

  const blocked = report?.blocked ?? "";
  const headline = blockedHeadline(blocked);
  const wordsRefusal = publishWordsRefusal({ title, body });
  const canPublish = wordsRefusal === "" && !busy && !escaping;
  const working = busy || escaping;

  const pane = (
    <>
      {/* Header — matches the workspace and pull-request panels */}
      <div className="flex flex-none items-center gap-2 border-b border-[var(--kin-hairline)] px-3 py-2">
        <IconSend size={14} className="flex-none text-kin-muted" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-body font-semibold text-kin-text">
            {tr("publish.title")}
          </div>
          <div className="truncate text-caption text-kin-muted" title={machine.text}>
            {machine.known
              ? tr("publish.on", { name: machine.text })
              : tr("publish.onUnknown", { name: machine.text })}
          </div>
        </div>
        {onClose && !embedded && (
          <Button
            variant="quiet"
            onClick={onClose}
            className="group min-h-0! flex-none rounded-md p-1.5"
            aria-label={tr("publish.close")}
            title={tr("publish.close")}
          >
            <span className="text-kin-muted transition-colors group-hover:text-kin-text">
              <IconX size={14} />
            </span>
          </Button>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto kin-scroll px-3 py-3">
        <div className="mx-auto max-w-conversation space-y-3">
          {/* What is about to happen, before it happens. */}
          <dl className="space-y-1 rounded-lg border border-[var(--kin-hairline)] bg-[var(--kin-fill)] px-3 py-2.5 text-body">
            <Row label={tr("publish.repoLabel")} value={repo ? shortRepo(repo) : ""} full={repo} />
            <Row label={tr("publish.branchLabel")} value={shownBranch} mono />
          </dl>
          <p className="text-caption text-kin-muted">{tr("publish.what")}</p>

          <label className="block">
            <span className="mb-1 block text-caption font-medium text-kin-muted">
              {tr("publish.titleLabel")}
            </span>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={tr("publish.titlePlaceholder")}
              disabled={working}
              maxLength={MAX_TITLE_CHARS}
              className="w-full rounded-md border border-[var(--kin-hairline-strong)] bg-[var(--kin-fill)] px-2 py-1.5 text-strong text-kin-text outline-none focus:border-kin-blue/50 disabled:opacity-60"
            />
          </label>

          <label className="block">
            <span className="mb-1 block text-caption font-medium text-kin-muted">
              {tr("publish.bodyLabel")}
            </span>
            <textarea
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder={tr("publish.bodyPlaceholder")}
              disabled={working}
              rows={10}
              className="w-full resize-y rounded-md border border-[var(--kin-hairline-strong)] bg-[var(--kin-fill)] px-2 py-1.5 font-mono text-body leading-prose text-kin-text outline-none focus:border-kin-blue/50 disabled:opacity-60"
            />
          </label>

          {/* The answer, drawn where the question was asked. */}
          {report?.pushed && (
            <div className="rounded-lg border border-[var(--kin-hairline)] bg-[var(--kin-fill)] px-3 py-2.5">
              {report.number ? (
                <a
                  href={report.url}
                  target="_blank"
                  rel="noreferrer"
                  className="flex items-center gap-1.5 text-strong font-medium text-kin-text hover:underline"
                >
                  <IconPullRequest size={14} className="flex-none text-kin-green-ink" />
                  <span>{tr("publish.published", { number: report.number })}</span>
                  <IconExternal size={11} className="flex-none" />
                </a>
              ) : (
                <p className="flex items-start gap-1.5 text-body text-kin-orange-ink">
                  <IconAlert size={13} className="mt-0.5 flex-none" />
                  <span>{tr("publish.pushedNoPR")}</span>
                </p>
              )}
              {report.reason && <p className="mt-1 text-caption text-kin-muted">{report.reason}</p>}
            </div>
          )}

          {blocked && (
            <div className="rounded-lg border border-[var(--kin-hairline)] bg-[var(--kin-fill)] px-3 py-2.5">
              {headline && (
                <p className="flex items-start gap-1.5 text-body text-kin-text">
                  <IconAlert size={13} className="mt-0.5 flex-none text-kin-orange-ink" />
                  <span>{headline}</span>
                </p>
              )}
              {/*
                The machine's own sentence, kept under the headline: it names the
                branch and the files, which a sentence written here could only
                guess at. A code nobody has a sentence for is shown as itself,
                because inventing one for it would be this side guessing twice.
              */}
              <p
                className={
                  headline
                    ? "mt-1 text-caption leading-prose text-kin-muted"
                    : "flex items-start gap-1.5 text-body text-kin-text"
                }
              >
                {!headline && (
                  <IconAlert size={13} className="mt-0.5 flex-none text-kin-orange-ink" />
                )}
                <span>
                  {headline ? `${tr("publish.said")} ` : ""}
                  {report?.reason || tr("publish.blocked", { code: blocked })}
                </span>
              </p>
              {blocked === "default_branch" && (
                <Button
                  variant="default"
                  onClick={() => void escape()}
                  disabled={!canPublish}
                  className="mt-2 text-body md:min-h-0 md:px-3 md:py-1.5"
                >
                  {escaping && <IconSpinner size={13} strokeWidth={2} />}
                  {tr("publish.escape")}
                </Button>
              )}
            </div>
          )}

          {error && (
            <p className="flex items-start gap-1.5 text-body text-kin-red-ink">
              <IconAlert size={13} className="mt-0.5 flex-none" />
              <span>{error}</span>
            </p>
          )}

          <div className="flex items-center gap-2 pt-0.5">
            <Button
              variant={blocked === "default_branch" ? "secondary" : "default"}
              onClick={() => void publish({ title: title.trim(), body })}
              disabled={!canPublish}
              className="text-body md:min-h-0 md:px-3.5 md:py-1.5"
            >
              {busy && <IconSpinner size={13} strokeWidth={2} />}
              {busy ? tr("publish.publishing") : tr("publish.action")}
            </Button>
            {wordsRefusal && (
              <span className="text-caption text-kin-muted">{tr(wordsRefusal)}</span>
            )}
          </div>
        </div>
      </div>
    </>
  );

  if (embedded) return <div className="h-full min-h-0 flex flex-col">{pane}</div>;

  return (
    <PanelSurface label={tr("publish.title")} className="flex flex-col" shape="column">
      {pane}
    </PanelSurface>
  );
}

function Row({
  label,
  value,
  full,
  mono = false,
}: {
  label: string;
  value: string;
  full?: string;
  mono?: boolean;
}) {
  const tr = useT();
  return (
    <div className="flex items-baseline gap-2">
      <dt className="w-[68px] flex-none text-caption text-kin-muted">{label}</dt>
      <dd
        className={[
          "min-w-0 flex-1 truncate text-kin-text",
          mono ? "font-mono text-caption" : "",
        ].join(" ")}
        title={full || value}
      >
        {value || tr("publish.unknown")}
      </dd>
    </div>
  );
}
