// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TaskUsage } from "../../api/client";
import { t } from "../../i18n";
import TaskUsageSummary from "./TaskUsageSummary";

const usage = (over: Partial<TaskUsage> = {}): TaskUsage => ({
  task_id: "task-1", tokens_in: 1234, tokens_out: 200, cost_usd: 0.02, request_count: 3,
  reasoning_output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0, cache_eligible_input_tokens: 0,
  cache_hit_rate: null, cache_coverage: null, cache_status: "unknown", model_subtotals: [], cost_source_subtotals: [], ...over,
});
const meter = () => screen.queryByRole("progressbar", { name: t("usage.context") });
const openStripDetails = () => fireEvent.click(screen.getByRole("button", { name: (n) => n.includes(t("usage.taskSummary")) }));

describe("TaskUsageSummary", () => {
  const originalMatchMedia = window.matchMedia;
  let back: ReturnType<typeof vi.spyOn>;
  beforeEach(() => { back = vi.spyOn(window.history, "back").mockImplementation(() => {}); });
  afterEach(() => { window.matchMedia = originalMatchMedia; back.mockRestore(); });

  it.each([
    ["known window", { context: { tokens: 1234, model: "gpt-5-codex" }, context_window: 200_000 }, "1", "1%", null],
    ["near full", { context: { tokens: 170_000, model: "gpt-5-codex" }, context_window: 200_000 }, "85", "usage.contextNearFull", "usage.contextFull"],
    ["overflow clamped", { context: { tokens: 210_000, model: "gpt-5-codex" }, context_window: 200_000 }, "100", "105%", "usage.contextNearFull"],
    ["room left", { context: { tokens: 20_000, model: "gpt-5-codex" }, context_window: 200_000 }, "10", null, "usage.contextNearFull"],
  ] as const)("renders context meter (%s)", (_label, patch, val, includesText, excludesText) => {
    const { container } = render(<TaskUsageSummary usage={usage(patch)} loading={false} variant="strip" />);
    openStripDetails();
    expect(meter()?.getAttribute("aria-valuenow")).toBe(val);
    if (includesText) expect(container.textContent).toContain(includesText.startsWith("usage.") ? t(includesText) : includesText);
    if (excludesText) expect(container.textContent).not.toContain(t(excludesText));
  });

  it("hides context meter when window or tokens are 0", () => {
    for (const patch of [{ context: { tokens: 1234, model: "unlisted" }, context_window: 0 }, { context: { tokens: 0, model: "gpt-5-codex" }, context_window: 200_000 }]) {
      const v = render(<TaskUsageSummary usage={usage(patch)} loading={false} variant="strip" />);
      openStripDetails();
      expect(meter()).toBeNull();
      v.unmount();
    }
  });

  it("renders Chinese strip vocabulary, facade buttons across strip/card/phone, single flex strip row, and named unit trigger", async () => {
    const user = userEvent.setup();
    render(<TaskUsageSummary usage={usage()} loading={false} variant="strip" />);
    expect(screen.getByText("对话用量摘要")).toBeTruthy();
    const title = screen.getByText(t("usage.taskSummary"));
    const row = title.parentElement as HTMLElement;
    expect(row.className).toEqual(expect.stringContaining("flex"));
    expect(row.children).toHaveLength(3);
    expect(row.lastElementChild?.textContent).toBe(t("usage.showDetails"));
    const stripBtn = screen.getByRole("button", { name: (n) => n.includes(t("usage.showDetails")) });
    expect(stripBtn.className).toContain("kin-btn");
    fireEvent.click(stripBtn);
    expect(document.getElementById(stripBtn.getAttribute("aria-controls")!)).toBeTruthy();

    cleanup();
    render(<TaskUsageSummary usage={usage({ context: { tokens: 1234, model: "gpt-5-codex" }, context_window: 200_000 })} loading={false} variant="card" />);
    const cardBtn = screen.getByRole("button", { name: t("usage.showDetails") });
    expect(cardBtn.className).toContain("kin-btn");
    fireEvent.click(cardBtn);
    expect(meter()).toBeTruthy();

    cleanup();
    render(<TaskUsageSummary usage={usage({ tokens_in: 49, tokens_out: 0, context: { tokens: 1234, model: "gpt-5-codex" }, context_window: 200_000 })} loading={false} variant="phone" />);
    const opener = screen.getByRole("button", { name: (n) => n.includes(t("usage.taskSummary")) });
    expect(opener.textContent).toContain("49");
    expect(opener.textContent).toContain(t("usage.tokens"));
    expect(opener.getAttribute("aria-label")).toBe(`${t("usage.taskSummary")}${t("common.labelSeparator")}49`);
    expect(opener.className).toContain("h-11");
    await user.click(opener);
    expect(await screen.findByRole("dialog", { name: t("usage.taskSummary") })).toBeTruthy();
    expect(meter()).toBeTruthy();
  });

  it.each([
    ["below 768", false, "justify-end", "rounded-t-2xl", true],
    ["tablet 820", true, "md:justify-center", "md:rounded-2xl", false],
  ] as const)("keeps usage sheet usable %s", async (_label, wide, layerCls, panelCls, expectsHiddenClassFalse) => {
    window.matchMedia = ((q: string) => ({
      matches: wide, media: q, onchange: null, addEventListener: vi.fn(), removeEventListener: vi.fn(), addListener: vi.fn(), removeListener: vi.fn(), dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
    render(<TaskUsageSummary usage={usage()} loading={false} variant="phone" />);
    const opener = screen.getByRole("button", { name: (n) => n.includes(t("usage.taskSummary")) });
    await userEvent.click(opener);
    const panel = await screen.findByRole("dialog", { name: t("usage.taskSummary") });
    const layer = document.querySelector("[data-kin-sheet]")!;
    expect(layer.className).toContain(layerCls);
    expect(panel.className).toContain(panelCls);
    expect(document.querySelector("[data-sheet-grip]")).toBeTruthy();
    if (!expectsHiddenClassFalse) expect(layer.className).not.toContain("md:hidden");
  });
});
