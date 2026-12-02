import { describe, expect, it, jest } from "@jest/globals";
import { apiFetch, listProjectsPath, listTasksPath } from "./transport";
import type { Session } from "../auth/tokenStore";

/**
 * KIN-MOBILE-001 R2 — the transport's two bounds (AGENTS.md §13).
 *
 * The other transport behaviours (absolute URL, header-only bearer, status
 * mapping) are proven through `pairing.test.ts`, which drives this same
 * adapter for every R2 acceptance row. Only a request held open proves the
 * timeout and the caller's abort end the wait, so those two live here.
 */

const ORIGIN = "https://kin.example.com";
const TOKEN = "fixture-token-not-real";

/** A host that accepts the connection and never answers until aborted. */
function hangingFetch() {
  return jest.fn(
    (_input: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new Error("aborted")),
        );
      }),
  );
}

/**
 * A runtime whose `fetch()` resolves as soon as the headers arrive — the
 * browser / Node-undici shape, not React Native's (see `bodyCompleteFetch`).
 * The signal is ignored on purpose: a synthetic `json()` that never settles is
 * exactly the stall the request timer must bound in that shape.
 */
function stalledBodyFetch(status: number, json: () => Promise<unknown>) {
  return jest.fn(
    async (_input: string, _init?: RequestInit) =>
      ({
        ok: status >= 200 && status < 300,
        status,
        json,
      }) as unknown as Response,
  );
}

/**
 * The shape the phone actually runs: React Native's `fetch` is whatwg-fetch
 * 3.6.20, which resolves on `xhr.onload` — after the whole body has arrived.
 * A body that stalls therefore keeps `fetch()` itself pending, never a
 * post-headers `json()`, so only the request timer's abort ends the call.
 * This test is a guard for that production path, not red-first evidence for
 * the `aborted()` race: `main` already bounds the pending fetch.
 */
function bodyCompleteFetch() {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const impl = jest.fn((input: string, init?: RequestInit) => {
    calls.push({ url: input, init: init ?? {} });
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () =>
        reject(new Error("aborted")),
      );
    });
  });
  return { impl: impl as unknown as typeof fetch, calls };
}

describe("KIN-MOBILE-001 R2 transport bounds", () => {
  it("KIN-MOBILE-001 R2: a request that outlives its timeout reads as unreachable", async () => {
    const impl = hangingFetch();

    const result = await apiFetch<unknown>(ORIGIN, listTasksPath(), {
      token: TOKEN,
      fetchImpl: impl as unknown as typeof fetch,
      timeoutMs: 20,
    });

    expect(result).toEqual({ ok: false, status: null, reason: "unreachable" });
    const init = (impl.mock.calls[0] as [string, RequestInit])[1];
    expect(init.signal?.aborted).toBe(true);
  });

  it(
    "KIN-MOBILE-001 R2: the React Native fetch shape stays pending until the timeout aborts it",
    async () => {
      const { impl, calls } = bodyCompleteFetch();
      const started = Date.now();

      const result = await apiFetch<unknown>(ORIGIN, listTasksPath(), {
        token: TOKEN,
        fetchImpl: impl,
        timeoutMs: 20,
      });

      // The request left the client; the body never completed, so the fetch
      // promise never resolved at headers (as it would on a browser). Only
      // the timer's abort ended it, and the caller got a bounded reason.
      expect(calls).toHaveLength(1);
      expect(calls[0].init.signal?.aborted).toBe(true);
      expect(result).toEqual({ ok: false, status: null, reason: "unreachable" });
      expect(Date.now() - started).toBeLessThan(2000);
    },
    2000,
  );

  it("KIN-MOBILE-001 R2: an outer abort cancels the request and reads as unreachable", async () => {
    const controller = new AbortController();
    const impl = hangingFetch();

    const pending = apiFetch<unknown>(ORIGIN, listTasksPath(), {
      token: TOKEN,
      fetchImpl: impl as unknown as typeof fetch,
      signal: controller.signal,
    });
    controller.abort();

    await expect(pending).resolves.toEqual({
      ok: false,
      status: null,
      reason: "unreachable",
    });
  });

  it(
    "KIN-MOBILE-001 R2: a body that stalls after the headers settles at the request timeout",
    async () => {
      const impl = stalledBodyFetch(200, () => new Promise(() => {}));
      const started = Date.now();

      const result = await apiFetch<unknown>(ORIGIN, listTasksPath(), {
        token: TOKEN,
        fetchImpl: impl as unknown as typeof fetch,
        timeoutMs: 20,
      });

      expect(result).toEqual({
        ok: false,
        status: 200,
        reason: "unreachable",
      });
      expect(Date.now() - started).toBeLessThan(2000);
    },
    2000,
  );

  it(
    "KIN-MOBILE-001 R2: a stalled refusal body still settles at the request timeout",
    async () => {
      const impl = stalledBodyFetch(422, () => new Promise(() => {}));
      const started = Date.now();

      const result = await apiFetch<unknown>(ORIGIN, listTasksPath(), {
        token: TOKEN,
        fetchImpl: impl as unknown as typeof fetch,
        timeoutMs: 20,
      });

      expect(result).toEqual({ ok: false, status: 422, reason: "rejected" });
      expect(Date.now() - started).toBeLessThan(2000);
    },
    2000,
  );

  it(
    "KIN-MOBILE-001 R2: a body that arrives after the timeout cannot turn into a success",
    async () => {
      const impl = stalledBodyFetch(
        200,
        () =>
          new Promise((resolve) => {
            setTimeout(() => resolve({ late: true }), 60);
          }),
      );

      const result = await apiFetch<unknown>(ORIGIN, listTasksPath(), {
        token: TOKEN,
        fetchImpl: impl as unknown as typeof fetch,
        timeoutMs: 20,
      });

      expect(result).toEqual({
        ok: false,
        status: 200,
        reason: "unreachable",
      });
    },
    2000,
  );

  it(
    "KIN-MOBILE-001 R2: a body that arrives before the timeout still parses",
    async () => {
      const impl = stalledBodyFetch(200, async () => ({ id: "t1" }));

      const result = await apiFetch<unknown>(ORIGIN, listTasksPath(), {
        token: TOKEN,
        fetchImpl: impl as unknown as typeof fetch,
        timeoutMs: 20,
      });

      expect(result).toEqual({ ok: true, status: 200, data: { id: "t1" } });
    },
    2000,
  );
});

/**
 * The status mapping and header rules R2a proved only indirectly through
 * `pairing.test.ts`. Restored here so a change to the adapter fails on the
 * adapter's own test, not in a pairing scenario several calls away.
 */
describe("KIN-MOBILE-001 R2 transport contract", () => {
  function response(status: number): Response {
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => ({}),
    } as unknown as Response;
  }

  function recordingFetch(status = 200) {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const impl = jest.fn(async (input: string, init?: RequestInit) => {
      calls.push({ url: input, init: init ?? {} });
      return response(status);
    });
    return { impl: impl as unknown as typeof fetch, calls };
  }

  function header(
    call: { init: RequestInit },
    name: string,
  ): string | undefined {
    return (call.init.headers as Record<string, string> | undefined)?.[name];
  }

  it.each([400, 404, 422])(
    "KIN-MOBILE-001 R2: a %i reads as rejected",
    async (status) => {
      const { impl } = recordingFetch(status);

      const result = await apiFetch<unknown>(ORIGIN, listTasksPath(), {
        fetchImpl: impl,
      });

      expect(result).toEqual({
        ok: false,
        status,
        reason: "rejected",
        data: {},
      });
    },
  );

  it("KIN-MOBILE-001 R2: a 503 reads as unreachable", async () => {
    const { impl } = recordingFetch(503);

    const result = await apiFetch<unknown>(ORIGIN, listTasksPath(), {
      fetchImpl: impl,
    });

    expect(result).toEqual({
      ok: false,
      status: 503,
      reason: "unreachable",
      data: {},
    });
  });

  it("KIN-MOBILE-001 R2: builds the absolute URL from the origin and always accepts JSON", async () => {
    const { impl, calls } = recordingFetch();

    await apiFetch<unknown>(`${ORIGIN}/`, listTasksPath(), {
      fetchImpl: impl,
      headers: { "X-Test": "1" },
    });

    expect(calls[0].url).toBe(`${ORIGIN}/api/tasks?page=1&limit=20`);
    expect(header(calls[0], "Accept")).toBe("application/json");
    expect(header(calls[0], "X-Test")).toBe("1");
  });

  it("KIN-MOBILE-001 R2: sends a bearer only when a session exists, never a token in the query", async () => {
    const authed = recordingFetch();
    await apiFetch<unknown>(ORIGIN, listTasksPath(), {
      token: TOKEN,
      fetchImpl: authed.impl,
    });

    expect(header(authed.calls[0], "Authorization")).toBe(`Bearer ${TOKEN}`);
    expect(authed.calls[0].url).not.toContain("token=");
    expect(authed.calls[0].url).not.toContain(TOKEN);

    const anonymous = recordingFetch();
    await apiFetch<unknown>(ORIGIN, listTasksPath(), {
      fetchImpl: anonymous.impl,
    });

    expect(header(anonymous.calls[0], "Authorization")).toBeUndefined();
  });

  it("KIN-MOBILE-001 §2: the tasks URL carries an encoded q only when there is a term", () => {
    // A blank term is today's string byte for byte: every existing call site
    // and assertion keeps matching it.
    expect(listTasksPath()).toBe("/api/tasks?page=1&limit=20");
    expect(listTasksPath(20)).toBe("/api/tasks?page=1&limit=20");
    expect(listTasksPath(20, "   ")).toBe("/api/tasks?page=1&limit=20");
    // A term is the node's own `q` filter (title / prompt / cwd / agent / id).
    // The client does not clamp it: the node owns the 200-character bound.
    expect(listTasksPath(20, " a b&c ")).toBe(
      "/api/tasks?page=1&limit=20&q=a%20b%26c",
    );
  });

  it("KIN-MOBILE-001 R2: the projects read asks the endpoint the console asks", () => {
    // The phone learns a project's name from the same records the web console
    // reads; the list controller's fourth read depends on this exact path, and
    // `holderOnly` on the server lets a paired device token read it.
    expect(listProjectsPath).toBe("/api/projects");
  });
});

describe("R-rn-hub-signin transport auth", () => {
  type Call = { url: string; init: RequestInit };

  function recording(status = 200) {
    const calls: Call[] = [];
    const impl = jest.fn(async (input: string, init?: RequestInit) => {
      calls.push({ url: input, init: init ?? {} });
      return {
        ok: status >= 200 && status < 300,
        status,
        json: async () => ({}),
        text: async () => "",
      } as unknown as Response;
    });
    return { impl: impl as unknown as typeof fetch, calls };
  }

  function header(call: Call, name: string): string | undefined {
    return (call.init.headers as Record<string, string> | undefined)?.[name];
  }

  it("R-rn-hub-signin: a refusal keeps its body so the caller can read the code", async () => {
    const impl = jest.fn(
      async () =>
        ({
          ok: false,
          status: 401,
          json: async () => ({
            error: "email or password is incorrect",
            code: "invalid_credentials",
          }),
        }) as unknown as Response,
    );

    const result = await apiFetch<unknown>(ORIGIN, "/api/auth/login", {
      method: "POST",
      credentials: "include",
      fetchImpl: impl as unknown as typeof fetch,
    });

    expect(result).toEqual({
      ok: false,
      status: 401,
      reason: "expired",
      data: {
        error: "email or password is incorrect",
        code: "invalid_credentials",
      },
    });
  });

  it("R-rn-hub-signin: a node session sends the bearer exactly as before", async () => {
    const node: Session = {
      kind: "node",
      origin: ORIGIN,
      token: TOKEN,
    };
    const { impl, calls } = recording();

    await apiFetch<unknown>(ORIGIN, listTasksPath(), {
      session: node,
      fetchImpl: impl,
    });

    expect(header(calls[0], "Authorization")).toBe(`Bearer ${TOKEN}`);
    expect(calls[0].init.credentials).toBeUndefined();
  });

  it("R-rn-hub-signin: a hub session sends no Authorization and asks for the cookie", async () => {
    const hub: Session = { kind: "hub", origin: ORIGIN };
    const { impl, calls } = recording();

    await apiFetch<unknown>(ORIGIN, listTasksPath(), {
      session: hub,
      fetchImpl: impl,
    });

    expect(header(calls[0], "Authorization")).toBeUndefined();
    expect(calls[0].init.credentials).toBe("include");
  });

  it("R-rn-hub-signin: credentials can be asked for before a session exists", async () => {
    const { impl, calls } = recording();

    await apiFetch<unknown>(ORIGIN, "/api/auth/login", {
      method: "POST",
      credentials: "include",
      fetchImpl: impl,
    });

    expect(calls[0].init.credentials).toBe("include");
    expect(header(calls[0], "Authorization")).toBeUndefined();
  });
});
