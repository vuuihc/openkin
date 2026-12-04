// @vitest-environment jsdom
import { useRef, useState } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { TerminalProfile, TerminalSession } from "../../api/client";
import { t } from "../../i18n";
import TerminalProfileMenu from "./TerminalProfileMenu";
import TerminalTabs from "./TerminalTabs";

const sessions: TerminalSession[] = [
  { id: "s1", profile_id: "p1", name: "bash", cwd: "/tmp/work", status: "running", created_at: 1 },
  { id: "s2", profile_id: "p1", name: "zsh", cwd: "/tmp/work", status: "running", created_at: 2 },
];
const profiles: TerminalProfile[] = [
  { id: "p1", name: "bash", executable: "/bin/bash", default: true },
  { id: "p2", name: "zsh", executable: "/bin/zsh", default: false },
];

describe("TerminalTabs", () => {
  it("renders facade tabs with roving focus, isolated close controls, and ArrowRight focus/selection", async () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    render(<TerminalTabs sessions={sessions} activeSessionId="s1" onSelectSession={onSelect} onCloseSession={onClose} />);
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((el) => el.getAttribute("aria-selected"))).toEqual(["true", "false"]);
    expect(tabs.map((el) => el.getAttribute("tabindex"))).toEqual(["0", "-1"]);
    for (const tab of tabs) {
      expect(tab.className).toContain("kin-btn");
      expect(tab.className).toContain("text-inherit!");
      expect(tab.className).toContain("min-h-0!");
    }

    const closes = screen.getAllByRole("button", { name: t("terminal.closeSession") });
    expect(closes[0]!.className).toContain("group");
    expect(closes[0]!.querySelector("svg")?.parentElement?.className).toContain("group-hover:text-kin-text");
    fireEvent.click(closes[0]!);
    expect(onClose).toHaveBeenCalledWith("s1");
    expect(onSelect).not.toHaveBeenCalled();

    tabs[0]!.focus();
    fireEvent.keyDown(tabs[0]!, { key: "ArrowRight" });
    expect(onSelect).toHaveBeenCalledWith("s2");
    await waitFor(() => expect(document.activeElement).toBe(tabs[1]));
  });
});

describe("TerminalProfileMenu", () => {
  function Host({ onClose, onSelectProfile, startOpen = false }: {
    onClose?: () => void; onSelectProfile?: (id: string) => void; startOpen?: boolean;
  }) {
    const [open, setOpen] = useState(startOpen);
    const ref = useRef<HTMLButtonElement>(null);
    return (
      <div>
        <button ref={ref} type="button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {t("terminal.chooseProfile")}
        </button>
        <TerminalProfileMenu
          profiles={profiles}
          open={open}
          onClose={() => { onClose?.(); setOpen(false); }}
          onSelectProfile={(id) => { onSelectProfile?.(id); setOpen(false); }}
          anchorRef={ref}
        />
      </div>
    );
  }

  it("renders closed, opens profile menu with default tag, selects by keyboard, and returns trigger focus on Escape", async () => {
    const onSelect = vi.fn();
    const { unmount } = render(<Host onSelectProfile={onSelect} />);
    expect(screen.queryByRole("menu")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: t("terminal.chooseProfile") }));
    await screen.findByRole("menu");
    const rows = screen.getAllByRole("menuitem");
    expect(rows[0]!.textContent).toContain("bash");
    expect(rows[0]!.textContent).toContain(t("terminal.defaultProfile"));
    await waitFor(() => expect(document.activeElement).toBe(rows[0]));
    await userEvent.keyboard("{ArrowDown}{Enter}");
    expect(onSelect).toHaveBeenCalledWith("p2");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    unmount();

    const onClose = vi.fn();
    render(<Host onClose={onClose} startOpen />);
    await screen.findByRole("menu");
    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: t("terminal.chooseProfile") })));
  });
});
