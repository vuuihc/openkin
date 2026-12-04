import { describe, expect, it } from "@jest/globals";
import {
  FOLLOW_BAND_PT,
  distanceFromEnd,
  initialFollow,
  onContentGrew,
  onDragStart,
  onScroll,
} from "./follow";

const VIEWPORT = 800;

/** A scroll event at `offset`, in content `contentHeight` tall. */
function at(offset: number, contentHeight = 2400) {
  return { offset, contentHeight, viewportHeight: VIEWPORT };
}

describe("KIN-MOBILE-001 R4 follow policy", () => {
  it("KIN-MOBILE-001 R4: growth while pinned keeps following the end", () => {
    const state = initialFollow();
    expect(state.pinned).toBe(true);

    // At the end: content 2400, viewport 800, offset 1600.
    const atEnd = onScroll(state, at(1600));
    expect(atEnd.pinned).toBe(true);

    expect(onContentGrew(atEnd)).toEqual({ pinned: true, scrollToEnd: true });
  });

  it("KIN-MOBILE-001 R4: a drag beyond the 48pt band unpins, and growth never scrolls", () => {
    expect(FOLLOW_BAND_PT).toBe(48);
    const pinned = onScroll(initialFollow(), at(1600));

    // One point outside the band: 1600 - 48 - 1.
    const outside = onScroll(pinned, at(1551));
    expect(outside.pinned).toBe(false);
    expect(onContentGrew(outside)).toEqual({ pinned: false, scrollToEnd: false });

    // A drag far up is the same decision, not a different one.
    const farUp = onScroll(outside, at(0));
    expect(onContentGrew(farUp)).toEqual({ pinned: false, scrollToEnd: false });
  });

  it("KIN-MOBILE-001 R4: scrolling back into the band re-pins", () => {
    const unpinned = onScroll(initialFollow(), at(400));
    expect(unpinned.pinned).toBe(false);

    // Exactly on the band's edge still counts as reading the end.
    const edge = onScroll(unpinned, at(1600 - FOLLOW_BAND_PT));
    expect(edge.pinned).toBe(true);
    expect(onContentGrew(edge).scrollToEnd).toBe(true);
  });

  it("KIN-MOBILE-001 R4: content shorter than the viewport counts as the end", () => {
    const short = onScroll(initialFollow(), {
      offset: 0,
      contentHeight: 300,
      viewportHeight: VIEWPORT,
    });
    expect(short.pinned).toBe(true);
    expect(onContentGrew(short).scrollToEnd).toBe(true);
  });

  it("KIN-MOBILE-001 R4: the opening scroll re-issues until the late content height reaches the end", () => {
    expect(
      distanceFromEnd({ offset: 0, contentHeight: 300, viewportHeight: VIEWPORT }),
    ).toBe(0);
    const short = initialFollow();
    expect(short).toEqual({ pinned: true, opening: true });

    expect(onContentGrew(short)).toEqual({ pinned: true, scrollToEnd: true });

    const clamped = onScroll(
      short,
      {
        offset: 0,
        contentHeight: 2400,
        viewportHeight: VIEWPORT,
      },
      { programmatic: true },
    );
    expect(clamped).toEqual({ pinned: false, opening: true });
    expect(onContentGrew(clamped).scrollToEnd).toBe(true);

    const landed = onScroll(clamped, at(1600));
    expect(landed).toEqual({ pinned: true, opening: false });
    expect(onContentGrew(landed).scrollToEnd).toBe(true);

    const taken = onDragStart(clamped);
    expect(taken).toEqual({ pinned: false, opening: false });
    expect(onContentGrew(taken).scrollToEnd).toBe(false);
    const reader = onScroll(taken, at(800));
    expect(reader).toEqual({ pinned: false, opening: false });
    expect(onContentGrew(reader).scrollToEnd).toBe(false);
  });

  it("KIN-MOBILE-001 R4: a scroll the reader produced ends the opening without a drag event", () => {
    const opening = initialFollow();
    expect(opening).toEqual({ pinned: true, opening: true });

    const reader = onScroll(
      opening,
      { offset: 0, contentHeight: 2400, viewportHeight: VIEWPORT },
      { programmatic: false },
    );
    expect(reader).toEqual({ pinned: false, opening: false });
    expect(onContentGrew(reader)).toEqual({ pinned: false, scrollToEnd: false });

    const clamped = onScroll(
      opening,
      { offset: 0, contentHeight: 2400, viewportHeight: VIEWPORT },
      { programmatic: true },
    );
    expect(clamped).toEqual({ pinned: false, opening: true });
    expect(onContentGrew(clamped).scrollToEnd).toBe(true);
  });
});
