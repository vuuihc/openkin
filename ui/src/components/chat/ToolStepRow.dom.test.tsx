// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { t } from "../../i18n";
import { shortPath } from "../../lib/paths";
import ToolStepRow from "./ToolStepRow";
import type { ToolStep } from "./transcriptProjection";

const PATH = "src/components/parser.ts";
const step = (overrides: Partial<ToolStep> = {}): ToolStep => ({
  kind: "tool",
  key: "tool-s-2",
  speaker: "kin",
  name: "edit",
  summary: PATH,
  status: "done",
  input: { path: PATH, old_string: "const a = 1;", new_string: "const a = 2;" },
  output: "applied",
  ...overrides,
});

const toggle = (c: HTMLElement) => c.querySelector<HTMLButtonElement>("button[aria-expanded]")!;

describe("ToolStepRow", () => {
  it("toggles details when present, ignores empty steps, and shows duration only when finished", () => {
    const onToggle = vi.fn();
    const view = render(<ToolStepRow tool={step({ durationMs: 12_000 })} index={1} open={false} onToggle={onToggle} />);
    expect(toggle(view.container).getAttribute("aria-expanded")).toBe("false");
    expect(view.container.querySelector("[data-tool-duration]")?.textContent).toBe("12s");
    fireEvent.click(toggle(view.container));
    expect(onToggle).toHaveBeenCalledTimes(1);

    view.rerender(<ToolStepRow tool={step({ durationMs: 12_000 })} index={1} open onToggle={onToggle} />);
    expect(toggle(view.container).getAttribute("aria-expanded")).toBe("true");

    view.rerender(<ToolStepRow tool={step({ status: "running", durationMs: 12_000 })} index={1} open={false} onToggle={onToggle} />);
    expect(view.container.querySelector("[data-tool-duration]")).toBeNull();

    onToggle.mockClear();
    view.rerender(<ToolStepRow tool={step({ input: undefined, output: undefined })} index={2} open={false} onToggle={onToggle} />);
    fireEvent.click(toggle(view.container));
    expect(onToggle).not.toHaveBeenCalled();
  });

  it("opens workspace file chips and detail links without toggling, while marking outside paths non-interactive", () => {
    const inside = "/work/a.ts";
    const outside = "/elsewhere/b.ts";
    const onToggle = vi.fn();
    const onOpenPath = vi.fn();
    render(
      <>
        <ToolStepRow
          tool={step({ key: "tool-a", summary: inside, input: { path: inside } })}
          index={1}
          open
          onToggle={onToggle}
          onOpenPath={onOpenPath}
          canOpenPath={(p) => p.startsWith("/work/")}
        />
        <ToolStepRow
          tool={step({ key: "tool-b", summary: outside, input: { path: outside } })}
          index={2}
          open
          onToggle={onToggle}
          onOpenPath={onOpenPath}
          canOpenPath={(p) => p.startsWith("/work/")}
        />
      </>,
    );

    const chip = screen.getByRole("button", { name: shortPath(inside, 28) });
    const link = screen.getByRole("button", { name: `${t("workspace.openFile")} · ${shortPath(inside, 48)}` });
    expect(chip.getAttribute("title")).toBe(inside);
    expect(link.getAttribute("title")).toBe(inside);
    fireEvent.click(chip);
    fireEvent.click(link);
    expect(onOpenPath.mock.calls).toEqual([[inside], [inside]]);
    expect(onToggle).not.toHaveBeenCalled();

    expect(screen.queryByRole("button", { name: shortPath(outside, 28) })).toBeNull();
    expect(screen.queryByRole("button", { name: `${t("workspace.openFile")} · ${shortPath(outside, 48)}` })).toBeNull();
    const markers = screen.getAllByText(t("workspace.outsideWorkspace"));
    expect(markers).toHaveLength(2);
    for (const marker of markers) {
      expect(marker.tagName).not.toBe("BUTTON");
      expect(marker.closest('[role="button"]')).toBeNull();
      expect(marker.getAttribute("title")).toBe(outside);
    }
  });
});
