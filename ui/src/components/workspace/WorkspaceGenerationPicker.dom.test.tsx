// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { WorkspaceGeneration } from "../../api/client";
import { DEFAULT_LOCALE, setLocale } from "../../i18n";
import { overlayOwnsKeyboard } from "../../lib/overlayOwnsKeyboard";
import WorkspaceGenerationPicker from "./WorkspaceGenerationPicker";
import pickerSource from "./WorkspaceGenerationPicker.tsx?raw";

const gen = (over: Partial<WorkspaceGeneration> = {}): WorkspaceGeneration => ({
  id: "g2",
  task_id: "task-1",
  generation: 2,
  state: "active",
  source_root: "/work",
  scope: "all",
  created_at: 1,
  updated_at: 2,
  ...over,
});
const trigger = () => screen.getByRole("button", { name: "Workspace 2" });

beforeEach(() => setLocale("en"));
afterEach(() => setLocale(DEFAULT_LOCALE));

describe("WorkspaceGenerationPicker", () => {
  it("uses shared Menu without hand-rolled controls and exposes checked/keyboard navigation", async () => {
    expect(pickerSource).toContain("<Menu");
    expect(pickerSource).not.toContain("<button");
    expect(pickerSource).not.toContain("z-50");
    expect(pickerSource).not.toContain('addEventListener("mousedown"');

    const user = userEvent.setup();
    const onChange = vi.fn();
    const { rerender } = render(
      <WorkspaceGenerationPicker generations={[gen({ id: "g1", generation: 1, state: "integrated" }), gen()]} loading={false} selectedId="g2" onChange={onChange} />,
    );

    const chip = trigger();
    expect(chip.className).toContain("kin-btn-secondary");
    expect(overlayOwnsKeyboard()).toBe(false);

    await user.click(chip);
    expect(overlayOwnsKeyboard()).toBe(true);
    expect(screen.getByRole("menu", { name: "Workspace 2" })).toBeTruthy();

    const checked = screen.getByRole("menuitemradio", { name: /Workspace 2\s*active/i });
    const source = screen.getByRole("menuitemradio", { name: /Current project\s*read-only/i });
    expect(checked.getAttribute("aria-checked")).toBe("true");
    expect(source.getAttribute("aria-checked")).toBe("false");
    await waitFor(() => expect(document.activeElement).toBe(checked));

    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(source);
    await user.keyboard("{End}");
    expect(document.activeElement).toBe(checked);
    await user.keyboard("{Home}");
    expect(document.activeElement).toBe(source);

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(overlayOwnsKeyboard()).toBe(false);
    expect(document.activeElement).toBe(chip);

    await user.click(chip);
    await user.click(screen.getByRole("menuitemradio", { name: /Workspace 2\s*active/i }));
    expect(onChange).toHaveBeenCalledWith("g2");
    expect(document.activeElement).toBe(chip);

    rerender(<WorkspaceGenerationPicker generations={[gen()]} loading={false} selectedId={null} onChange={onChange} />);
    await user.click(chip);
    const srcChecked = screen.getByRole("menuitemradio", { name: /Current project\s*read-only/i });
    expect(srcChecked.getAttribute("aria-checked")).toBe("true");
    await user.click(srcChecked);
    expect(onChange).toHaveBeenCalledWith(null);
  });
});
