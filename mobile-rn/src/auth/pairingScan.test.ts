import { describe, expect, it, jest } from "@jest/globals";
import { t } from "../i18n";
import { createPairing, type AppState } from "./pairing";
import { SESSION_KEY } from "./tokenStore";
import { parsePairingLink, redactToken } from "./pairingLink";
import { createScanFlow, readScan, type ScanStart } from "./pairingScan";

const ORIGIN = "http://192.0.2.10:7777";
const TOKEN = "a1".repeat(32);
const QR = `${ORIGIN}/?pairing=1&token=${TOKEN}&desktop_id=desktop-1&desktop_name=Mac`;

const LIST: AppState = {
  route: "list",
  reason: "none",
  origin: ORIGIN,
  tasks: [],
  display: ORIGIN,
};

function started(start: ScanStart): Extract<ScanStart, { kind: "started" }> {
  if (start.kind !== "started") {
    throw new Error(`expected a started scan, got ${start.kind}`);
  }
  return start;
}

describe("KIN-MOBILE-001 R2 scan intake", () => {
  it("KIN-MOBILE-001 R2: a scanned node QR yields the same link the paste box parses", () => {
    const read = readScan(QR);
    expect(read).toEqual({ ok: true, origin: ORIGIN });

    const parsed = parsePairingLink(QR);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.link.pairing).toBe(true);
    expect(parsed.link.origin).toBe(ORIGIN);
    expect(parsed.link.token).toBe(TOKEN);
    expect(parsed.link.display).toBe(ORIGIN);
  });

  it("KIN-MOBILE-001 R2: a QR that is not a pairing link is refused with a reason, never paired", async () => {
    const submit = jest.fn(async () => LIST);
    const flow = createScanFlow(submit);

    for (const [text, reason] of [
      ["https://kin.example.com/", "no-token"],
      ["ftp://192.0.2.10:7777/?token=abc", "bad-link"],
      ["", "bad-link"],
      ["kin://pair?token=abc", "bad-link"],
    ] as const) {
      expect(readScan(text)).toEqual({ ok: false, reason });
      expect(flow.attempt(text)).toEqual({
        kind: "refused",
        reason,
      });
    }
    expect(submit).not.toHaveBeenCalled();
  });

  it("KIN-MOBILE-001 R2: the scanned secret never enters the view state or a sentence", async () => {
    const read = readScan(QR);
    expect(JSON.stringify(read)).not.toContain(TOKEN);
    expect(read.ok && read.origin).toBe(redactToken(QR));

    const start = started(createScanFlow(async () => LIST).attempt(QR));
    expect(JSON.stringify(start.origin)).not.toContain(TOKEN);
    const outcome = await start.outcome;
    expect(JSON.stringify(outcome)).not.toContain(TOKEN);

    for (const key of [
      "scan.title",
      "scan.hint",
      "scan.allow",
      "scan.allowing",
      "scan.denied",
      "scan.openSettings",
      "scan.unavailable",
      "scan.notPairing",
      "scan.pairing",
      "scan.paste",
      "scan.open",
      "pairing.rejected",
      "pairing.expired",
      "pairing.unreachable",
    ]) {
      expect(t(key)).not.toContain(TOKEN);
    }
  });

  it("KIN-MOBILE-001 R2: two scans while a pairing is in flight submit once", async () => {
    let release!: (state: AppState) => void;
    const submit = jest.fn(
      (_raw: string) =>
        new Promise<AppState>((resolve) => {
          release = resolve;
        }),
    );
    const flow = createScanFlow(submit);

    const first = started(flow.attempt(QR));
    expect(flow.attempt(QR)).toEqual({ kind: "refused", reason: "busy" });
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submit).toHaveBeenCalledWith(QR);

    release(LIST);
    await expect(first.outcome).resolves.toEqual({ kind: "paired" });

    // The flow is free again once the answer landed.
    const second = started(flow.attempt(QR));
    release(LIST);
    await expect(second.outcome).resolves.toEqual({ kind: "paired" });
    expect(submit).toHaveBeenCalledTimes(2);
  });

  it("KIN-MOBILE-001 R2: a newer paste wins over a late scanned exchange in the real pairing core", async () => {
    const entries = new Map<string, string>();
    const response = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;
    let release!: (value: Response) => void;
    let calls = 0;
    const core = createPairing({
      store: {
        getItemAsync: async (key) => entries.get(key) ?? null,
        setItemAsync: async (key, value) => { entries.set(key, value); },
        deleteItemAsync: async (key) => { entries.delete(key); },
      },
      fetchImpl: jest.fn(() => {
        calls += 1;
        return calls === 1
          ? new Promise<Response>((resolve) => { release = resolve; })
          : Promise.resolve(response([]));
      }) as typeof fetch,
    });
    const flow = createScanFlow((raw) => core.pairWithLink(raw));
    const scanned = started(flow.attempt(QR));
    flow.cancel();
    const newer = `https://kin.example.com/?token=${"d4".repeat(32)}`;
    expect((await core.pairWithLink(newer)).route).toBe("list");
    const saved = entries.get(SESSION_KEY);
    release(response({ token: "e5".repeat(32) }));
    await expect(scanned.outcome).resolves.toEqual({ kind: "dropped" });
    expect(entries.get(SESSION_KEY)).toBe(saved);
    expect(JSON.parse(saved!).origin).toBe("https://kin.example.com");
    expect(calls).toBe(2);
  });

  it("KIN-MOBILE-001 R2: a scan that lands after the screen left never routes", async () => {
    let release!: (state: AppState) => void;
    const submit = jest.fn(
      (_raw: string) =>
        new Promise<AppState>((resolve) => {
          release = resolve;
        }),
    );
    const flow = createScanFlow(submit);

    const start = started(flow.attempt(QR));
    flow.cancel();
    release(LIST);
    await expect(start.outcome).resolves.toEqual({ kind: "dropped" });

    // A cancelled flow does not stay wedged in flight.
    const again = started(flow.attempt(QR));
    release({ ...LIST, route: "pairing", reason: "expired" });
    await expect(again.outcome).resolves.toEqual({
      kind: "failed",
      reason: "expired",
    });
  });
});
