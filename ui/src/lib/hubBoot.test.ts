import { describe, expect, it, vi } from "vitest";
import { hubAnswers, hubBootPlan } from "./hubBoot";

const LOCAL = "capacitor://localhost/";
const HUB = "https://hub.example.com";

describe("hubBootPlan & hubAnswers", () => {
  it.each([
    [{ inShell: false, storedUrl: HUB, here: "https://console.example.com/" }, { kind: "stay" }],
    [{ inShell: true, storedUrl: "", here: LOCAL }, { kind: "stay" }],
    [{ inShell: true, storedUrl: "   ", here: LOCAL }, { kind: "stay" }],
    [{ inShell: true, storedUrl: "not a url", here: LOCAL }, { kind: "stay" }],
    [{ inShell: true, storedUrl: HUB, here: LOCAL }, { kind: "navigate", url: HUB }],
    [{ inShell: true, storedUrl: `${HUB}/kin`, here: LOCAL }, { kind: "navigate", url: `${HUB}/kin` }],
    [{ inShell: true, storedUrl: HUB, here: `${HUB}/sessions` }, { kind: "stay" }],
    [{ inShell: true, storedUrl: "https://hub.example.com:443", here: HUB }, { kind: "stay" }],
    [{ inShell: true, storedUrl: "https://hub.example.com:8443", here: HUB }, { kind: "navigate", url: "https://hub.example.com:8443" }],
    [{ inShell: true, storedUrl: HUB, here: `${LOCAL}?token=abc` }, { kind: "stay" }],
    [{ inShell: true, storedUrl: HUB, here: `${LOCAL}?pairing=1&token=abc` }, { kind: "stay" }],
    [{ inShell: true, storedUrl: HUB, here: `${LOCAL}#login=abc` }, { kind: "stay" }],
    [{ inShell: true, storedUrl: HUB, here: `${LOCAL}#claim=abc` }, { kind: "stay" }],
  ])("hubBootPlan(%o)", (input, want) => {
    expect(hubBootPlan(input)).toEqual(want);
  });

  it("checks reachability via HEAD no-cors", async () => {
    const okFetch = vi.fn(async () => ({ status: 405 }));
    await expect(hubAnswers(HUB, { fetchImpl: okFetch })).resolves.toBe(true);
    expect(okFetch).toHaveBeenCalledWith(HUB, expect.objectContaining({ method: "HEAD", mode: "no-cors" }));

    const failFetch = vi.fn(async () => { throw new TypeError("network error"); });
    await expect(hubAnswers(HUB, { fetchImpl: failFetch })).resolves.toBe(false);
  });
});
