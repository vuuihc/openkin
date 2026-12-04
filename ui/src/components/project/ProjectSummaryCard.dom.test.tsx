// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import type { Project } from "../../api/client";
import { useLeaveGuard } from "../../hooks/useLeaveGuard";
import { DEFAULT_LOCALE, setLocale, t as tr } from "../../i18n";
import { resetLeaveGuard } from "../../lib/leaveGuard";
import ProjectSummaryCard from "./ProjectSummaryCard";

const guard = { allow: false };
function GuardedDraft() { useLeaveGuard(() => guard.allow, true); return null; }
function LocationProbe() { const l = useLocation(); return <div data-testid="location">{`${l.pathname}${l.search}`}</div>; }

const project: Project = { id: "p1", name: "Alpha", mode: "ship", status: "active", created_at: 0, updated_at: 0, last_active_at: 0 };

beforeEach(() => {
  setLocale("en");
  guard.allow = false;
  resetLeaveGuard();
});
afterEach(() => setLocale(DEFAULT_LOCALE));

describe("ProjectSummaryCard", () => {
  it("marks summary as reading content, preserves touch-floor classes, and honors leave guard before navigating", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <MemoryRouter>
        <GuardedDraft />
        <ProjectSummaryCard project={project} />
        <LocationProbe />
      </MemoryRouter>,
    );
    const link = screen.getByRole("link", { name: tr("newChat.openOnePager") });
    expect(container.querySelector("[data-kin-reading]")?.contains(link)).toBe(true);
    expect(link.getAttribute("href")).toBe("/sessions?project=p1");
    expect(link.className.split(/\s+/)).toEqual(expect.arrayContaining(["min-h-11", "sm:min-h-0", "touch-floor", "rounded-lg", "text-body"]));

    await user.click(link);
    expect(screen.getByTestId("location").textContent).toBe("/");

    guard.allow = true;
    await user.click(link);
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/sessions?project=p1"));
  });
});
