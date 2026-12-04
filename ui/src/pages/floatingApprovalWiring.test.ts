import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const UI = fileURLToPath(new URL("../..", import.meta.url));

/** Comments are not code; a scan cannot tell a dead line from a live one. */
function source(rel: string): string {
  return readFileSync(join(UI, rel), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter((line) => !/^\s*\/\//.test(line))
    .join("\n");
}

const shell = source("src/components/layout/AppShell.tsx");
const dock = source("src/components/task/TaskComposerDock.tsx");
const draft = source("src/pages/NewChatPage.tsx");
const tray = source("src/pages/TrayPage.tsx");

describe("the floating approval's wiring", () => {
  it("asks for a measured offset only where a band exists", () => {
    expect(shell).toMatch(/expectsBottomChrome=\{measuredBottomBand\}/);
    const assignment = shell.match(/const measuredBottomBand =[\s\S]*?;\n/)?.[0] ?? "";
    expect(assignment).toBe("const measuredBottomBand = selectedTaskId !== null || draftActive;\n");
    expect(assignment).not.toBe("");
    expect(assignment).toMatch(/selectedTaskId !== null/);
    expect(assignment).toMatch(/draftActive/);
    expect(assignment).not.toMatch(/agent-sessions/);
    expect(assignment).not.toMatch(/artifacts|detailRoute/);
  });

  it("has no drawer left to paint over the card", () => {
    expect(shell).not.toMatch(/mobileOpen|MobileDock|useDrawerSwipe|kin-dock-pad/);
    expect(shell).toMatch(/raised=\{!wide && onPhoneTab\}/);
  });

  it("gives the phone tab roots a strip, never the decision card", () => {
    const floating = source("src/components/cards/FloatingApproval.tsx");
    expect(floating).toMatch(/const stripOnly = raised \|\| panelOpen \|\| covered;/);
    expect(floating).toMatch(/if \(hit !== covered\) setCovered\(hit\);/);
    expect(floating).toContain('"[data-kin-hit-row]"');
    expect(floating).toContain('"[data-kin-reading], [data-session-row], [data-kin-hit-row]"');
    expect(floating).toMatch(/if \(stripHit !== hidden\) setHidden\(stripHit\);/);
    expect(floating).toMatch(/if \(!currentId \|\| panelOpen\) return;/);
    expect(floating).not.toMatch(/if \(!currentId \|\| raised \|\| panelOpen\) return;/);
    expect(floating).toMatch(
      /if \(hidden && !panelOpen\) \{[\s\S]*?<ApprovalStatus className="sr-only">[\s\S]*?\n  \}/,
    );
    const labelAt = floating.indexOf("const stripLabel = [");
    const hiddenAt = floating.indexOf("if (hidden && !panelOpen)");
    expect(labelAt).toBeGreaterThan(-1);
    expect(labelAt).toBeLessThan(hiddenAt);
    const cardGuard = floating.indexOf("{!stripOnly && (");
    const cardAt = floating.indexOf("<ApprovalCard");
    expect(cardGuard).toBeGreaterThan(-1);
    expect(cardAt).toBeGreaterThan(cardGuard);
    const raisedAt = floating.indexOf("{stripOnly ? (");
    const elseAt = floating.indexOf(") : (", raisedAt);
    expect(raisedAt).toBeGreaterThan(-1);
    expect(elseAt).toBeGreaterThan(raisedAt);
    const strip = floating.slice(raisedAt, elseAt);
    expect(strip).toMatch(/onOpenTask\(current\.task_id\)/);
    expect(strip).toContain("aria-label={stripLabel}");
    expect(strip).toContain("min-h-11");
    // Its name carries the count, not only the visible `+N`.
    expect(floating).toMatch(/waiting > 0 \? tr\("approval\.moreWaiting"/);
    expect(cardAt).toBeGreaterThan(elseAt);
  });

  it("keeps the strip out of an open panel's own bottom controls", () => {
    const floating = source("src/components/cards/FloatingApproval.tsx");
    const surface = source("src/components/layout/PanelSurface.tsx");

    expect(floating).toMatch(/usePanelColumnOpen\(\)/);
    expect(floating).toContain("lg:right-[calc(380px+1.5rem)]");
    expect(surface).toMatch(/addPanel\(shape\)/);
    expect(surface).toMatch(/removePanel\(shape\)/);

    expect(floating).toMatch(/panelOpen && !\(panelColumn && window\.innerWidth >= 1024\)/);
    expect(floating).toContain("\"[role='complementary'] section[aria-label]\"");
  });

  it("answers through the one shared decision path", () => {
    expect(shell).toMatch(/useApprovalDecision\(\)/);
    expect(shell).toMatch(/busy=\{approvalDecision\.busy\}/);
    expect(shell).toMatch(/approvalDecision\.decide\(id, decision\)/);
    expect(shell).toMatch(/floatingApprovals\(pendingApprovals/);
    expect(tray).toMatch(/useApprovalDecision\(\)/);
    expect(tray).not.toMatch(/decideApproval/);
  });

  it("marks the band on every screen that pins one", () => {
    expect(draft).toMatch(/data-kin-bottom-chrome/);
  });

  it("marks the transcript's band only for the pane on screen", () => {
    expect(dock).toMatch(/data-kin-bottom-chrome=\{active \? "" : undefined\}/);
  });
});
