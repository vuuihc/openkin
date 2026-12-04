// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { t } from "../../i18n";
import SessionTabs, { type SessionTab } from "./SessionTabs";

Element.prototype.scrollIntoView = vi.fn();

const tabs: SessionTab[] = [
  { id: "a", label: "First" },
  { id: "b", label: "Second", mark: "waiting" },
  { id: "c", label: "Third", mark: "unread" },
  { id: "d", label: "Fourth", mark: "failed" },
];

describe("SessionTabs", () => {
  it("announces state in tab names, colors state dots, keeps tab clickable, and keeps close button", () => {
    const onSelect = vi.fn();
    render(<SessionTabs tabs={tabs} activeId="a" onSelect={onSelect} onClose={vi.fn()} onMove={vi.fn()} />);

    expect(screen.getByRole("tab", { name: "First" }).querySelector('[aria-hidden="true"]')).toBeNull();
    for (const [label, stateKey, colorClass] of [
      ["Second", "switcher.waiting", "bg-kin-orange"],
      ["Third", "switcher.unread", "bg-kin-green"],
      ["Fourth", "switcher.failed", "bg-kin-red"],
    ] as const) {
      const tab = screen.getByRole("tab", { name: t("tabs.withState", { name: label, state: t(stateKey) }) });
      const dot = tab.querySelector('[aria-hidden="true"]') as HTMLElement;
      expect(dot.className).toContain(colorClass);
      if (label === "Second") {
        fireEvent.click(dot);
        expect(onSelect).toHaveBeenCalledWith("b");
      }
    }
    expect(screen.getByRole("button", { name: t("tabs.close", { name: "Second" }) })).toBeTruthy();
  });
});
