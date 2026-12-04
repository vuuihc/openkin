// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Approval } from "../../api/client";

const { cardRenders } = vi.hoisted(() => ({ cardRenders: vi.fn() }));

vi.mock("./ApprovalCard", () => ({
  default: ({ approval }: { approval: Approval }) => {
    cardRenders(approval.id);
    if (approval.id === "bad") throw new Error("payload");
    return <div>card {approval.id}</div>;
  },
}));

import FloatingApproval from "./FloatingApproval";

const approval = (id: string, createdAt: number): Approval => ({
  id,
  task_id: "task-1",
  kind: "tool",
  payload: {},
  decision: "pending",
  created_at: createdAt,
});

const base = {
  titleFor: () => "Fix the tests",
  busy: {},
  onDecide: () => {},
  onOpenTask: () => {},
  raised: false,
  screenKey: "/tasks/task-1",
  expectsBottomChrome: false,
};

describe("FloatingApproval containment", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    cardRenders.mockClear();
  });

  it("keeps the strip when the card throws and recovers on the next approval", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { rerender } = render(<FloatingApproval {...base} approvals={[approval("bad", 100)]} />);
    expect(screen.getByRole("button", { name: "Fix the tests" })).toBeTruthy();
    expect(screen.queryByText(/card bad/)).toBeNull();

    rerender(<FloatingApproval {...base} approvals={[approval("good", 200)]} />);
    expect(screen.getByText("card good")).toBeTruthy();
  });

  it("does not mount the card at all on a phone tab root", () => {
    render(<FloatingApproval {...base} raised approvals={[approval("bad", 100)]} />);
    expect(screen.getByRole("button", { name: /Fix the tests/ })).toBeTruthy();
    expect(cardRenders).not.toHaveBeenCalled();
  });
});
