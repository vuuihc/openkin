import { describe, expect, it } from "vitest";
import {
  firstFailedReason,
  firstFailedSource,
  importTargets,
  importTargetsFor,
  importToast,
  mergeAgentSessionImports,
} from "./agentSessionImport";
import type { Machine } from "./devices";

const tr = (path: string, params?: Record<string, string | number>) =>
  params ? `${path} ${JSON.stringify(params)}` : path;

const machine = (over: Partial<Machine>): Machine => ({
  id: "d-1",
  label: "machine",
  isSelf: false,
  online: true,
  roots: [],
  agents: [],
  ...over,
});

describe("mergeAgentSessionImports & error inspection", () => {
  it("combines counts/providers, preserves truncation flag, and omits clean errors", () => {
    const merged = mergeAgentSessionImports([
      { label: "This machine", result: { imported: 2, providers: { "claude-code": 2 } } },
      { label: "studio", result: { imported: 500, providers: { "claude-code": 1, codex: 2 }, truncated: true } },
    ]);
    expect(merged).toEqual({
      imported: 502,
      providers: { "claude-code": 3, codex: 2 },
      truncated: true,
      errors: undefined,
    });
    expect(mergeAgentSessionImports([]).errors).toBeUndefined();
    expect(mergeAgentSessionImports([{ label: "studio", result: { imported: 1, providers: {} } }]).truncated).toBe(false);
    expect(firstFailedSource(merged)).toBe("");
    expect(firstFailedReason(merged)).toBe("");
  });

  it("attributes provider and offline machine failures without dropping healthy results", () => {
    const offline = mergeAgentSessionImports([
      { label: "This machine", result: { imported: 4, providers: { "claude-code": 4 } } },
      { label: "studio", error: new Error("machine is offline") },
    ]);
    expect(offline.imported).toBe(4);
    expect(offline.errors).toEqual({ studio: "machine is offline" });
    expect(firstFailedSource(offline)).toBe("studio");
    expect(firstFailedReason(offline)).toBe("machine is offline");

    const perProvider = mergeAgentSessionImports([
      { label: "This machine", result: { imported: 0, providers: {}, errors: { codex: "here" } } },
      { label: "studio", result: { imported: 1, providers: {}, errors: { codex: "there" } } },
    ]);
    expect(perProvider.errors).toEqual({ "This machine: codex": "here", "studio: codex": "there" });
    expect(firstFailedSource(perProvider)).toBe("This machine: codex");
  });
});

describe("importTargets & importTargetsFor", () => {
  const paired = [machine({ id: "desktop-1", label: "studio", isSelf: true }), machine({ id: "d-2", label: "laptop", online: false })];

  it("targets self first then paired machines (including offline), or only self when provider-filtered", () => {
    expect(importTargets(paired, "This machine")).toEqual([
      { deviceId: "", label: "This machine" },
      { deviceId: "d-2", label: "laptop" },
    ]);
    expect(importTargets([], "This machine")).toEqual([{ deviceId: "", label: "This machine" }]);
    expect(importTargetsFor(["codex"], paired, "This machine")).toEqual([{ deviceId: "", label: "This machine" }]);
    expect(importTargetsFor(undefined, paired, "This machine")).toHaveLength(2);
    expect(importTargetsFor([], paired, "This machine")).toHaveLength(2);
    expect(importTargetsFor(["  "], paired, "This machine")).toHaveLength(2);
  });
});

describe("importToast", () => {
  it.each([
    [{ imported: 7, providers: {} }, "info", 'settings.localAgents.imported {"imported":7}'],
    [
      { imported: 3, providers: {}, errors: { studio: "machine is offline" } },
      "error",
      'settings.localAgents.importPartialSource {"imported":3,"source":"studio","reason":"machine is offline"}',
    ],
    [
      { imported: 3, providers: {}, errors: { studio: "machine is offline", "This machine: codex": "no catalog" } },
      "error",
      'settings.localAgents.importPartialSources {"imported":3,"errors":2,"source":"studio"}',
    ],
    [
      { imported: 2, providers: {}, errors: { codex: "" } },
      "error",
      'settings.localAgents.importPartialSources {"imported":2,"errors":1,"source":"codex"}',
    ],
    [
      { imported: 500, providers: {}, truncated: true },
      "info",
      'settings.localAgents.imported {"imported":500} settings.localAgents.importTruncated',
    ],
    [
      { imported: 500, providers: {}, truncated: true, errors: { studio: "machine is offline" } },
      "error",
      'settings.localAgents.importPartialSource {"imported":500,"source":"studio","reason":"machine is offline"} settings.localAgents.importTruncated',
    ],
  ] as Array<[Parameters<typeof importToast>[0], "info" | "error", string]>)("formats %o", (outcome, kind, message) => {
    expect(importToast(outcome, tr)).toEqual({ kind, message });
  });
});
