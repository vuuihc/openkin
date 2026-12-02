import { jest } from "@jest/globals";
import type { Task } from "../../../ui/src/api/contract";
import type { Session } from "../auth/tokenStore";
import type { StartDevice } from "./startModel";

/** KIN-START-002 fixtures: one online laptop with one project and one agent. */
export const ORIGIN = "https://kin.example.com";
export const TOKEN = ["fixture", "bearer"].join("-");

export const AGENTS: StartDevice["agents"] = [
  {
    id: "claude",
    label: "Claude Code",
    models: ["opus", "sonnet"],
    defaultModel: "opus",
    permissionModes: ["default", "accept_edits"],
    defaultPermission: "default",
  },
];

export function devices(online = true): StartDevice[] {
  return [
    {
      id: "dev-a",
      label: "Laptop",
      online,
      projects: [{ key: "/work/alpha", label: "Alpha", cwd: "/work/alpha" }],
      agents: AGENTS,
    },
    {
      id: "dev-b",
      label: "Studio",
      online,
      projects: [{ key: "/work/beta", label: "Beta", cwd: "/work/beta" }],
      agents: AGENTS,
    },
  ];
}

/** KIN-START-003: a second agent with its own models and default permission. */
export const CODEX: StartDevice["agents"][number] = {
  id: "codex",
  label: "Codex",
  models: ["gpt-6.1-sol"],
  defaultModel: "gpt-6.1-sol",
  permissionModes: ["yolo"],
  defaultPermission: "yolo",
};

/**
 * KIN-START-003 fixtures: an offline device listed first, two online devices
 * with different defaults, one device with no projects and one with no agent.
 */
export function sheetDevices(): StartDevice[] {
  return [
    {
      id: "dev-c",
      label: "Old tower",
      online: false,
      projects: [{ key: "/work/gamma", label: "Gamma", cwd: "/work/gamma" }],
      agents: AGENTS,
    },
    {
      id: "dev-a",
      label: "Laptop",
      online: true,
      projects: [
        { key: "/work/alpha", label: "Alpha", cwd: "/work/alpha" },
        { key: "/work/reports", label: "Reports", cwd: "/work/reports" },
      ],
      agents: [...AGENTS, CODEX],
    },
    {
      id: "dev-b",
      label: "Studio",
      online: true,
      projects: [{ key: "/work/beta", label: "Beta", cwd: "/work/beta" }],
      agents: [CODEX],
    },
    {
      id: "dev-d",
      label: "Tablet",
      online: true,
      projects: [],
      agents: AGENTS,
    },
    {
      id: "dev-e",
      label: "Empty node",
      online: true,
      projects: [{ key: "/work/epsilon", label: "Epsilon", cwd: "/work/epsilon" }],
      agents: [],
    },
  ];
}

export function storedSession(): Promise<Session | null> {
  return Promise.resolve({ kind: "node", origin: ORIGIN, token: TOKEN });
}

export function task(): Task {
  return {
    id: "task-1",
    title: "Report",
    agent: "claude",
    cwd: "/work/alpha",
    prompt: "hello",
    model: "opus",
    status: "running",
    tokens_in: 0,
    tokens_out: 0,
    created_at: 1000,
    started_at: 1000,
    finished_at: 0,
    executing_device_id: "dev-a",
    event_epoch: 0,
  };
}

export type Call = { url: string; init?: RequestInit };

/** A recording fetch that answers every call with one fixed reply. */
export function answeringFetch(status = 201) {
  const calls: Call[] = [];
  const impl = jest.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () =>
        status >= 200 && status < 300 ? task() : { code: "create_failed" },
    } as unknown as Response;
  }) as unknown as typeof fetch;
  return { impl, calls };
}
