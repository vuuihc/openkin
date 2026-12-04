import { useCallback, useEffect, useRef, useState } from "react";
import {
  ApiError,
  getTaskPullRequest,
  refreshTaskPullRequest,
  type PullRequestObservation,
  type TaskPullRequestSnapshot,
} from "../../api/client";
import { useT } from "../../i18n/react";
import { isImeKeyEvent } from "../../lib/ime";
import { overlayOwnsKeyboard } from "../../lib/overlayOwnsKeyboard";
import { formatRelativeTime } from "../../lib/relativeTime";
import PanelSurface from "../layout/PanelSurface";
import {
  absentRepoLabel,
  ciLabel,
  headerLabel,
  leadObservation,
  shouldAskForRead,
  otherPullRequests,
  parseCISummary,
  parseReviews,
  reviewStateLabel,
  stateLabel,
  unobservedLabel,
  type Elsewhere,
  type Review,
} from "../../lib/prObservation";
import {
  IconAlert,
  IconCheck,
  IconExternal,
  IconPullRequest,
  IconRefresh,
  IconSpinner,
  IconX,
} from "../icons";
import Button from "../ui/Button";

type Props = {
  taskId: string;
  active?: boolean;
  elsewhere?: Elsewhere;
  onClose?: () => void;
  embedded?: boolean;
};

export default function PullRequestPanel({
  taskId,
  active = true,
  elsewhere = null,
  onClose,
  embedded = false,
}: Props) {
  const tr = useT();
  const [snapshot, setSnapshot] = useState<TaskPullRequestSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const describe = useCallback(
    (err: unknown) => {
      if (err instanceof ApiError) {
        if (err.status === 503) return tr("pr.unavailable");
        if (err.status === 403) return tr("pr.forbidden");
      }
      return err instanceof Error ? err.message : String(err);
    },
    [tr],
  );

  const latest = useRef(0);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      const seq = ++latest.current;
      const mine = () => seq === latest.current;
      try {
        const next = await getTaskPullRequest(taskId, signal);
        if (signal?.aborted || !mine()) return;
        setSnapshot(next);
        setError(null);
      } catch (err) {
        if (signal?.aborted || !mine()) return;
        setError(describe(err));
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [taskId, describe],
  );

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const [, setTick] = useState(0);
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [active]);

  useEffect(() => {
    if (!active || !onClose) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || isImeKeyEvent(event)) return;
      if (overlayOwnsKeyboard()) return;
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, onClose]);

  const onRefresh = useCallback(
    async (options?: { implicit?: boolean }) => {
      const implicit = options?.implicit === true;
      // Supersedes any read in flight, including the panel's first one.
      const seq = ++latest.current;
      setBusy(true);
      try {
        const next = await refreshTaskPullRequest(taskId);
        if (seq !== latest.current) return;
        latest.current += 1;
        setSnapshot(next);
        setError(null);
      } catch (err) {
        if (seq !== latest.current) return;
        latest.current += 1;
        if (!implicit) setError(describe(err));
      } finally {
        setBusy(false);
      }
    },
    [taskId, describe],
  );

  const asked = useRef(false);
  useEffect(() => {
    if (asked.current) return;
    if (!shouldAskForRead(snapshot, elsewhere)) return;
    asked.current = true;
    void onRefresh({ implicit: true });
  }, [snapshot, elsewhere, onRefresh]);

  const lead = leadObservation(snapshot?.observations, snapshot?.branch);
  const others = otherPullRequests(snapshot?.observations, lead);

  const body = (
    <>
      {/* Header — matches the workspace and publish panels */}
      <div className="flex flex-none items-center gap-2 border-b border-[var(--kin-hairline)] px-3 py-2">
        <IconPullRequest size={14} className="flex-none text-kin-muted" />
        <div className="min-w-0 flex-1">
          <div className="truncate text-body font-semibold text-kin-text">{tr("pr.title")}</div>
          <div className="truncate font-mono text-caption text-kin-muted">
            {headerLabel(snapshot, lead) || absentRepoLabel(tr, elsewhere)}
          </div>
        </div>
        {/*
          The refresh is offered for every task, including one whose checkout is
          on another machine: the read is made there, by that machine, and this
          button is what asks it to. A machine that cannot be reached answers
          with its own reason, which lands under the card.
        */}
        <Button
          variant="secondary"
          onClick={() => void onRefresh()}
          disabled={busy}
          aria-label={tr("pr.refresh")}
          className="flex-none gap-1.5 rounded-md px-2 py-1 text-body font-normal text-kin-text"
          title={tr("pr.refreshHint")}
        >
          {busy ? <IconSpinner size={13} strokeWidth={2} /> : <IconRefresh size={13} />}
          <span className="hidden sm:inline">{tr("pr.refresh")}</span>
        </Button>
        {onClose && !embedded && (
          <Button
            variant="quiet"
            onClick={onClose}
            className="group min-w-[44px] flex-none rounded-md p-1.5 sm:min-w-0"
            aria-label={tr("pr.close")}
            title={tr("pr.close")}
          >
            <span className="text-kin-muted transition-colors group-hover:text-kin-text">
              <IconX size={14} />
            </span>
          </Button>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto kin-scroll px-3 py-3">
        <div className="mx-auto max-w-conversation space-y-2">
          {snapshot?.notice && (
            <p className="flex items-start gap-1.5 text-caption text-kin-muted">
              <IconAlert size={12} className="mt-0.5 flex-none" />
              <span>{snapshot.notice}</span>
            </p>
          )}

          {/*
            A failed read keeps its own line and leaves the card standing. The
            card is the last thing that was true, and replacing it with an error
            would lose the number and link the user opened this panel to find.
          */}
          {error && (
            <p className="flex items-start gap-1.5 text-body text-kin-red-ink">
              <IconAlert size={13} className="mt-0.5 flex-none" />
              <span>{error}</span>
            </p>
          )}

          {!snapshot ? (
            loading ? (
              <Loading />
            ) : null
          ) : !lead ? (
            busy ? (
              <Checking />
            ) : (
              <p className="text-body text-kin-muted">{unobservedLabel(tr)}</p>
            )
          ) : (
            <ObservationCard lead={lead} busy={busy} />
          )}

          {others.length > 0 && (
            <div className="pt-1">
              <div className="mb-1 text-caption font-medium text-kin-muted">
                {tr("pr.earlierBranches")}
              </div>
              <ul className="space-y-1">
                {others.map((o) => (
                  <li
                    key={`${o.repo}/${o.head_branch}`}
                    className="flex items-center gap-2 text-body"
                  >
                    <span className="flex-none text-kin-muted">#{o.number}</span>
                    <span className="min-w-0 flex-1 truncate font-mono text-caption text-kin-muted">
                      {o.head_branch}
                    </span>
                    {o.url && (
                      <a
                        href={o.url}
                        target="_blank"
                        rel="noreferrer"
                        className="flex min-h-11 min-w-[44px] flex-none items-center gap-1 text-kin-blue-ink hover:underline sm:min-h-0 sm:min-w-0"
                      >
                        <IconExternal size={12} />
                      </a>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>
    </>
  );

  if (embedded) return <div className="h-full min-h-0 flex flex-col">{body}</div>;

  return (
    <PanelSurface label={tr("pr.title")} className="flex flex-col" shape="column">
      {body}
    </PanelSurface>
  );
}

function Checking() {
  const tr = useT();
  return (
    <p className="flex items-start gap-1.5 text-body text-kin-muted">
      <IconSpinner size={13} className="mt-0.5 flex-none" />
      <span>{tr("pr.checking")}</span>
    </p>
  );
}

function Loading() {
  const tr = useT();
  return (
    <div className="flex items-center gap-2 text-strong text-kin-muted">
      <IconSpinner size={14} strokeWidth={2} />
      {tr("pr.loading")}
    </div>
  );
}

/** How many reviews the card lists before folding the rest into one line. */
const REVIEWS_SHOWN = 5;

function Reviews({ reviews }: { reviews: Review[] | null }) {
  const tr = useT();
  if (reviews === null) {
    return <p className="mt-2 text-caption text-kin-muted">{tr("pr.reviewsNeverRead")}</p>;
  }
  if (reviews.length === 0) {
    return <p className="mt-2 text-caption text-kin-muted">{tr("pr.reviewsNone")}</p>;
  }
  const shown = reviews.slice(-REVIEWS_SHOWN);
  return (
    <ul className="mt-2 divide-y divide-[var(--kin-hairline)] border-t border-[var(--kin-hairline)] text-caption">
      {reviews.length > shown.length && (
        <li className="py-1.5 text-kin-muted">
          {tr("pr.reviewsMore", { more: String(reviews.length - shown.length) })}
        </li>
      )}
      {shown.map((review, index) => (
        <li key={`${review.author}-${index}`} className="py-1.5">
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-medium text-kin-text">{review.author}</span>
            {review.state && (
              <span className="text-kin-muted">{reviewStateLabel(tr, review.state)}</span>
            )}
          </div>
          {review.body && (
            <p className="mt-0.5 line-clamp-3 text-kin-muted" title={review.body}>
              {review.body}
            </p>
          )}
        </li>
      ))}
    </ul>
  );
}

function ObservationCard({ lead, busy }: { lead: PullRequestObservation; busy: boolean }) {
  const tr = useT();
  const ci = parseCISummary(lead.ci_summary);

  return (
    <div className="rounded-lg border border-[var(--kin-hairline)] bg-[var(--kin-fill)] px-3 py-2.5">
      {lead.observed_at === undefined ? (
        busy ? (
          <Checking />
        ) : (
          <p className="text-body text-kin-muted">{tr("pr.neverChecked")}</p>
        )
      ) : lead.number === undefined ? (
        <p className="text-body text-kin-muted">{tr("pr.none")}</p>
      ) : (
        <>
          <div className="flex items-start gap-2">
            <IconPullRequest size={14} className={`mt-0.5 flex-none ${stateColor(lead.state)}`} />
            <div className="min-w-0 flex-1">
              <a
                href={lead.url}
                target="_blank"
                rel="noreferrer"
                className="flex items-start gap-1 text-strong font-medium text-kin-text hover:underline"
                title={lead.title}
              >
                {/* Two lines on a phone rather than one ellipsised line; the
                    icon sits beside the text so the clamp never pushes it onto
                    a line of its own. */}
                <span className="line-clamp-2 min-w-0">
                  <span className="text-kin-muted">#{lead.number}</span>{" "}
                  {lead.title || tr("pr.untitled")}
                </span>
                <IconExternal size={11} className="mt-1 flex-none" />
              </a>
              <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-caption text-kin-muted">
                <span>{stateLabel(tr, lead)}</span>
                {lead.base_branch && lead.head_branch && (
                  <span className="flex min-w-0 max-w-full items-baseline gap-1 font-mono">
                    <span className="truncate">{lead.head_branch}</span>
                    <span className="flex-none">→ {lead.base_branch}</span>
                  </span>
                )}
              </div>
            </div>
          </div>

          {lead.ci_state && lead.ci_state !== "none" && (
            <div className="mt-2 flex items-start gap-1.5 text-caption">
              {lead.ci_state === "success" ? (
                <IconCheck size={12} className="mt-0.5 flex-none text-kin-green-ink" />
              ) : lead.ci_state === "failure" ? (
                <IconAlert size={12} className="mt-0.5 flex-none text-kin-red-ink" />
              ) : (
                <IconSpinner size={12} className="mt-0.5 flex-none" />
              )}
              <span className={lead.ci_state === "failure" ? "text-kin-red-ink" : "text-kin-muted"}>
                {ciLabel(tr, lead.ci_state, ci)}
              </span>
            </div>
          )}

          <Reviews reviews={parseReviews(lead.reviews)} />
        </>
      )}

      {/* The age and the last failure, which are what make the card above
          trustworthy rather than merely present. */}
      <div className="mt-2 border-t border-[var(--kin-hairline)] pt-1.5 text-caption text-kin-muted">
        {lead.observed_at !== undefined ? (
          <span>
            {tr("pr.lastSeen", {
              when: formatRelativeTime(lead.observed_at),
            })}
          </span>
        ) : null}
        {lead.last_error ? (
          <div className="mt-0.5 text-kin-red-ink">
            {tr("pr.lastAttemptFailed", { reason: lead.last_error })}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function stateColor(state: string | undefined): string {
  switch (state) {
    case "merged":
      return "text-kin-blue-ink";
    case "closed":
      return "text-kin-muted";
    default:
      return "text-kin-green-ink";
  }
}
