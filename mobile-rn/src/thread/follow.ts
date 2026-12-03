/**
 * KIN-MOBILE-001 R4c — the phone's follow-the-stream policy, pure.
 *
 * The signed story says the stream may move the page only while the reader is
 * already at the live edge (`KIN-MOBILE-001.md:91`, 「用户手动上滚后不被自动滚回
 * 底部」). That is one rule with four transitions, kept here rather than in the
 * view so they can be tested without a renderer:
 *
 * - an opening conversation re-issues its scroll-to-newest on growth until a
 *   real measurement reaches the end — the first layout is clamped before a
 *   long answer's height lands, and a clamped frame is not the reader moving;
 *   a frame the reader produced ends the re-issue with or without a drag;
 * - pinned when the scroll position is within `FOLLOW_BAND_PT` of the end;
 * - a drag that leaves the band unpins, and content growth then never scrolls;
 * - returning to the band re-pins, and growth follows the end again.
 *
 * The view feeds this module the platform's own scroll and content-size
 * numbers; the module never reads layout itself.
 */

/** How close to the end still counts as reading the live edge. */
export const FOLLOW_BAND_PT = 48;

export type ScrollMetrics = {
  offset: number;
  contentHeight: number;
  viewportHeight: number;
};

/** Where a scroll frame came from, as far as the view can tell. */
export type ScrollOrigin = {
  /**
   * The frame answers a scroll this view issued itself (`scrollToEnd` after a
   * clamped opening layout). Anything else is the reader's: a drag, a
   * trackpad, the keyboard, an accessibility action or momentum can all move
   * the list without a drag event.
   */
  programmatic?: boolean;
};

export type FollowState = {
  /** True while the reader is at (or within the band of) the end. */
  pinned: boolean;
  /**
   * The opening move is still in flight: the first layout was clamped before
   * the full content height landed and no measurement has shown the end yet.
   * Growth re-issues the opening scroll while set; a measurement that reaches
   * the band settles it, and so does any frame the reader produced.
   */
  opening: boolean;
};

/** A conversation opens on its newest segment: the reader starts pinned. */
export function initialFollow(): FollowState {
  return { pinned: true, opening: true };
}

/**
 * Points between the current offset and the end. Content shorter than the
 * viewport cannot scroll, so it has no end to be away from.
 */
export function distanceFromEnd(metrics: ScrollMetrics): number {
  return Math.max(
    0,
    metrics.contentHeight - metrics.viewportHeight - metrics.offset,
  );
}

/** Fold one scroll event into the policy. */
export function onScroll(
  state: FollowState,
  metrics: ScrollMetrics,
  origin: ScrollOrigin = {},
): FollowState {
  const pinned = distanceFromEnd(metrics) <= FOLLOW_BAND_PT;
  // A frame away from the end while the opening is still in flight is the
  // clamped first layout only when the view asked for it. A reader-produced
  // frame — with or without a drag event — is the reader's own place, so the
  // opening settles and growth must not follow them.
  const opening = state.opening && !pinned && origin.programmatic === true;
  if (pinned === state.pinned && opening === state.opening) return state;
  return { pinned, opening };
}

/**
 * The reader took the page (`onScrollBeginDrag`). Whatever the opening was
 * still chasing is over, and growth must never follow them until their own
 * scrolling brings them back into the band.
 */
export function onDragStart(state: FollowState): FollowState {
  if (!state.pinned && !state.opening) return state;
  return { pinned: false, opening: false };
}

export type GrowthDecision = {
  pinned: boolean;
  /** Whether the caller should scroll to the end after this growth. */
  scrollToEnd: boolean;
};

/**
 * Content grew (a streamed step, a new turn). A pinned reader is moved, and an
 * opening conversation keeps re-issuing its clamped scroll until the end is
 * seen; growth while the person reads further up must leave their place alone.
 */
export function onContentGrew(state: FollowState): GrowthDecision {
  return {
    pinned: state.pinned,
    scrollToEnd: state.pinned || state.opening,
  };
}
