import { describe, expect, it } from "@jest/globals";
import { FOLLOW_BAND_PT, distanceFromEnd, initialFollow, onContentGrew, onDragStart, onScroll } from "./follow";

const VIEWPORT = 800;
const at = (offset: number, contentHeight = 2400) => ({ offset, contentHeight, viewportHeight: VIEWPORT });

describe("KIN-MOBILE-001 R4 follow policy", () => {
  it("KIN-MOBILE-001 R4: pins at end, unpins outside 48pt band, re-pins at edge, and keeps short content pinned", () => {
    expect(FOLLOW_BAND_PT).toBe(48);
    const pinned = onScroll(initialFollow(), at(1600));
    expect(onContentGrew(pinned)).toEqual({ pinned: true, scrollToEnd: true });

    const outside = onScroll(pinned, at(1551));
    expect(onContentGrew(outside)).toEqual({ pinned: false, scrollToEnd: false });
    expect(onContentGrew(onScroll(outside, at(0)))).toEqual({ pinned: false, scrollToEnd: false });

    const edge = onScroll(outside, at(1600 - FOLLOW_BAND_PT));
    expect(edge.pinned).toBe(true);
    expect(onContentGrew(edge).scrollToEnd).toBe(true);

    const short = onScroll(initialFollow(), at(0, 300));
    expect(short.pinned).toBe(true);
    expect(onContentGrew(short).scrollToEnd).toBe(true);
  });

  it("KIN-MOBILE-001 R4: opening re-scrolls on programmatic growth until landed or interrupted by reader", () => {
    expect(distanceFromEnd(at(0, 300))).toBe(0);
    const opening = initialFollow();
    expect(opening).toEqual({ pinned: true, opening: true });
    expect(onContentGrew(opening)).toEqual({ pinned: true, scrollToEnd: true });

    const clamped = onScroll(opening, at(0), { programmatic: true });
    expect(clamped).toEqual({ pinned: false, opening: true });
    expect(onContentGrew(clamped).scrollToEnd).toBe(true);

    expect(onScroll(clamped, at(1600))).toEqual({ pinned: true, opening: false });

    const taken = onDragStart(clamped);
    expect(taken).toEqual({ pinned: false, opening: false });
    expect(onContentGrew(taken).scrollToEnd).toBe(false);
    expect(onContentGrew(onScroll(taken, at(800))).scrollToEnd).toBe(false);

    const readerEnded = onScroll(opening, at(0), { programmatic: false });
    expect(readerEnded).toEqual({ pinned: false, opening: false });
    expect(onContentGrew(readerEnded)).toEqual({ pinned: false, scrollToEnd: false });
  });
});
