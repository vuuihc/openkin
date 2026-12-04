// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AgentInfo, LimitHit } from "../../api/client";
import { setLocale, t } from "../../i18n";
import LimitCard from "./LimitCard";

const fallback: AgentInfo = {
  id: "claude-code",
  name: "Claude Code",
  installed: true,
  available: true,
  default: false,
  model_list_source: "none",
  model_list_status: "unavailable",
};

const openHit: LimitHit = {
  status: "open",
  agent: "kin",
  message: "The provider returned a rate-limit / quota error.",
  reset_at: Math.floor(Date.now() / 1000) + 3600,
  window: "5h",
};

beforeEach(() => setLocale("en"));

const makeHandlers = () => ({
  onWait: vi.fn(),
  onContinue: vi.fn(),
  onSwitch: vi.fn(),
  onDismiss: vi.fn(),
});

const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;

describe("LimitCard", () => {
  it("wires actions, keeps one primary approve button per state, and disables siblings while busy", async () => {
    const user = userEvent.setup();
    const h = makeHandlers();
    const view = (hit: LimitHit, busy: string | null) => (
      <LimitCard hit={hit} hostAgentId="kin" agents={[fallback]} busy={busy} {...h} />
    );
    const { container, rerender } = render(view(openHit, null));

    expect(container.querySelectorAll(".kin-btn-approve")).toHaveLength(1);
    expect(button(t("limit.wait")).className).toContain("kin-btn-approve");

    await user.click(button(t("limit.wait")));
    await user.click(button(t("limit.continueNow")));
    await user.click(button(t("limit.switchTo", { agent: "Claude Code" })));
    await user.click(button(t("limit.dismiss")));
    expect(h.onWait).toHaveBeenCalledTimes(1);
    expect(h.onContinue).toHaveBeenCalledTimes(1);
    expect(h.onSwitch).toHaveBeenCalledWith("claude-code");
    expect(h.onDismiss).toHaveBeenCalledTimes(1);

    const actions = [
      ["wait", t("limit.wait")],
      ["continue", t("limit.continueNow")],
      ["switch:claude-code", t("limit.switchTo", { agent: "Claude Code" })],
      ["dismiss", t("limit.dismiss")],
    ] as const;
    for (const [busyKey, label] of actions) {
      rerender(view(openHit, busyKey));
      expect(button(t("limit.working")).disabled).toBe(true);
      for (const [, other] of actions) {
        if (other !== label) expect(button(other).disabled).toBe(true);
      }
    }

    rerender(view({ ...openHit, status: "waiting" }, null));
    expect(container.querySelectorAll(".kin-btn-approve")).toHaveLength(1);
    expect(button(t("limit.continueEarly")).className).toContain("kin-btn-approve");

    rerender(view({ ...openHit, status: "continued" }, null));
    expect(screen.getByText(t("limit.statusContinued"))).toBeTruthy();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });
});
