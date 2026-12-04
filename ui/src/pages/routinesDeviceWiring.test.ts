import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const UI = fileURLToPath(new URL("../..", import.meta.url));
const PAGE = readFileSync(join(UI, "src/pages/RoutinesPage.tsx"), "utf8");
// The form's directory control lives in the editor component now.
const EDITOR = readFileSync(join(UI, "src/components/routine/RoutineEditor.tsx"), "utf8");
const APP = readFileSync(join(UI, "src/App.tsx"), "utf8");

describe("the routines page and its machine", () => {
  it("does not resolve a machine from a list that failed to load", () => {
    expect(PAGE).toContain(
      "if (machinesLoading || machinesFailed || deviceTouched.current) return;",
    );
    expect(PAGE).toContain("setDeviceId(resolved);");
    expect(PAGE).toContain("writeRoutineDevice(resolved);");
  });

  it("does not fold live task updates into a page-local run feed", () => {
    expect(PAGE).not.toContain("subscribeWS(");
    expect(PAGE).not.toContain("foldRoutineRun");
  });

  it("opens on the device a notification named before the remembered one", () => {
    expect(PAGE).toContain('searchParams.get("device")?.trim() || readRoutineDevice()');
    expect(PAGE).toContain("const [searchParams, setSearchParams] = useSearchParams();");
  });

  it("drops a run-now answer that belongs to the machine the page left", () => {
    expect(PAGE).toMatch(
      /await runRoutineNow\(r\.id, view\.deviceId\);[\s\S]*?if \(!isCurrentView\(view\)\) return;/,
    );
  });

  it("sends the machine with every routine request", () => {
    expect(PAGE).toContain("listRoutines({ limit: 100, q: query, ...filters }, deviceId)");
    expect(PAGE).toContain("patchRoutine(r.id, { enabled: !r.enabled }, view.deviceId)");
    expect(PAGE).toContain("deleteRoutine(r.id, view.deviceId)");
    expect(PAGE).toContain("runRoutineNow(r.id, view.deviceId)");
    expect(EDITOR).toContain("device={deviceId || undefined}");
  });

  it("leaves the run feed, its mark-all and its reads to the one run list", () => {
    expect(PAGE).not.toContain("listRoutineRuns(");
    expect(PAGE).not.toContain("markAllRoutineRunsRead(");
    expect(PAGE).not.toContain("markRoutineRunRead(");
  });

  it("widens the retry instead of polling a sleeping machine forever", () => {
    expect(PAGE).toContain("retryDelay.current = Math.min(retryDelay.current * 2, 120_000);");
    expect(PAGE).toContain("retryDelay.current = 15_000;");
  });

  it("closes the form when the page changes machine", () => {
    // The form's cwd, agent, and model belong to the machine it was opened on.
    expect(PAGE).toContain("setShowCreate(false);");
    expect(PAGE).toContain('setCwd("");');
    expect(PAGE).toContain('setAgentId("");');
  });

  it("re-asks the badge when the page changes machine", () => {
    expect(PAGE).toContain("writeRoutineDevice(id);");
    expect(PAGE).toContain('window.dispatchEvent(new Event("kin:routine-unread-changed"));');
  });
});

describe("the sidebar badge and its machine", () => {
  it("counts the machine the routines page would open on", () => {
    expect(APP).toContain("routineDeviceForBadge(machines, readRoutineDevice(), loading, failed)");
    expect(APP).toContain("getRoutineUnreadCount(");
  });

  it("does not read the machine list before the gate is open", () => {
    expect(APP).toContain('enabled: auth.status === "ok"');
  });
});
