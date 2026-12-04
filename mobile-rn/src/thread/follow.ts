
/** How close to the end still counts as reading the live edge. */
export const FOLLOW_BAND_PT = 48;

export type ScrollMetrics = {
  offset: number;
  contentHeight: number;
  viewportHeight: number;
};

/** Where a scroll frame came from, as far as the view can tell. */
export type ScrollOrigin = {
  programmatic?: boolean;
};

export type FollowState = {
  /** True while the reader is at (or within the band of) the end. */
  pinned: boolean;
  opening: boolean;
};

/** A conversation opens on its newest segment: the reader starts pinned. */
export function initialFollow(): FollowState {
  return { pinned: true, opening: true };
}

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
  const opening = state.opening && !pinned && origin.programmatic === true;
  if (pinned === state.pinned && opening === state.opening) return state;
  return { pinned, opening };
}

export function onDragStart(state: FollowState): FollowState {
  if (!state.pinned && !state.opening) return state;
  return { pinned: false, opening: false };
}

export type GrowthDecision = {
  pinned: boolean;
  /** Whether the caller should scroll to the end after this growth. */
  scrollToEnd: boolean;
};

export function onContentGrew(state: FollowState): GrowthDecision {
  return {
    pinned: state.pinned,
    scrollToEnd: state.pinned || state.opening,
  };
}
