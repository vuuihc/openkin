import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const win = { location: { search: "", hash: "", href: "https://kin.example.com/" }, history: { replaceState: vi.fn() } };
vi.stubGlobal("window", win);

const push = vi.hoisted(() => ({ disableNativePushOnSignOut: vi.fn(async (_api: { deletePushDevice(id: string): Promise<void> }) => {}) }));
const shell = vi.hoisted(() => ({ forgetHubSession: vi.fn(async () => {}) }));
vi.mock("../lib/nativePush", () => push);
vi.mock("../lib/hubConfig", () => shell);
vi.mock("./client", async (importOriginal) => ({ ...(await importOriginal<typeof import("./client")>()), apiFetch: vi.fn() }));

const {
  applyVisitGate, beginUnansweredAccountProbe, claimOwner, cleanVisitCredentials, clearAuthErrorFromURL,
  endUnansweredAccountProbe, joinHub, signInWithLink, signOut, unlinkIdentity,
} = await import("./account");
const { apiFetch, ApiError } = await import("./client");
const { NO_ACCOUNT, useAppStore } = await import("../store/appStore");

const INVITE = "?invite=HZ9EW-V3DPK-4MNQB-7RTXS", CLAIM_Q = "?claim=abcde23456", CLAIM_H = "#claim=abcde23456";
const visit = (search: string, hash = "") => { win.location.search = search; win.location.hash = hash; win.location.href = `https://kin.example.com/${search}${hash}`; };
const replacedURL = () => (win.history.replaceState.mock.calls.at(-1)?.[2] as string | undefined) ?? null;
const setHub = (over: { needsBootstrap?: boolean; authenticated?: boolean } = {}) =>
  useAppStore.getState().setAccount({ ...NO_ACCOUNT, enabled: true, providers: [{ id: "password", label: "password", kind: "password" }], ...over });
const gate = () => { const auth = useAppStore.getState().auth; return auth.status === "need_account" ? auth.mode : auth.status; };

describe("applyVisitGate & URL cleanup", () => {
  beforeEach(() => {
    endUnansweredAccountProbe();
    useAppStore.getState().setAuthOk();
    useAppStore.getState().setAccount(NO_ACCOUNT);
    visit("");
    win.history.replaceState.mockClear();
  });

  type GateCase = [string, { needsBootstrap?: boolean; authenticated?: boolean } | null, string, string, string, string | null];
  it.each<GateCase>([
    ["invite -> join (keeps URL)", { needsBootstrap: false }, INVITE, "", "join", null],
    ["needsBootstrap -> claim", { needsBootstrap: true }, "", "", "claim", null],
    ["needsBootstrap + invite -> claim", { needsBootstrap: true }, INVITE, "", "claim", null],
    ["needsBootstrap + fragment claim -> claim (keeps URL)", { needsBootstrap: true }, "", CLAIM_H, "claim", null],
    ["claimed -> login", { needsBootstrap: false }, "", "", "login", null],
    ["no account + invite -> ok", null, INVITE, "", "ok", null],
    ["authenticated + invite -> strips URL", { needsBootstrap: false, authenticated: true }, INVITE, "", "ok", "https://kin.example.com/"],
    ["authenticated + fragment claim -> strips URL", { needsBootstrap: false, authenticated: true }, "", CLAIM_H, "ok", "https://kin.example.com/"],
    ["authenticated + query claim -> strips URL", { needsBootstrap: false, authenticated: true }, CLAIM_Q, "", "ok", "https://kin.example.com/"],
    ["authenticated + no creds -> keeps URL", { needsBootstrap: false, authenticated: true }, "", "", "ok", null],
  ])("%s", (_name, hub, search, hash, expectedGate, replaced) => {
    if (hub) setHub(hub);
    if (hub?.authenticated) useAppStore.getState().requireAccount("login");
    visit(search, hash);
    applyVisitGate();
    expect(gate()).toBe(expectedGate);
    expect(replacedURL()).toBe(replaced);
  });

  it("defers gate until probe answers and cleans credentials/errors when present", () => {
    beginUnansweredAccountProbe();
    useAppStore.getState().setAuthOk();
    visit(INVITE);
    applyVisitGate();
    expect(gate()).toBe("ok");
    expect(useAppStore.getState().account.enabled).toBe(false);
    visit("");
    setHub({ needsBootstrap: false });
    endUnansweredAccountProbe();
    applyVisitGate();
    expect(gate()).toBe("login");

    visit("?invite=HZ9EW-V3DPK-4MNQB-7RTXS&claim=abcde23456", CLAIM_H);
    cleanVisitCredentials();
    expect(replacedURL()).toBe("https://kin.example.com/");

    win.history.replaceState.mockClear();
    visit("?room=r1", "#section");
    cleanVisitCredentials();
    clearAuthErrorFromURL();
    expect(win.history.replaceState).not.toHaveBeenCalled();

    visit("?auth_error_code=login_link_invalid&auth_error=This+link+is+dead&room=r1");
    clearAuthErrorFromURL();
    expect(replacedURL()).toBe("https://kin.example.com/?room=r1");
  });
});

describe("signOut, signInWithLink, enrolment & unlinkIdentity", () => {
  const stored = new Map<string, string>();
  const stubToken = (value: string) => {
    stored.clear();
    stored.set("kin_token", value);
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => stored.get(k) ?? null,
      setItem: (k: string, v: string) => void stored.set(k, v),
      removeItem: (k: string) => void stored.delete(k),
    });
  };

  beforeEach(() => {
    push.disableNativePushOnSignOut.mockClear();
    shell.forgetHubSession.mockClear();
    vi.mocked(apiFetch).mockReset().mockResolvedValue(undefined);
    useAppStore.getState().setAuthOk();
    useAppStore.getState().setAccount(NO_ACCOUNT);
  });

  afterEach(() => { vi.unstubAllGlobals(); vi.stubGlobal("window", win); });

  it("drops token immediately, unregisters push before logout, and ends session despite errors", async () => {
    stubToken("t-1");
    push.disableNativePushOnSignOut.mockImplementationOnce(() => new Promise(() => {}));
    void signOut();
    expect(stored.has("kin_token")).toBe(false);

    stubToken("t-1");
    push.disableNativePushOnSignOut.mockImplementationOnce(async (api) => api.deletePushDevice("row-1"));
    const fetchMock = vi.fn(async (_u: RequestInfo | URL, _i?: RequestInit) => new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);
    await signOut();
    const call = fetchMock.mock.calls.find((c) => String(c[0]).includes("/api/push/devices/row-1"));
    expect(new Headers(call?.[1]?.headers).get("Authorization")).toBe("Bearer t-1");

    const order: string[] = [];
    push.disableNativePushOnSignOut.mockImplementationOnce(async () => void order.push("push"));
    vi.mocked(apiFetch).mockImplementationOnce(async () => void order.push("logout"));
    await signOut();
    expect(order).toEqual(["push", "logout"]);

    push.disableNativePushOnSignOut.mockRejectedValueOnce(new Error("boom"));
    await signOut();
    expect(apiFetch).toHaveBeenLastCalledWith("/api/auth/logout", expect.objectContaining({ method: "POST" }));

    shell.forgetHubSession.mockClear();
    vi.mocked(apiFetch).mockRejectedValueOnce(new Error("offline"));
    await signOut();
    expect(shell.forgetHubSession).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().account.authenticated).toBe(false);
  });

  it("handles login links, snake_case enrolment routes, and identity unlinking", async () => {
    const token = "ab".repeat(32);
    await signInWithLink(token);
    expect(apiFetch).toHaveBeenCalledWith("/api/auth/login-link", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }),
    });
    vi.mocked(apiFetch).mockRejectedValueOnce(new ApiError(401, "gone", { code: "login_link_invalid" }));
    await expect(signInWithLink(token)).rejects.toMatchObject({ code: "login_link_invalid" });

    const input = { code: "HZ9EW-V3DPK-4MNQB-7RTXS", email: "joiner@example.com", password: "hunter2hunter2", displayName: "Joiner" };
    await claimOwner(input);
    await joinHub(input);
    expect(vi.mocked(apiFetch).mock.calls.slice(-2).map((c) => c[0])).toEqual(["/api/auth/bootstrap", "/api/auth/join"]);
    const body = JSON.parse(String((vi.mocked(apiFetch).mock.calls.at(-1)?.[1] as RequestInit).body));
    expect(body).toEqual({ code: input.code, email: input.email, password: input.password, display_name: "Joiner" });
    expect(body).not.toHaveProperty("displayName");

    vi.mocked(apiFetch).mockReset()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ needs_bootstrap: false, authenticated: true, providers: [], user: { linked: [{ id: "id-pw", provider: "password" }] } } as never)
      .mockRejectedValueOnce(new ApiError(409, "last"))
      .mockRejectedValueOnce(new ApiError(500, "no"))
      .mockResolvedValueOnce({ needs_bootstrap: false, authenticated: true, providers: [], user: {} } as never);
    await unlinkIdentity("id-linked");
    expect(apiFetch).toHaveBeenNthCalledWith(1, "/api/auth/identities/id-linked", expect.objectContaining({ method: "DELETE" }));
    expect(useAppStore.getState().account.linked).toEqual([{ id: "id-pw", provider: "password" }]);
    await expect(unlinkIdentity("id-pw")).rejects.toMatchObject({ code: "last_credential" });
    await unlinkIdentity("id-pw").catch(() => null);
    expect(useAppStore.getState().account.linked).toEqual([]);
  });
});
