import { describe, expect, it } from "vitest";
import { resolveSessionListFolds, type SessionListFoldCandidate } from "./sessionListFolds";

const ALPHA = "mac-1::/work/alpha";
const BETA = "mac-1::/work/beta";
const IMPORTED = "mac-1::imported\u0000mac-1";

const c = (stateKey: string, lastActivityAt: number, imported = false, pinned = false): SessionListFoldCandidate => ({
  stateKey,
  imported,
  pinned,
  lastActivityAt,
});

describe("resolveSessionListFolds", () => {
  it.each([
    [[c(ALPHA, 100), c(BETA, 200)], {}, { [ALPHA]: false, [BETA]: true }],
    [[c(ALPHA, 200), c(BETA, 100)], { [BETA]: true }, { [ALPHA]: false, [BETA]: true }],
    [[c(ALPHA, 100), c(BETA, 200), c(IMPORTED, 300, true)], {}, { [ALPHA]: false, [BETA]: true, [IMPORTED]: false }],
    [[c(ALPHA, 0), c(BETA, 200)], {}, { [ALPHA]: false, [BETA]: true }],
    [[c("__pinned__", 500, false, true), c(ALPHA, 100), c(BETA, 200)], {}, { __pinned__: false, [ALPHA]: false, [BETA]: true }],
    [[c(ALPHA, 200)], { [ALPHA]: false }, { [ALPHA]: false }],
  ])("resolves folds", (candidates, stored, want) => {
    expect(resolveSessionListFolds(candidates, stored)).toEqual(want);
  });
});
