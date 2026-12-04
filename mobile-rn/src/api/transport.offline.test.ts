import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { apiFetch, NETWORK_PROBE_TIMEOUT_MS } from "./transport";

jest.mock("expo-network", () => ({
  getNetworkStateAsync: async () => ({ isConnected: false }),
}));

const ORIGIN = "https://kin.example.com";
const PATH = "/api/tasks";

function failingFetch(): typeof fetch {
  return jest.fn(async () => {
    throw new TypeError("Network request failed");
  }) as unknown as typeof fetch;
}

function repliedFetch(status: number): typeof fetch {
  return jest.fn(async () => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => ({}),
  })) as unknown as typeof fetch;
}

afterEach(() => {
  jest.useRealTimers();
});

describe("R-rn-offline-cause transport reasons", () => {
  it("R-rn-offline-cause: a fetch that throws with the phone offline reports offline", async () => {
    const probe = jest.fn(async () => ({ isConnected: false }));
    const result = await apiFetch(ORIGIN, PATH, {
      fetchImpl: failingFetch(),
      networkProbe: probe,
    });

    expect(result).toEqual({ ok: false, status: null, reason: "offline" });
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it("R-rn-offline-cause: a fetch that throws with the phone online reports unreachable", async () => {
    const probe = jest.fn(async () => ({ isConnected: true }));
    const result = await apiFetch(ORIGIN, PATH, {
      fetchImpl: failingFetch(),
      networkProbe: probe,
    });

    expect(result).toEqual({ ok: false, status: null, reason: "unreachable" });
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it("R-rn-offline-cause: with no injected probe the transport reads expo-network, so a phone with no radio reports offline", async () => {
    const result = await apiFetch(ORIGIN, PATH, { fetchImpl: failingFetch() });

    expect(result).toEqual({ ok: false, status: null, reason: "offline" });
  });

  it("R-rn-offline-cause: a 401 stays expired without asking the network probe", async () => {
    const probe = jest.fn(async () => ({ isConnected: false }));
    const result = await apiFetch(ORIGIN, PATH, {
      fetchImpl: repliedFetch(401),
      networkProbe: probe,
    });

    expect(result).toMatchObject({ ok: false, status: 401, reason: "expired" });
    expect(probe).not.toHaveBeenCalled();
  });

  it("R-rn-offline-cause: a 503 stays unreachable without asking the network probe", async () => {
    const probe = jest.fn(async () => ({ isConnected: false }));
    const result = await apiFetch(ORIGIN, PATH, {
      fetchImpl: repliedFetch(503),
      networkProbe: probe,
    });

    expect(result).toMatchObject({
      ok: false,
      status: 503,
      reason: "unreachable",
    });
    expect(probe).not.toHaveBeenCalled();
  });

  it("R-rn-offline-cause: a probe that throws settles unreachable inside the bound", async () => {
    const probe = jest.fn(async () => {
      throw new Error("expo-network unavailable");
    });
    const result = await apiFetch(ORIGIN, PATH, {
      fetchImpl: failingFetch(),
      networkProbe: probe,
    });

    expect(result).toEqual({ ok: false, status: null, reason: "unreachable" });
  });

  it("R-rn-offline-cause: a probe that never answers cannot hang the caller", async () => {
    jest.useFakeTimers();
    const settled = jest.fn();
    const probe = jest.fn(() => new Promise<never>(() => undefined));

    const pending = apiFetch(ORIGIN, PATH, {
      fetchImpl: failingFetch(),
      networkProbe: probe,
      // The test's own short bound: the same code path production uses.
      networkProbeTimeoutMs: 20,
    });
    void pending.then(settled);

    // Nothing may settle while the probe is still out.
    expect(settled).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(21);

    expect(settled).toHaveBeenCalledTimes(1);
    expect(NETWORK_PROBE_TIMEOUT_MS).toBeGreaterThan(20);
    jest.clearAllTimers();
  });
});
