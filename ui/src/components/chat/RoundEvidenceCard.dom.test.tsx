// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { TaskEvent } from "../../api/client";
import { t } from "../../i18n";
import { shortPath } from "../../lib/paths";
import type { RoundEvidence } from "../../lib/roundEvidence";
import RoundEvidenceCard from "./RoundEvidenceCard";

const PATH = "src/components/parser.ts";
const evidence: RoundEvidence = {
  files: [{ path: PATH, action: "edit", tool: "edit", seq: 2, additions: 1, deletions: 1 }],
  totalFiles: 1,
  additions: 1,
  deletions: 1,
  hasStats: true,
  events: [
    {
      task_id: "task-evidence",
      event_epoch: 0,
      seq: 2,
      ts: 2,
      type: "tool_use",
      payload: { speaker: "kin", name: "edit", input: { path: PATH, old_string: "const a = 1;", new_string: "const a = 2;" } },
    } as TaskEvent,
  ],
  source: "tools",
};

const disclosures = (c: HTMLElement) => Array.from(c.querySelectorAll<HTMLButtonElement>("button[aria-expanded]"));

describe("RoundEvidenceCard", () => {
  it("starts open with scope sentence, folds/unfolds file list and diff preview, and opens workspace paths", () => {
    const onOpenPath = vi.fn();
    const { container } = render(<RoundEvidenceCard evidence={evidence} onOpenPath={onOpenPath} />);
    const [header, fileRow] = disclosures(container);

    expect(header.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(shortPath(PATH, 40))).toBeTruthy();
    expect(screen.getByText(t("chat.evidence.scope"))).toBeTruthy();

    fireEvent.click(header);
    expect(header.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText(shortPath(PATH, 40))).toBeNull();
    expect(screen.getByText(t("chat.evidence.scope"))).toBeTruthy();

    fireEvent.click(header);
    expect(fileRow.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(disclosures(container)[1]);
    expect(disclosures(container)[1].getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText("const a = 2;")).toBeTruthy();

    const openFile = screen.getByRole("button", { name: `${t("workspace.openFile")} · ${shortPath(PATH, 48)}` });
    expect(openFile.getAttribute("title")).toBe(PATH);
    fireEvent.click(openFile);
    expect(onOpenPath).toHaveBeenCalledWith(PATH);

    fireEvent.click(disclosures(container)[1]);
    expect(screen.queryByText("const a = 2;")).toBeNull();
  });

  it("renders outside paths as static markers rather than controls", () => {
    const inside = "/work/a.ts";
    const outside = "/elsewhere/b.ts";
    const onOpenPath = vi.fn();
    const { container } = render(
      <RoundEvidenceCard
        evidence={{
          files: [
            { path: inside, action: "edit", tool: "edit", seq: 2, additions: 1, deletions: 1 },
            { path: outside, action: "edit", tool: "edit", seq: 3, additions: 2, deletions: 1 },
          ],
          totalFiles: 2,
          additions: 3,
          deletions: 2,
          hasStats: true,
          events: [],
          source: "tools",
        }}
        onOpenPath={onOpenPath}
        canOpenPath={(p) => p.startsWith("/work/")}
      />,
    );

    const rows = disclosures(container).slice(1);
    fireEvent.click(rows[0]);
    const open = screen.getByRole("button", { name: new RegExp(t("workspace.openFile")) });
    expect(open.getAttribute("title")).toBe(inside);
    fireEvent.click(open);
    expect(onOpenPath).toHaveBeenCalledWith(inside);

    fireEvent.click(rows[1]);
    expect(screen.queryByRole("button", { name: `${t("workspace.openFile")} · ${shortPath(outside, 48)}` })).toBeNull();
    const marker = screen.getByText(t("workspace.outsideWorkspace"));
    expect(marker.tagName).not.toBe("BUTTON");
    expect(marker.closest('button, [role="button"]')).toBeNull();
    expect(marker.getAttribute("title")).toBe(outside);
    expect(screen.getByText(shortPath(outside, 40))).toBeTruthy();
  });
});
