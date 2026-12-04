import { describe, expect, it } from "vitest";
import type { AgentInfo, MachineInfo } from "../api/client";
import {
  branchAnswerApplies,
  branchQuestion,
  canRunTasks,
  catalogFor,
  cwdAfterMachineChange,
  cwdOnMachine,
  cwdPickerMode,
  cwdSuggestions,
  defaultAgentOn,
  emptyFolderNotice,
  findMachine,
  folderPickable,
  isDirtyRefusal,
  machineLabelFor,
  machineList,
  machineRef,
  remoteMachine,
  repoAnswerFor,
  rootRowsVisible,
} from "./devices";

const agent = (over: Partial<AgentInfo> = {}): AgentInfo => ({
  id: "claude-code", name: "Claude Code", installed: true, available: true, default: false, model_list_source: "none", model_list_status: "unavailable", ...over,
});
const device = (over: Partial<MachineInfo> = {}): MachineInfo => ({
  id: "node-1",
  label: "studio",
  reachability: "online",
  agents: [{ id: "codex", installed: true, available: true, is_default: true }, { id: "grok", installed: true, available: false, reason: "not signed in" }],
  workspace_roots: ["/code/kin"],
  ...over,
});
const SELF = { id: "desk-1", name: "Work Mac" };
const defaultMachines = machineList([device()], SELF, []);

describe("machineList & lookup", () => {
  it("puts self first, excludes self from peers, drops revoked, sorts by reachability, and falls back to id", () => {
    const machines = machineList(
      [
        device({ id: "desk-1", label: "Work Mac" }),
        device({ id: "z-off", label: "zulu", reachability: "offline" }),
        device({ id: "a-on", label: "alpha", reachability: "online" }),
        device({ id: "b-gone", label: "revoked", revoked_at: 5 }),
        device({ id: "m-unknown", label: "", reachability: "unknown" }),
      ],
      SELF,
      [agent({ id: "kin", name: "Kin", default: true }), agent({ id: "codex", available: false })],
    );
    expect(machines.map((m) => m.id)).toEqual(["desk-1", "a-on", "m-unknown", "z-off"]);
    expect(machines[0]).toMatchObject({ id: "desk-1", label: "Work Mac", isSelf: true, online: true });
    expect(machines[0]!.agents.map((a) => [a.id, a.available, a.isDefault])).toEqual([["kin", true, true], ["codex", false, false]]);
    expect([machines[2]!.label, machines[3]!.online, machines[1]!.roots]).toEqual(["m-unknown", false, ["/code/kin"]]);
  });

  it("resolves labels, findMachine, and remoteMachine", () => {
    for (const [id, want] of [
      [undefined, { text: "", isSelf: true, known: true }],
      ["  ", { text: "", isSelf: true, known: true }],
      ["desk-1", { text: "Work Mac", isSelf: true, known: true }],
      ["node-1", { text: "studio", isSelf: false, known: true }],
      ["node-2", { text: "node-2", isSelf: false, known: false }],
    ] as const) {
      expect(machineLabelFor(defaultMachines, id)).toEqual(want);
    }
    expect(findMachine(defaultMachines, "node-1")?.label).toBe("studio");
    expect([findMachine(defaultMachines, undefined), findMachine(defaultMachines, "")]).toEqual([undefined, undefined]);
    expect(remoteMachine(defaultMachines, "node-1")).toEqual({ text: "studio", known: true });
    expect(remoteMachine(defaultMachines, "node-9")).toEqual({ text: "node-9", known: false });
    expect([remoteMachine(defaultMachines, "desk-1"), remoteMachine(defaultMachines, undefined), remoteMachine(defaultMachines, "")]).toEqual([null, null, null]);
  });
});

describe("machine directories, agents & catalog", () => {
  const [self, remote] = defaultMachines;
  const rootless = machineList([device({ workspace_roots: [] })], SELF, [])[1];

  it("computes cwdSuggestions, cwdAfterMachineChange, and cwdOnMachine", () => {
    expect(cwdSuggestions(self, ["/Users/me/code"])).toEqual(["/Users/me/code"]);
    expect(cwdSuggestions(remote, ["/Users/me/code"])).toEqual(["/code/kin"]);
    expect(cwdSuggestions(rootless, ["/Users/me/code"])).toEqual([]);
    expect(cwdSuggestions(undefined, ["/Users/me/code"])).toEqual(["/Users/me/code"]);

    expect(cwdAfterMachineChange("/code/kin", ["/code/kin"], ["/srv/app"])).toBe("/srv/app");
    expect(cwdAfterMachineChange("/tmp/scratch", ["/code/kin"], ["/srv/app"])).toBe("/tmp/scratch");
    expect(cwdAfterMachineChange("/code/kin", ["/code/kin"], [])).toBe("");
    expect(cwdAfterMachineChange("   ", [], ["/srv/app"])).toBe("/srv/app");

    for (const [cwd, m, want] of [
      ["/code/kin", remote, "/code/kin"], ["/code/kin/apps/web", remote, "/code/kin/apps/web"], ["/code/kin/", remote, "/code/kin/"],
      ["/Users/me/code", remote, "/code/kin"], ["/code/kin2", remote, "/code/kin"], ["  ", remote, "/code/kin"],
      ["/Users/me/code", self, "/Users/me/code"], ["/Users/me/code", undefined, "/Users/me/code"], ["/Users/me/code", rootless, "/Users/me/code"],
    ] as const) {
      expect(cwdOnMachine(cwd, m)).toBe(want);
    }
  });

  it("resolves defaultAgentOn, canRunTasks, and catalogFor", () => {
    expect(defaultAgentOn(remote)?.id).toBe("codex");
    const noDef = machineList([device({ agents: [{ id: "grok", installed: true, available: true }] })], SELF, [])[1];
    expect(defaultAgentOn(noDef)?.id).toBe("grok");
    const none = machineList([device({ agents: [{ id: "codex", installed: true, available: false }] })], SELF, [])[1];
    expect([defaultAgentOn(none), defaultAgentOn(undefined)]).toEqual([undefined, undefined]);

    const m = machineList([device({ id: "on" }), device({ id: "off", reachability: "offline" })], SELF, []);
    expect([canRunTasks(m[0]), canRunTasks(m[1]), canRunTasks(m[2]), canRunTasks(undefined)]).toEqual([true, true, false, false]);

    const local: AgentInfo[] = [agent({ id: "kin", name: "Kin", default: true })];
    expect(catalogFor(machineList([device()], SELF, local)[0], local)).toEqual(local);
    expect(catalogFor(undefined, [agent({ id: "claude-acp", available: false }), agent({ id: "claude-code", available: true })]).map((a) => a.id)).toEqual(["claude-code"]);
    expect(catalogFor(remote, local)).toMatchObject([
      { id: "codex", name: "Codex", available: true, default: true, family: "codex", transport: "native" },
      { id: "grok", name: "Grok", available: false, reason: "not signed in", family: "grok" },
    ]);

    const acp = machineList([device({ agents: [{ id: "claude-acp", name: "Claude Code (ACP)", family: "claude", transport: "acp", installed: true, available: true, is_default: true, models: ["sonnet", "opus"], permission_modes: ["default", "accept_edits"] }] })], SELF, [])[1];
    expect(catalogFor(acp, [])[0]).toMatchObject({
      id: "claude-acp", transport: "acp", models: [{ id: "sonnet", label: "sonnet" }, { id: "opus", label: "opus" }], model_list_source: "recommended", model_list_status: "available", permission_modes: ["default", "accept_edits"],
    });
  });
});

describe("picker, folder, branch, repo & conflict helpers", () => {
  it("handles cwdPickerMode, machineRef, folderPickable, rootRowsVisible, and emptyFolderNotice", () => {
    expect([cwdPickerMode(true, undefined), cwdPickerMode(true, ""), cwdPickerMode(true, "self"), cwdPickerMode(false, undefined), cwdPickerMode(true, "device-abc")]).toEqual([
      "native", "native", "native", "browse", "browse",
    ]);
    expect([machineRef(undefined), machineRef(""), machineRef("  "), machineRef("self"), machineRef("device-abc"), machineRef("device/../abc")]).toEqual([
      "self", "self", "self", "self", "device-abc", "device%2F..%2Fabc",
    ]);
    expect([
      folderPickable({ path: "/srv/app", loading: false, failed: false }),
      folderPickable({ path: "/srv/app", loading: true, failed: false }),
      folderPickable({ path: "/srv/app", loading: false, failed: true }),
      folderPickable({ path: "", loading: false, failed: false }),
      folderPickable({ path: "   ", loading: false, failed: false }),
    ]).toEqual([true, false, false, false, false]);

    expect([
      rootRowsVisible({ path: "", roots: ["/srv/app"], failed: false }),
      rootRowsVisible({ path: "/srv/app", roots: ["/srv/app", "/srv/other"], failed: false }),
      rootRowsVisible({ path: "/srv/app", roots: ["/srv/app"], failed: false }),
      rootRowsVisible({ path: "/gone", roots: ["/srv/app"], failed: true }),
      rootRowsVisible({ path: "", roots: [], failed: false }),
      rootRowsVisible({ path: "/srv/app", roots: [], failed: true }),
    ]).toEqual([true, true, false, true, false, false]);

    expect([
      emptyFolderNotice({ path: "", roots: ["/srv/app"], entries: [], failed: false }),
      emptyFolderNotice({ path: "", roots: [], entries: [], failed: false }),
      emptyFolderNotice({ path: "/srv/app", roots: ["/srv/app"], entries: [], failed: false }),
      emptyFolderNotice({ path: "/srv/app", roots: [], entries: ["src"], failed: false }),
      emptyFolderNotice({ path: "/gone", roots: [], entries: [], failed: true }),
    ]).toEqual([false, true, true, false, false]);
  });

  it("validates branchAnswerApplies, branchQuestion, repoAnswerFor, and isDirtyRefusal", () => {
    const here = { cwd: "/srv/app", device: undefined };
    expect(branchAnswerApplies({ ...here }, here)).toBe(true);
    expect(branchAnswerApplies({ cwd: "/srv/app", device: "node-1" }, here)).toBe(false);
    expect(branchAnswerApplies(here, { cwd: "/srv/app", device: "node-1" })).toBe(false);
    expect(branchAnswerApplies({ cwd: "/srv/other", device: undefined }, here)).toBe(false);
    expect(branchAnswerApplies(null, here)).toBe(false);
    expect(branchQuestion("  /srv/app ", undefined)).toBe(branchQuestion("/srv/app", ""));
    expect(branchQuestion("/srv/app\u0000node-1", undefined)).not.toBe(branchQuestion("/srv/app", "node-1"));

    const found = { clone_url: "git@github.example.com:acme/api.git" };
    expect(repoAnswerFor({ named: "acme/api", found }, "acme/api")).toEqual(found);
    expect([repoAnswerFor({ named: "acme/api", found }, "acme/web"), repoAnswerFor({ named: "acme/api", found }, "acme/apix"), repoAnswerFor(null, "acme/api")]).toEqual([null, null, null]);

    expect([undefined, "", "self"].map((d) => isDirtyRefusal(409, d))).toEqual([true, true, true]);
    expect(isDirtyRefusal(409, "desktop-abc")).toBe(false);
    for (const status of [400, 403, 500, 504]) expect([isDirtyRefusal(status, undefined), isDirtyRefusal(status, "desktop-abc")]).toEqual([false, false]);
  });
});
