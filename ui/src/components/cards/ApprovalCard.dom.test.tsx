// @vitest-environment jsdom
import { useState, type ComponentProps } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import type { Approval } from "../../api/client";
import { decideApproval } from "../../api/client";
import { setLocale, t } from "../../i18n";
import { shortPath } from "../../lib/paths";
import { useApprovalDecision } from "../../hooks/useApprovalDecision";
import ApprovalCard from "./ApprovalCard";

vi.mock("../../api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/client")>();
  return { ...actual, decideApproval: vi.fn() };
});
vi.mock("../../api/liveResources", () => ({
  liveResources: { applyMessage: vi.fn(), refreshPending: vi.fn() },
}));
vi.mock("../../store/appStore", () => ({
  useAppStore: (select: (state: { pushToast: () => void }) => unknown) =>
    select({ pushToast: () => {} }),
}));

const pending: Approval = {
  id: "approval-1",
  task_id: "task-1",
  kind: "tool",
  payload: { tool: "Bash", input: { command: "rm -rf build" } },
  decision: "pending",
  created_at: 1_700_000_000_000,
};

const decided = (
  decision: Approval["decision"],
  decided_via?: string,
): Approval => ({ ...pending, decision, ...(decided_via ? { decided_via } : {}), decided_at: Date.now() });

function Harness() {
  const { busy, decide } = useApprovalDecision();
  const [approval, setApproval] = useState(pending);
  const answer = async (decision: "approved" | "denied") => {
    const updated = await decide(approval.id, decision);
    if (updated) setApproval(updated);
  };
  return (
    <ApprovalCard
      approval={approval}
      busy={busy[approval.id] ?? null}
      onApprove={() => void answer("approved")}
      onDeny={() => void answer("denied")}
    />
  );
}

function Where() {
  return <span data-testid="where">{useLocation().pathname}</span>;
}

const renderCard = (overrides: Partial<ComponentProps<typeof ApprovalCard>> = {}) =>
  render(
    <MemoryRouter>
      <ApprovalCard
        approval={pending}
        busy={null}
        onApprove={() => {}}
        onDeny={() => {}}
        {...overrides}
      />
    </MemoryRouter>,
  );

beforeEach(() => {
  setLocale("en");
  vi.mocked(decideApproval).mockReset();
});

describe("ApprovalCard", () => {
  it("turns into the decided status in place, focuses status, and preserves contrast", async () => {
    vi.mocked(decideApproval).mockResolvedValue(decided("approved", "web"));
    render(
      <MemoryRouter initialEntries={["/tasks/task-1"]}>
        <Harness />
        <Where />
      </MemoryRouter>,
    );

    await userEvent.click(screen.getByRole("button", { name: /Approve/ }));
    expect(await screen.findByText("Permission granted")).toBeTruthy();
    const status = screen.getByRole("status");
    expect(status.textContent).toContain("Decided online");
    expect(document.activeElement).toBe(status);
    expect(status.className).toContain("bg-[var(--kin-fill)]");
    const stampClasses = status.querySelector("span span")!.className.split(/\s+/);
    expect(stampClasses).toContain("text-kin-secondary");
    expect(stampClasses).not.toContain("text-kin-muted");
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByTestId("where").textContent).toBe("/tasks/task-1");
    expect(vi.mocked(decideApproval)).toHaveBeenCalledWith("approval-1", "approved");
  });

  it("disables both buttons while a decision is in flight, then updates", async () => {
    let resolve!: (a: Approval) => void;
    vi.mocked(decideApproval).mockReturnValue(new Promise((done) => { resolve = done; }));
    render(
      <MemoryRouter initialEntries={["/tasks/task-1"]}>
        <Harness />
      </MemoryRouter>,
    );

    await userEvent.click(screen.getByRole("button", { name: /Deny/ }));
    expect((screen.getByRole("button", { name: "Denying…" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: /Approve/ }) as HTMLButtonElement).disabled).toBe(true);

    await act(async () => resolve(decided("denied", "web")));
    await waitFor(() => expect(screen.getByText("Permission denied")).toBeTruthy());
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("does not steal focus when resolved externally or after a failed submission", async () => {
    vi.mocked(decideApproval).mockRejectedValue(new Error("offline"));
    function Probe({ approval }: { approval: Approval }) {
      const { busy, decide } = useApprovalDecision();
      return (
        <ApprovalCard
          approval={approval}
          busy={busy[approval.id] ?? null}
          onApprove={() => void decide(approval.id, "approved")}
          onDeny={() => {}}
        />
      );
    }
    const view = (a: Approval) => (
      <MemoryRouter>
        <input aria-label="follow-up" />
        <Probe approval={a} />
      </MemoryRouter>
    );
    const { rerender } = render(view(pending));
    await userEvent.click(screen.getByRole("button", { name: /Approve/ }));
    await waitFor(() =>
      expect((screen.getByRole("button", { name: /Approve/ }) as HTMLButtonElement).disabled).toBe(false),
    );
    const input = screen.getByLabelText("follow-up") as HTMLInputElement;
    input.focus();
    rerender(view(decided("approved", "web")));
    expect(screen.getByText("Permission granted")).toBeTruthy();
    expect(document.activeElement).toBe(input);
  });

  it.each([
    ["approved", undefined, "Permission granted", /^Decided/, "via"],
    ["expired", "timeout", "Permission request expired", "Decided by timeout", "Permission denied"],
    ["approved", "ios:node-7f3a", "Permission granted", "Decided on a paired phone", "node-7f3a"],
    ["denied", "interrupt", "Permission denied", "Denied when the run stopped", null],
  ] as const)("renders %s (%s) decision copy", (decision, via, heading, statusMatch, forbidden) => {
    renderCard({ approval: decided(decision, via) });
    expect(screen.getByText(heading)).toBeTruthy();
    const status = screen.getByRole("status").textContent ?? "";
    expect(status).toMatch(statusMatch);
    if (forbidden) expect(status).not.toContain(forbidden);
  });

  it("calls approve/deny facade buttons and reflects busy labels", async () => {
    const onApprove = vi.fn();
    const onDeny = vi.fn();
    const { rerender } = render(
      <MemoryRouter>
        <ApprovalCard approval={pending} busy={null} onApprove={onApprove} onDeny={onDeny} />
      </MemoryRouter>,
    );
    const approve = screen.getByRole("button", { name: "Approve" });
    const deny = screen.getByRole("button", { name: "Deny" });
    expect(approve.className).toContain("kin-btn-approve");
    expect(deny.className).toContain("kin-btn-deny");
    await userEvent.click(approve);
    await userEvent.click(deny);
    expect(onApprove).toHaveBeenCalledTimes(1);
    expect(onDeny).toHaveBeenCalledTimes(1);

    for (const [busy, activeName, otherName] of [
      ["approved", "Approving…", "Deny"],
      ["denied", "Denying…", "Approve"],
    ] as const) {
      rerender(
        <MemoryRouter>
          <ApprovalCard approval={pending} busy={busy} onApprove={onApprove} onDeny={onDeny} />
        </MemoryRouter>,
      );
      expect((screen.getByRole("button", { name: activeName }) as HTMLButtonElement).disabled).toBe(true);
      expect((screen.getByRole("button", { name: otherName }) as HTMLButtonElement).disabled).toBe(true);
    }
  });

  it("shows responsive A/D key hints only when showKeys is enabled", () => {
    const view = (showKeys: boolean) => (
      <MemoryRouter>
        <ApprovalCard approval={pending} showKeys={showKeys} busy={null} onApprove={() => {}} onDeny={() => {}} />
      </MemoryRouter>
    );
    const hint = (name: string, letter: string) =>
      Array.from(screen.getByRole("button", { name }).querySelectorAll("span")).find((s) => s.textContent === letter);
    const { rerender } = render(view(true));
    expect(hint("Approve", "A")?.className).toContain("sm:inline");
    expect(hint("Deny", "D")?.className).toContain("sm:inline");

    rerender(view(false));
    expect(hint("Approve", "A")).toBeUndefined();
    expect(hint("Deny", "D")).toBeUndefined();
  });

  it("renders workspace paths as clickable controls and outside paths as markers", async () => {
    const onOpenPath = vi.fn();
    const inside: Approval = { ...pending, payload: { tool: "write_file", input: { path: "/repo/src/app.tsx" } } };
    const { rerender } = renderCard({ approval: inside, onOpenPath });
    const pathBtn = screen.getByRole("button", { name: "/repo/src/app.tsx" });
    expect(pathBtn.className).toContain("kin-btn");
    await userEvent.click(pathBtn);
    expect(onOpenPath).toHaveBeenCalledWith("/repo/src/app.tsx");

    const outside = "/elsewhere/b.ts";
    rerender(
      <MemoryRouter>
        <ApprovalCard
          approval={{ ...pending, payload: { tool: "write_file", input: { path: outside } } }}
          busy={null}
          onApprove={() => {}}
          onDeny={() => {}}
          onOpenPath={onOpenPath}
          canOpenPath={() => false}
        />
      </MemoryRouter>,
    );
    expect(screen.queryByRole("button", { name: outside })).toBeNull();
    const marker = screen.getByText(t("workspace.outsideWorkspace"));
    expect(marker.tagName).not.toBe("BUTTON");
    expect(marker.getAttribute("title")).toBe(outside);
    expect(screen.getByText(shortPath(outside, 48))).toBeTruthy();
    expect(onOpenPath).toHaveBeenCalledTimes(1);
  });
});
