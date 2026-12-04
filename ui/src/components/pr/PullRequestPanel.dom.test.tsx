// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createTaskBranch,
  getTaskPullRequest,
  publishTaskPullRequest,
  refreshTaskPullRequest,
  type PublishReport,
  type PullRequestObservation,
  type TaskPullRequestSnapshot,
} from "../../api/client";
import { t } from "../../i18n";
import PublishPanel from "./PublishPanel";
import PullRequestPanel from "./PullRequestPanel";

vi.mock("../../api/client", () => ({
  ApiError: class ApiError extends Error {
    status: number;
    body?: unknown;
    constructor(status: number, message: string, body?: unknown) { super(message); this.status = status; this.body = body; }
  },
  getTaskPullRequest: vi.fn(),
  refreshTaskPullRequest: vi.fn(),
  publishTaskPullRequest: vi.fn(),
  createTaskBranch: vi.fn(),
}));

const mocked = {
  getTaskPullRequest: vi.mocked(getTaskPullRequest),
  refreshTaskPullRequest: vi.mocked(refreshTaskPullRequest),
  publishTaskPullRequest: vi.mocked(publishTaskPullRequest),
  createTaskBranch: vi.mocked(createTaskBranch),
};

const branch = "kin/task/task-1/g1";
const PR_NUMBER = "#123";
const obs = (over: Partial<PullRequestObservation> = {}): PullRequestObservation => ({
  repo: "github.com/example/kin", head_branch: branch, task_id: "task-1", number: 123, url: "https://github.com/example/kin/pull/123",
  title: "Restore the pull request panel", state: "open", base_branch: "main", ci_state: "success",
  ci_summary: JSON.stringify({ total: 3, passed: 3, failed: 0, pending: 0, failing: [] }), observed_at: Date.now() - 60_000, attempted_at: Date.now() - 60_000, ...over,
});
const snap = (over: Partial<TaskPullRequestSnapshot> = {}): TaskPullRequestSnapshot => ({
  repo: "github.com/example/kin", branch, gh: { available: true }, observations: [obs()], ...over,
});

afterEach(() => vi.clearAllMocks());

describe("PullRequestPanel", () => {
  it("renders PR status, CI checks, failing check names, truncated branches, review states/caps, and touch close button", async () => {
    const manyReviews = Array.from({ length: 6 }, (_, i) => ({
      author: `author-${i + 1}`,
      state: i === 5 ? "APPROVED" : i === 4 ? "CHANGES_REQUESTED" : "COMMENTED",
      body: `note ${i + 1}`,
    }));
    mocked.getTaskPullRequest.mockResolvedValue(snap({
      observations: [obs({
        ci_state: "failure",
        ci_summary: JSON.stringify({ total: 2, passed: 0, failed: 2, pending: 0, failing: ["lint", "unit"] }),
        reviews: JSON.stringify(manyReviews),
      })],
    }));
    const { unmount } = render(<PullRequestPanel taskId="task-1" onClose={vi.fn()} />);
    expect(await screen.findByText(PR_NUMBER)).toBeTruthy();
    expect(mocked.refreshTaskPullRequest).not.toHaveBeenCalled();
    expect(screen.getByRole("link").getAttribute("href")).toBe("https://github.com/example/kin/pull/123");
    expect(screen.getByRole("link").querySelector(".line-clamp-2")?.textContent).toContain("Restore the pull request panel");
    expect(screen.getByText(branch).className).toContain("truncate");
    expect(screen.getByText("→ main").className).toContain("flex-none");
    expect(screen.getByText(t("pr.stateOpen"))).toBeTruthy();
    expect(screen.getByText(t("pr.ciFailureNamed", { total: "2", failed: "2", names: "lint, unit" }))).toBeTruthy();
    expect(screen.getByText("author-6")).toBeTruthy();
    expect(screen.queryByText("author-1")).toBeNull();
    expect(screen.getByText(t("pr.reviewStateApproved"))).toBeTruthy();
    expect(screen.getByText(t("pr.reviewStateChangesRequested"))).toBeTruthy();
    expect(screen.getByText(t("pr.reviewsMore", { more: "1" }))).toBeTruthy();
    expect(screen.getByRole("button", { name: t("pr.close") }).className.split(/\s+/)).toEqual(
      expect.arrayContaining(["min-h-11", "sm:min-h-0", "min-w-[44px]", "sm:min-w-0"]),
    );
    unmount();

    mocked.getTaskPullRequest.mockResolvedValue(snap({ observations: [obs({ reviews: "" })] }));
    const rUnset = render(<PullRequestPanel taskId="task-1" onClose={vi.fn()} embedded />);
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(screen.queryByRole("button", { name: t("pr.close") })).toBeNull();
    await screen.findByText(PR_NUMBER);
    expect(screen.getByText(t("pr.reviewsNeverRead"))).toBeTruthy();
    rUnset.unmount();

    mocked.getTaskPullRequest.mockResolvedValue(snap({ observations: [obs({ reviews: "[]" })] }));
    render(<PullRequestPanel taskId="task-1" onClose={vi.fn()} />);
    await screen.findByText(PR_NUMBER);
    expect(screen.getByText(t("pr.reviewsNone"))).toBeTruthy();
  });

  it("refreshes snapshot (auto once when empty, preserves last answer on fail), handles initial failure, and guards Escape", async () => {
    mocked.getTaskPullRequest.mockResolvedValue(snap({ observations: [] }));
    mocked.refreshTaskPullRequest.mockResolvedValueOnce(snap()).mockRejectedValueOnce(new Error("rate limited")).mockResolvedValueOnce(snap({ observations: [obs({ state: "merged" })] }));
    const onClose = vi.fn();
    const { rerender, unmount } = render(<PullRequestPanel taskId="task-1" onClose={onClose} active={false} />);
    await waitFor(() => expect(mocked.refreshTaskPullRequest).toHaveBeenCalledWith("task-1"));
    await screen.findByText(PR_NUMBER);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();

    rerender(<PullRequestPanel taskId="task-1" onClose={onClose} active />);
    fireEvent.keyDown(window, { key: "Escape", isComposing: true });
    const cancelled = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
    cancelled.preventDefault();
    window.dispatchEvent(cancelled);
    const dlg = document.createElement("div");
    dlg.setAttribute("role", "dialog");
    document.body.appendChild(dlg);
    fireEvent.keyDown(window, { key: "Escape" });
    dlg.remove();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: t("pr.refresh") }));
    expect(await screen.findByText("rate limited")).toBeTruthy();
    expect(screen.getByText(PR_NUMBER)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: t("pr.refresh") }));
    expect(await screen.findByText(t("pr.stateMerged"))).toBeTruthy();
    unmount();

    mocked.getTaskPullRequest.mockRejectedValue(new Error("GitHub is not reachable"));
    render(<PullRequestPanel taskId="task-1" onClose={vi.fn()} />);
    expect(await screen.findByText("GitHub is not reachable")).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
  });
});

describe("PublishPanel", () => {
  it("validates trimmed draft, submits PR, renders single blocked primary escape, and closes on Escape", async () => {
    const empty = render(<PublishPanel taskId="task-1" machine={{ text: "node-1", known: true }} repo="example/kin" branch={branch} draft={{ title: "   ", body: "" }} onClose={vi.fn()} />);
    expect((screen.getByRole("button", { name: t("publish.action") }) as HTMLButtonElement).disabled).toBe(true);
    empty.unmount();

    mocked.publishTaskPullRequest.mockResolvedValue({ blocked: "default_branch", branch: "main", pushed: false, reason: "on main" } as PublishReport);
    const onClose = vi.fn();
    const { container } = render(
      <PublishPanel taskId="task-1" machine={{ text: "node-1", known: true }} repo="example/kin" branch={branch} draft={{ title: "  Fix the thing  ", body: "What changed" }} onClose={onClose} />,
    );
    fireEvent.click(screen.getByRole("button", { name: t("publish.action") }));
    await waitFor(() => expect(mocked.publishTaskPullRequest).toHaveBeenCalledWith("task-1", { title: "Fix the thing", body: "What changed" }));
    expect((await screen.findByRole("button", { name: t("publish.escape") })).className).toContain("kin-btn-primary");
    expect(container.querySelectorAll(".kin-btn-primary")).toHaveLength(1);

    const close = screen.getByRole("button", { name: t("publish.close") });
    expect(close.querySelector("svg")?.parentElement?.className).toContain("group-hover:text-kin-text");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
