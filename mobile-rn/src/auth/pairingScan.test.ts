import { describe, expect, it, jest } from "@jest/globals";
import { t } from "../i18n";
import { createPairing, type AppState } from "./pairing";
import { SESSION_KEY } from "./tokenStore";
import { parsePairingLink, redactToken } from "./pairingLink";
import { createScanFlow, readScan, type ScanStart } from "./pairingScan";

const ORIGIN = "http://192.0.2.10:7777";
const TOKEN = "a1".repeat(32);
const QR = `${ORIGIN}/?pairing=1&token=${TOKEN}&desktop_id=desktop-1&desktop_name=Mac`;
const LIST: AppState = { route: "list", reason: "none", origin: ORIGIN, tasks: [], display: ORIGIN };

function started(start: ScanStart): Extract<ScanStart, { kind: "started" }> {
  if (start.kind !== "started") throw new Error(`expected a started scan, got ${start.kind}`);
  return start;
}

describe("KIN-MOBILE-001 R2 scan intake", () => {
  it("KIN-MOBILE-001 R2: parses scanned QR and refuses invalid QRs without submitting", async () => {
    expect(readScan(QR)).toEqual({ ok: true, origin: ORIGIN });
    const parsed = parsePairingLink(QR);
    expect(parsed).toEqual({ ok: true, link: { origin: ORIGIN, token: TOKEN, pairing: true, display: ORIGIN } });

    const submit = jest.fn(async () => LIST);
    const flow = createScanFlow(submit);
    for (const [text, reason] of [
      ["https://kin.example.com/", "no-token"],
      ["ftp://192.0.2.10:7777/?token=abc", "bad-link"],
      ["", "bad-link"],
      ["kin://pair?token=abc", "bad-link"],
    ] as const) {
      expect(readScan(text)).toEqual({ ok: false, reason });
      expect(flow.attempt(text)).toEqual({ kind: "refused", reason });
    }
    expect(submit).not.toHaveBeenCalled();
  });

  it("KIN-MOBILE-001 R2: scanned secret never enters view state or i18n strings", async () => {
    const read = readScan(QR);
    expect(JSON.stringify(read)).not.toContain(TOKEN);
    expect(read.ok && read.origin).toBe(redactToken(QR));

    const start = started(createScanFlow(async () => LIST).attempt(QR));
    expect(JSON.stringify(start.origin)).not.toContain(TOKEN);
    expect(JSON.stringify(await start.outcome)).not.toContain(TOKEN);

    for (const key of [
      "scan.title", "scan.hint", "scan.allow", "scan.allowing", "scan.denied", "scan.openSettings",
      "scan.unavailable", "scan.notPairing", "scan.pairing", "scan.paste", "scan.open",
      "pairing.rejected", "pairing.expired", "pairing.unreachable",
    ]) expect(t(key)).not.toContain(TOKEN);
  });

  it("KIN-MOBILE-001 R2: dedupes concurrent scans, drops cancelled scan, and lets newer paste win", async () => {
    let release!: (state: AppState) => void;
    const submit = jest.fn(() => new Promise<AppState>((r) => { release = r; }));
    const flow = createScanFlow(submit);

    const first = started(flow.attempt(QR));
    expect(flow.attempt(QR)).toEqual({ kind: "refused", reason: "busy" });
    expect(submit).toHaveBeenCalledTimes(1);
    release(LIST);
    await expect(first.outcome).resolves.toEqual({ kind: "paired" });

    const second = started(flow.attempt(QR));
    flow.cancel();
    release(LIST);
    await expect(second.outcome).resolves.toEqual({ kind: "dropped" });

    const third = started(flow.attempt(QR));
    release({ ...LIST, route: "pairing", reason: "expired" });
    await expect(third.outcome).resolves.toEqual({ kind: "failed", reason: "expired" });

    const entries = new Map<string, string>();
    const response = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;
    let releaseFetch!: (value: Response) => void;
    let calls = 0;
    const core = createPairing({
      store: {
        getItemAsync: async (k) => entries.get(k) ?? null,
        setItemAsync: async (k, v) => { entries.set(k, v); },
        deleteItemAsync: async (k) => { entries.delete(k); },
      },
      fetchImpl: jest.fn(() =>
        ++calls === 1 ? new Promise<Response>((r) => { releaseFetch = r; }) : Promise.resolve(response([])),
      ) as typeof fetch,
    });
    const realFlow = createScanFlow((raw) => core.pairWithLink(raw));
    const scanned = started(realFlow.attempt(QR));
    realFlow.cancel();
    expect((await core.pairWithLink(`https://kin.example.com/?token=${"d4".repeat(32)}`)).route).toBe("list");
    const saved = entries.get(SESSION_KEY);
    releaseFetch(response({ token: "e5".repeat(32) }));
    await expect(scanned.outcome).resolves.toEqual({ kind: "dropped" });
    expect(entries.get(SESSION_KEY)).toBe(saved);
    expect(JSON.parse(saved!).origin).toBe("https://kin.example.com");
    expect(calls).toBe(2);
  });
});
