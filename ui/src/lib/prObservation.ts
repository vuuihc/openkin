import type { PullRequestObservation } from "../api/client";

/** The translator, narrowed so these helpers can be tested without React. */
export type Translate = (
  key: string,
  params?: Record<string, string | number | undefined | null>,
) => string;

export type CISummary = {
  total: number;
  passed: number;
  failed: number;
  pending: number;
  failing: string[];
};

function parseJson(raw: string | undefined): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function parseCISummary(raw: string | undefined): CISummary | null {
  const value = parseJson(raw);
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const count = (key: string): number => {
    const n = record[key];
    return typeof n === "number" && Number.isFinite(n) && n >= 0 ? n : 0;
  };
  const failing = Array.isArray(record.failing)
    ? record.failing.filter((name): name is string => typeof name === "string")
    : [];
  return {
    total: count("total"),
    passed: count("passed"),
    failed: count("failed"),
    pending: count("pending"),
    failing,
  };
}

/** One review as the daemon cached it, oldest first. */
export type Review = { author: string; state: string; body: string };

export function parseReviews(raw: string | undefined): Review[] | null {
  const value = parseJson(raw);
  if (!Array.isArray(value)) return null;
  const reviews: Review[] = [];
  for (const entry of value) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) continue;
    const record = entry as Record<string, unknown>;
    // An entry with no author names nobody; there is nothing to show.
    if (typeof record.author !== "string" || !record.author) continue;
    reviews.push({
      author: record.author,
      state: typeof record.state === "string" ? record.state : "",
      body: typeof record.body === "string" ? record.body : "",
    });
  }
  return reviews;
}

const REVIEW_STATE_KEY: Record<string, string> = {
  APPROVED: "pr.reviewStateApproved",
  CHANGES_REQUESTED: "pr.reviewStateChangesRequested",
  COMMENTED: "pr.reviewStateCommented",
  DISMISSED: "pr.reviewStateDismissed",
  PENDING: "pr.reviewStatePending",
};

export function reviewStateLabel(tr: Translate, state: string): string {
  const key = REVIEW_STATE_KEY[state];
  return key ? tr(key) : state;
}

export function leadObservation(
  observations: PullRequestObservation[] | undefined,
  branch: string | undefined,
): PullRequestObservation | null {
  if (!observations || observations.length === 0) return null;
  if (branch) {
    const exact = observations.find((o) => o.head_branch === branch);
    if (exact) return exact;
  }
  let best: PullRequestObservation | null = null;
  for (const o of observations) {
    if (o.observed_at === undefined) continue;
    if (!best || (best.observed_at ?? 0) < o.observed_at) best = o;
  }
  return best ?? observations[0];
}

export function observedBranch(
  observations: PullRequestObservation[] | undefined,
  branch: string | undefined,
): PullRequestObservation | undefined {
  if (!observations || !branch) return undefined;
  return observations.find((o) => o.head_branch === branch);
}

export function otherPullRequests(
  observations: PullRequestObservation[] | undefined,
  lead: PullRequestObservation | null,
): PullRequestObservation[] {
  if (!observations) return [];
  return observations.filter((o) => o.number !== undefined && !sameRow(o, lead));
}

function sameRow(a: PullRequestObservation, b: PullRequestObservation | null): boolean {
  return !!b && a.repo === b.repo && a.head_branch === b.head_branch;
}

/** github.com/owner/name → owner/name. The host is the same for every row. */
export function shortRepo(canonical: string): string {
  const parts = canonical.split("/");
  return parts.length >= 3 ? parts.slice(1).join("/") : canonical;
}

export function headerLabel(
  snapshot: { repo?: string; branch?: string } | null,
  lead: PullRequestObservation | null,
): string {
  const repo = snapshot?.repo || lead?.repo || "";
  if (!repo) return "";
  const short = shortRepo(repo);
  const branch = snapshot?.branch || lead?.head_branch || "";
  return branch ? `${short} · ${branch}` : short;
}

/** The machine a task runs on, when that is not the machine showing the page. */
export type Elsewhere = { text: string; known: boolean } | null;

export function absentRepoLabel(tr: Translate, elsewhere: Elsewhere): string {
  if (!elsewhere) return tr("pr.noRepo");
  return elsewhere.known
    ? tr("pr.repoElsewhere", { name: elsewhere.text })
    : tr("pr.repoElsewhereUnknown", { name: elsewhere.text });
}

export function unobservedLabel(tr: Translate): string {
  return tr("pr.notChecked");
}

export function shouldAskForRead(
  snapshot: {
    branch?: string;
    observations?: PullRequestObservation[];
  } | null,
  elsewhere: Elsewhere,
): boolean {
  if (!snapshot) return false;
  if (snapshot.branch) return !observedBranch(snapshot.observations, snapshot.branch);
  return elsewhere !== null;
}

const PR_STATE_KEY: Record<string, string> = {
  merged: "pr.stateMerged",
  closed: "pr.stateClosed",
};

/** How the pull request reads: draft first, because it is the actionable part. */
export function stateLabel(
  tr: Translate,
  lead: Pick<PullRequestObservation, "is_draft" | "state">,
): string {
  if (lead.is_draft) return tr("pr.stateDraft");
  return tr(PR_STATE_KEY[lead.state ?? ""] ?? "pr.stateOpen");
}

export function ciLabel(tr: Translate, state: string, ci: CISummary | null): string {
  const total = ci?.total ?? 0;
  if (state === "success") {
    return total > 0 ? tr("pr.ciSuccess", { total: String(total) }) : tr("pr.ciSuccessPlain");
  }
  if (total === 0) {
    return state === "failure" ? tr("pr.ciFailure") : tr("pr.ciPending");
  }
  const counts = { total: String(total) };
  if (state === "failure") {
    return ci!.failing.length > 0
      ? tr("pr.ciFailureNamed", {
          ...counts,
          failed: String(ci!.failed),
          names: ci!.failing.slice(0, 3).join(", "),
        })
      : tr("pr.ciFailureCount", { ...counts, failed: String(ci!.failed) });
  }
  return tr("pr.ciPendingCount", {
    ...counts,
    passed: String(ci!.passed),
  });
}
