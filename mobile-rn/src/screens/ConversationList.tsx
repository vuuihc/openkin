/**
 * KIN-MOBILE-001 R3 — the conversation list, phone presentation.
 *
 * Pure: it renders the view state the model produced and calls back with the
 * task id. Every user-visible word arrives through `t`; every row is one
 * ≥44pt target with a title line and a metadata line (KIN-CONTINUE-007).
 * Routing, data loading and transport stay outside this component.
 */

import { useContext, useEffect, useMemo, useRef, useState } from "react";
import {
  Pressable,
  SectionList,
  StyleSheet,
  Text,
  TextInput,
  View,
  type PressableInstance,
} from "react-native";
import {
  SafeAreaInsetsContext,
  type EdgeInsets,
} from "react-native-safe-area-context";
import { focusNode } from "../a11y/focus";
import { isDisconnected } from "../api/transport";
import { headerTopInset } from "../native/insets";
import { useTheme } from "../theme/useTheme";
import {
  palette,
  type,
  wash,
  type Palette,
  type Scheme,
} from "../theme/tokens";
import { isRowKey, moveRow, openRow } from "../list/listKeys";
import { rowMark, type RowMark as RowMarkState } from "../list/rowMark";
import { useSplitSelection } from "../layout/splitSelection";
import type {
  ConversationRow,
  DeviceGroup,
  ListSearchView,
  ListViewState,
  ProjectGroup,
} from "../list/listModel";

/** The signed touch floor. */
export const ROW_MIN_HEIGHT = 44;

/** Two lines (title + metadata) with room to breathe. */
export const ROW_HEIGHT = 56;

/** The status mark's column, and the gap between it and the two text lines. */
export const MARK_SLOT_WIDTH = 10;
export const MARK_GAP = 8;

/**
 * The paint a row or a project heading takes while a finger holds it. The
 * held state is Pressable's own; this is the one colour both surfaces share.
 * Kept as the light-scheme value for the suites that import it; the rendered
 * style takes `colors.fillStrong` so dark mode gets the dark step.
 */
export const PRESSED_BG = palette.light.fillStrong;

/**
 * The keyboard ring's colour (KIN-MOBILE-001 §2). Visual only: the ring never
 * becomes a second accessibility element, and it paints on the row's own box
 * so the 56pt height does not move.
 */
export const FOCUS_RING = palette.light.focusRing;

/**
 * The selected row's tint (KIN-MOBILE-001 R3, KIN-CONTINUE-007). The signed
 * 820 frame paints the open row in its light blue selected fill:
 * `wash(blue, 0.08)` over the white row is rgb(235, 245, 255), within three
 * RGB units of the signed value. Dark takes a stronger wash so the tint reads
 * on the dark page while the title keeps >12:1 and the meta line >4.5:1
 * contrast (proven in the selection suite). Below 768 the split publishes no
 * selection, so the phone stack paints as before.
 */
export const SELECTED_WASH_ALPHA: Record<Scheme, number> = {
  light: 0.08,
  dark: 0.22,
};

/** The palette's two colour spellings, as channels. */
function channelsOf(color: string): [number, number, number] {
  const hex = /^#([0-9a-f]{6})$/i.exec(color);
  if (hex) {
    const n = parseInt(hex[1]!, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const rgb = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(color);
  if (!rgb) {
    throw new Error(`${color} is not a palette colour the row fill can composite`);
  }
  return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
}

/**
 * The selected row's opaque fill. A row style replaces its background rather
 * than layering over it, so a translucent `wash()` would let the page grey
 * show through and land ~30 RGB units off the signed fill; compositing the
 * wash over the row's own base keeps the signed value in both schemes.
 */
export function selectedRowFill(colors: Palette, scheme: Scheme): string {
  const washed = wash(colors.blue, SELECTED_WASH_ALPHA[scheme]);
  const rgba = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(washed);
  if (!rgba) throw new Error("wash() returned an unreadable fill");
  const alpha = Number(rgba[4]);
  const over: [number, number, number] = [
    Number(rgba[1]),
    Number(rgba[2]),
    Number(rgba[3]),
  ];
  const under = channelsOf(colors.bg);
  const painted = [0, 1, 2].map((i) =>
    Math.round(over[i]! * alpha + under[i]! * (1 - alpha)),
  );
  return `rgb(${painted[0]}, ${painted[1]}, ${painted[2]})`;
}

/**
 * The split's open task id, decoded. The selection reaches the list as a URL
 * segment (`app/list.tsx` and `app/thread/[id].tsx`), and a task id containing
 * a reserved character arrives escaped — `/` as `%2F` — while a row's id is
 * the decoded task id. Decoding once here lets a deep link or a pane switch
 * mark its row (KIN-MOBILE-001 R3); a malformed escape stays as it arrived so
 * the comparison never throws.
 */
function decodedSelection(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** The list header band, and the bottom tab bar the list sits above. */
export const LIST_HEADER_HEIGHT = 110;
export const BOTTOM_TAB_INSET = 64;

/** A provider that reports nothing is a device without a status-bar inset. */
const NO_INSETS: EdgeInsets = { top: 0, right: 0, bottom: 0, left: 0 };

/**
 * How long a failed scroll waits for the list to lay an off-window row out
 * before placing it again. One retry only; a newer move supersedes it.
 */
const SCROLL_RETRY_MS = 100;

/**
 * Whole rows one 820×1180 coarse-pointer screenful holds, computed from the
 * same constants the rows use. The signed floor is 10 (KIN-CONTINUE-007).
 */
export function rowsOnScreen(
  screenHeight: number,
  header = LIST_HEADER_HEIGHT,
  tabInset = BOTTOM_TAB_INSET,
): number {
  return Math.max(
    0,
    Math.floor((screenHeight - header - tabInset) / ROW_HEIGHT),
  );
}

type Entry =
  | { kind: "project"; deviceId: string; project: ProjectGroup }
  | { kind: "row"; row: ConversationRow };

type Section = { device: DeviceGroup; data: Entry[] };

/** The resume controller's reader-facing state, owned by the container. */
export type ResumeBandState = {
  status: "resuming" | "offline";
  onRetry: () => void;
};

export type ConversationListProps = {
  state: ListViewState;
  t: (key: string, params?: Record<string, string | number>) => string;
  onOpen: (taskId: string) => void;
  /** Open the draft (KIN-START-002); a device id preselects it. */
  onStart?: (deviceId?: string) => void;
  onRefresh: () => void;
  onToggleProject?: (deviceId: string, projectKey: string) => void;
  /** The current search term; the container owns it and the fold it makes. */
  query: string;
  onQueryChange: (next: string) => void;
  /**
   * The node's answer for the active term (KIN-MOBILE-001 §2 搜索). Present
   * only while a term is active: the page and the search are two flows, so
   * `state` keeps describing the page behind the search.
   */
  search?: ListSearchView;
  /** Ask the node again for the same term after a failed or offline search. */
  onSearchRetry?: () => void;
  /** The offset a remount starts at, and every scroll the reader makes. */
  initialOffset?: number;
  onScrollOffset?: (offset: number) => void;
  /** The row the ring is on when the list mounts (KIN-MOBILE-001 §2). */
  initialFocusId?: string;
  /** Every move of the ring, so the route can remember where the reader was. */
  onFocusChange?: (rowId: string) => void;
  /**
   * Bumped only when the list route itself regains focus (Back from a pushed
   * conversation). Distinct from the data epoch the container re-reads on: a
   * split open/switch/close is not a return and must not move the reader.
   */
  returnFocusEpoch?: number;
  /**
   * A network state, not a steady one: present only while the screen is
   * reconnecting or has given up. It draws above the list header and never
   * over a row.
   */
  resume?: ResumeBandState;
  /**
   * The stored Hub session was confirmed on a plaintext origin (ADR 0037 §4).
   * One honest line stays in the list header while that origin is in use; it
   * never blocks a row.
   */
  insecure?: boolean;
  /**
   * Ask the container for the page before the oldest loaded row. Absent on
   * the pre-session frame, where there is no controller to ask.
   */
  onLoadOlder?: () => void;
};

/**
 * The slice of React Native's key event this screen reads. `KeyDownEvent` is
 * assignable to it; the test renderer can deliver the same two fields without
 * a native key pipeline.
 */
type ListKeyEvent = {
  nativeEvent: { key: string };
  preventDefault?: () => void;
};

/**
 * The reconnect band. One control at most: while the refresh is in flight
 * there is nothing to press, and after it gives up the single retry is the
 * reader's one manual action (KIN-MOBILE-001 §8).
 */
function ResumeBand({
  resume,
  styles,
  t,
}: {
  resume: ResumeBandState;
  styles: Styles;
  t: ConversationListProps["t"];
}) {
  return (
    <View style={styles.resumeBand} testID="list-resume-band">
      <Text
        accessibilityLiveRegion="polite"
        // Android speaks the polite region; the offline state is also an
        // alert so iOS announces it and everyone hears the failure once.
        accessibilityRole={resume.status === "offline" ? "alert" : undefined}
        style={styles.resumeText}
      >
        {resume.status === "resuming"
          ? t("app.reconnecting")
          : t("pairing.unreachable")}
      </Text>
      {resume.status === "offline" ? (
        <Pressable
          accessibilityRole="button"
          onPress={resume.onRetry}
          style={styles.resumeRetry}
          testID="list-resume-retry"
        >
          <Text style={styles.resumeRetryText}>{t("pairing.retry")}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/**
 * The list's last row: the way past the first page (KIN-MOBILE-001 R3).
 *
 * Three states, one control at most: while an older page is in flight there
 * is nothing to press; after it fails the retry is the reader's one manual
 * action; a can-load page offers the button. An exhausted list draws nothing,
 * exactly as the web list hides its button. The button exists so a
 * keyboard/reader user can page without the scroll gesture `onEndReached`
 * needs, and it takes the signed ≥44pt floor like every other control.
 */
function OlderFooter({
  state,
  styles,
  t,
  onLoadOlder,
}: {
  state: ListViewState;
  styles: Styles;
  t: ConversationListProps["t"];
  onLoadOlder: () => void;
}) {
  // Exhausted (or never loaded): the web hides its button, and so does this
  // footer. A short page cleared `hasMore`.
  if (state.hasMore !== true) return null;
  if (state.loadingOlder === true) {
    return (
      <View style={styles.olderRow} testID="list-older-loading">
        <Text accessibilityLiveRegion="polite" style={styles.olderLoadingText}>
          {t("sessions.loadingOlder")}
        </Text>
      </View>
    );
  }
  const failed = state.olderError != null;
  return (
    <View style={styles.olderFooter}>
      {failed ? (
        <Text accessibilityRole="alert" style={styles.olderErrorText}>
          {t(errorKey(state.olderError))}
        </Text>
      ) : null}
      <Pressable
        accessibilityRole="button"
        onPress={onLoadOlder}
        style={({ pressed }) => [
          styles.olderButton,
          pressed && styles.olderButtonPressed,
        ]}
        testID="list-older"
      >
        <Text style={styles.olderText}>
          {failed ? t("pairing.retry") : t("sessions.loadOlder")}
        </Text>
      </Pressable>
    </View>
  );
}

/**
 * The row's status mark: a View-drawn shape and a token colour, never an icon
 * font or a new dependency (KIN-MOBILE-002 R3). Decorative by contract — the
 * row's spoken name already carries the signed status word — so the whole
 * slot hides itself from the screen reader.
 */
function RowMark({
  mark,
  colors,
  styles,
}: {
  mark: RowMarkState;
  colors: Palette;
  styles: Styles;
}) {
  // The tone is the fill pigment; `muted` is the design's grey step.
  const tone =
    mark.tone === "blue"
      ? colors.blue
      : mark.tone === "orange"
        ? colors.orange
        : mark.tone === "red"
          ? colors.red
          : colors.muted;
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={styles.markSlot}
      testID="row-mark"
    >
      {mark.shape === "dot" ? (
        <View
          style={{ backgroundColor: tone, borderRadius: 999, height: 8, width: 8 }}
          testID="mark-dot"
        />
      ) : mark.shape === "square" ? (
        <View
          style={{ backgroundColor: tone, borderRadius: 2, height: 8, width: 8 }}
          testID="mark-square"
        />
      ) : mark.shape === "triangle" ? (
        // A zero-width box whose bottom border is the triangle; a View border
        // is how RN draws a shape without an asset.
        <View
          style={{
            borderBottomColor: tone,
            borderBottomWidth: 8,
            borderLeftColor: "transparent",
            borderLeftWidth: 5,
            borderRightColor: "transparent",
            borderRightWidth: 5,
            height: 0,
            width: 0,
          }}
          testID="mark-triangle"
        />
      ) : null}
    </View>
  );
}

/**
 * The list's shape before its first answer: one device heading bar and three
 * row bars. The bars are decorative and are neither rows nor accessible stops;
 * the one spoken word is the container's label (KIN-MOBILE-001 §2 慢 and
 * 键盘与焦点: every real row is one stop, a bar is none).
 */
function ListSkeleton({ styles, t }: { styles: Styles; t: ConversationListProps["t"] }) {
  return (
    <View
      accessible
      accessibilityLabel={t("sessions.loading")}
      testID="list-skeleton"
    >
      <View style={styles.skeletonHeading} testID="list-skeleton-heading" />
      {[0, 1, 2].map((bar) => (
        <View key={bar} style={styles.skeletonRow} testID="list-skeleton-row" />
      ))}
    </View>
  );
}

/** The catalogue sentence for a failed read, by transport reason. */
function errorKey(reason: ListViewState["olderError"]): string {
  switch (reason) {
    case "expired":
      return "pairing.expired";
    case "rejected":
      return "pairing.rejected";
    case "offline":
      return "pairing.deviceOffline";
    case "unreachable":
      return "pairing.unreachable";
    default:
      return "sessions.loadErrorHint";
  }
}

/**
 * The search's one sentence, by the cause the transport reported. `status`
 * only says the search failed; `error` says whether the phone or the node is
 * the one to fix (R-rn-offline-nits). `isDisconnected` deliberately shares
 * `offline` between both network causes, so the status vocabulary cannot
 * answer this. A refusal the reader cannot act on differently (expired link,
 * rejected request) keeps the generic load-failed sentence, as #959 left it.
 */
function searchErrorKey(search: ListSearchView): string {
  switch (search.error) {
    case "offline":
      return "pairing.deviceOffline";
    case "unreachable":
      return "pairing.nodeUnreachable";
    default:
      return "sessions.loadError";
  }
}

function sectionsOf(groups: readonly DeviceGroup[]): Section[] {
  return groups.map((device) => {
    const data: Entry[] = [];
    for (const project of device.projects) {
      data.push({ kind: "project", deviceId: device.id, project });
      if (!project.open) continue;
      for (const row of project.rows) data.push({ kind: "row", row });
    }
    return { device, data };
  });
}

/**
 * Where a row sits for `scrollToLocation`: its section and its item index in
 * that section's data. Project headings occupy item indices too, so a row is
 * not at its position among rows alone.
 */
function locateRow(
  sections: readonly Section[],
  rowId: string,
): { sectionIndex: number; itemIndex: number } | null {
  for (let sectionIndex = 0; sectionIndex < sections.length; sectionIndex += 1) {
    const itemIndex = sections[sectionIndex]!.data.findIndex(
      (entry) => entry.kind === "row" && entry.row.id === rowId,
    );
    if (itemIndex !== -1) return { sectionIndex, itemIndex };
  }
  return null;
}

export default function ConversationList({
  state,
  t,
  onOpen,
  onStart,
  onRefresh,
  onToggleProject,
  query,
  onQueryChange,
  search,
  onSearchRetry,
  initialOffset = 0,
  onScrollOffset,
  initialFocusId = "",
  onFocusChange,
  returnFocusEpoch = 0,
  resume,
  insecure = false,
  onLoadOlder,
}: ConversationListProps) {
  // The device's own insets, read by the list so both presentations agree: a
  // missing provider is a device that reports none, exactly as the
  // conversation header reads it (`ConversationView.tsx:776`).
  const insets = useContext(SafeAreaInsetsContext) ?? NO_INSETS;
  const { colors, scheme } = useTheme();
  const styles = useMemo(() => makeStyles(colors, scheme), [colors, scheme]);
  // The split's open conversation, or null outside split mode. The list is an
  // opaque node to `SplitListLayout`, so the context is the one seam that
  // carries the pane's id to the rows (KIN-MOBILE-001 R3). The URL segment is
  // decoded once here: a row compares against the task id, not its escape.
  const splitSelectionSegment = useSplitSelection();
  const splitSelection =
    splitSelectionSegment === null
      ? null
      : decodedSelection(splitSelectionSegment);
  // A query is its own flow (KIN-MOBILE-001 §2 搜索): the container hands the
  // node's search view down, or — for a pure caller that only narrows the
  // page — no search at all. The project headings a search opened are not the
  // reader's folds, so toggling them during a search would write a fold
  // nobody can see.
  const searching = query.trim() !== "";
  const searchActive = searching && search !== undefined;
  // The rows the reader sees: the node's matches while a term is active, the
  // page otherwise. The page's own state keeps describing the page behind it.
  const shownGroups = searchActive ? search!.groups : state.groups;
  // An empty device (`includeEmptyDevices`) still yields a section, and a
  // SectionList with sections never draws `ListEmptyComponent` — so an empty
  // read would show a bare heading instead of the empty/offline words.
  const hasRows = shownGroups.some((device) => device.count > 0);
  const sections = hasRows ? sectionsOf(shownGroups) : [];
  // Nothing to show yet: no answer has landed and there is no cached page.
  // A page being refreshed keeps its rows and draws no skeleton (TASTE 15).
  // A search obeys the same rule: a newer term keeps the matches already
  // painted, and only a term with nothing to show is the loading shape.
  const searchPending =
    searchActive && (search!.status === "idle" || search!.status === "loading");
  const searchFailed =
    searchActive && (search!.status === "failed" || search!.status === "offline");
  const firstLoad =
    (!searchActive && state.status === "loading" && !hasRows) ||
    (searchPending && !hasRows);
  const listRef = useRef<SectionList<Entry, Section>>(null);
  const restored = useRef(false);
  // The visible conversation rows in paint order. Project headings are not
  // rows: the arrows skip them and Enter on one does nothing.
  const rowIds = sections.flatMap((section) =>
    section.data.flatMap((entry) =>
      entry.kind === "row" ? [entry.row.id] : [],
    ),
  );
  // The ring's row. A row that a fold or a query hides keeps the id: no ring
  // is drawn while it is gone, and it comes back when the row does.
  const [focusedId, setFocusedId] = useState(initialFocusId);
  // While the caret is in the search field the arrows belong to the text.
  const [searchFocused, setSearchFocused] = useState(false);
  // The row the last keyboard move asked the list to reveal. A failed scroll
  // retries against it, and a newer move replaces it (AGENTS.md rule 11).
  const pendingScroll = useRef<{
    sectionIndex: number;
    itemIndex: number;
  } | null>(null);
  // The row nodes a return can move the reader to. SectionList paints only
  // the rows near the viewport, so the ringed row may not be committed yet.
  const rowRefs = useRef(new Map<string, PressableInstance>());
  // The row a return is still waiting to see painted. Its ref callback is the
  // only signal that the row exists now: no timer, no retry loop (AGENTS §13).
  const pendingReturn = useRef<string | null>(null);
  // The epoch this list mounted with is the baseline: only a later change is a
  // return, so the first paint (including a restored ring) moves nothing.
  const returnBaseline = useRef(returnFocusEpoch);
  // A draft return lands on the entry that opened it, never on a row.
  const headerStartRef = useRef<PressableInstance | null>(null);
  const deviceStartRefs = useRef(new Map<string, PressableInstance>());
  const startReturn = useRef<string | null>(null);

  // KIN-MOBILE-001 §2「返回时焦点回到那一行」: when the route reports that the
  // list itself regained focus, move the reader once to the row the ring is on.
  // The split's data-only epoch never reaches this prop, so opening, switching
  // or closing the conversation beside the list cannot steal the reader.
  useEffect(() => {
    if (returnBaseline.current === returnFocusEpoch) return;
    returnBaseline.current = returnFocusEpoch;
    // The draft's return runs before the row rule: it ringed no row.
    const fromStart = startReturn.current;
    if (fromStart !== null) {
      startReturn.current = null;
      const node =
        fromStart === "header"
          ? headerStartRef.current
          : (deviceStartRefs.current.get(fromStart) ?? null);
      if (node !== null) {
        focusNode({ current: node });
        return;
      }
    }
    // A deep link straight into a conversation never had an originating row:
    // nothing to return to, and the first row is not it.
    if (focusedId === "") return;
    const node = rowRefs.current.get(focusedId);
    if (node == null) {
      pendingReturn.current = focusedId;
      return;
    }
    pendingReturn.current = null;
    focusNode({ current: node });
  }, [returnFocusEpoch, focusedId]);

  /**
   * A reader action that moves them off the rows drops a return still waiting
   * for its row to paint: a focus move that lands later would steal them from
   * wherever they are now (AGENTS.md rule 11).
   */
  const dropPendingReturn = () => {
    pendingReturn.current = null;
    startReturn.current = null;
  };

  const focusRow = (rowId: string, scroll = false) => {
    if (rowId === focusedId) return;
    // A newer move supersedes a return still waiting for its row to paint.
    dropPendingReturn();
    setFocusedId(rowId);
    onFocusChange?.(rowId);
    if (!scroll) return;
    // The list is virtualized: a row past the fold is painted nowhere, so the
    // ring would be invisible and Enter would open a row the reader cannot
    // see. Reveal the row the ring lands on.
    const where = locateRow(sections, rowId);
    if (where === null) return;
    pendingScroll.current = where;
    listRef.current?.scrollToLocation({
      ...where,
      animated: true,
      viewPosition: 0.5,
    });
  };

  const handleKeyDown = (event: ListKeyEvent) => {
    if (searchFocused) return;
    const key = event?.nativeEvent?.key;
    if (typeof key !== "string" || !isRowKey(key)) return;
    // A handled key never scrolls the list or moves the caret instead.
    event?.preventDefault?.();
    if (key === "Enter") {
      const target = openRow(rowIds, focusedId);
      if (target !== null) {
        // The list is leaving for the conversation: a return still waiting
        // for a row must not land behind it (AGENTS.md rule 11).
        dropPendingReturn();
        onOpen(target);
      }
      return;
    }
    focusRow(moveRow(rowIds, focusedId, key), true);
  };

  return (
    <View style={styles.screen} testID="list-root">
      {/*
        The navigation bar is pinned: the list's title and its one search box
        stay put while the grouped rows scroll under them. This round ships the
        static large-title variant — no collapse-on-scroll tracking.
      */}
      <View
        style={[styles.navBar, { paddingTop: headerTopInset(insets.top) }]}
        testID="list-nav"
      >
        <View style={styles.navTopRow}>
          <Text accessibilityRole="header" style={styles.navTitle}>
            {t("nav.sessions")}
          </Text>
          {onStart ? (
            <Pressable
              accessibilityLabel={t("start.entry")}
              accessibilityRole="button"
              onPress={() => {
                dropPendingReturn();
                startReturn.current = "header";
                onStart();
              }}
              ref={headerStartRef}
              style={({ pressed }) => [
                styles.startEntry,
                pressed && styles.startPrimaryPressed,
              ]}
              testID="list-start"
            >
              <Text style={styles.startGlyph}>
                {"＋ "}
                {t("start.entryShort")}
              </Text>
            </Pressable>
          ) : null}
        </View>
        <View style={styles.searchField} testID="list-search-field">
          <TextInput
            accessibilityLabel={t("sessions.searchPlaceholder")}
            autoCapitalize="none"
            autoCorrect={false}
            onChangeText={(next) => {
              // A query the reader is typing changes which rows can paint;
              // a return waiting for one of them is no longer their context.
              dropPendingReturn();
              onQueryChange(next);
            }}
            onBlur={() => setSearchFocused(false)}
            onFocus={() => {
              dropPendingReturn();
              setSearchFocused(true);
            }}
            placeholder={t("sessions.searchPlaceholder")}
            placeholderTextColor={colors.muted}
            returnKeyType="search"
            style={styles.searchInput}
            testID="list-search"
            value={query}
          />
          {query === "" ? null : (
            <Pressable
              accessibilityLabel={t("common.clear")}
              accessibilityRole="button"
              onPress={() => onQueryChange("")}
              style={styles.searchClear}
              testID="list-search-clear"
            >
              <Text style={styles.searchClearText}>{"×"}</Text>
            </Pressable>
          )}
        </View>
      </View>
      {/*
        The network band sits in the column above the scroll view, so it
        pushes the rows down instead of covering one (KIN-MOBILE-002 R3).
      */}
      {resume ? <ResumeBand resume={resume} styles={styles} t={t} /> : null}
      {/*
        The list keeps its existing indentation: the rows below are the same
        SectionList in a new column, and a whitespace-only re-indent would bury
        the row diff a reviewer has to read.
      */}
    <SectionList<Entry, Section>
      ref={listRef}
      // The handler seam, and the pure map behind it, are landed here; RN
      // 0.88.1 delivers key-down to Views only on Android and only with the
      // native `enableKeyEvents` flag, which no app-level prop turns on. A
      // native key source (or a future RN) drives this path; see the PR body.
      onKeyDown={handleKeyDown}
      onScrollToIndexFailed={(info) => {
        // The row is past the rendered window, so it has no measured frame:
        // jump near its estimated offset, then place it once it is laid out.
        listRef.current
          ?.getScrollResponder()
          ?.scrollTo({ y: info.averageItemLength * info.index, animated: false });
        const target = pendingScroll.current;
        if (target === null) return;
        setTimeout(() => {
          if (pendingScroll.current !== target) return;
          listRef.current?.scrollToLocation({
            ...target,
            animated: true,
            viewPosition: 0.5,
          });
        }, SCROLL_RETRY_MS);
      }}
      sections={sections}
      style={styles.screen}
      // iOS takes the restored offset before content lays out; the scroll
      // responder below covers the platforms that ignore it.
      contentOffset={{ x: 0, y: initialOffset }}
      onContentSizeChange={() => {
        if (restored.current || initialOffset === 0) return;
        restored.current = true;
        listRef.current
          ?.getScrollResponder()
          ?.scrollTo({ x: 0, y: initialOffset, animated: false });
      }}
      onScroll={(event) => onScrollOffset?.(event.nativeEvent.contentOffset.y)}
      scrollEventThrottle={16}
      // `'handled'`, not `'always'`: a tap a row handles opens it with the
      // keyboard still up, while a tap on empty space still dismisses.
      keyboardShouldPersistTaps="handled"
      testID="list-scroller"
      // Reaching the end asks for the page before the oldest row. The model
      // is the guard (in-flight, exhausted, a narrowing query); the screen
      // only reports the gesture.
      onEndReached={() => onLoadOlder?.()}
      onEndReachedThreshold={0.2}
      keyExtractor={(item) =>
        item.kind === "project"
          ? `project:${item.deviceId}:${item.project.key}`
          : `row:${item.row.id}`
      }
      renderSectionHeader={({ section }) => (
        <View style={styles.deviceHeading} testID={`device:${section.device.id}`}>
          <View style={styles.deviceIdentity}>
            <View
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              style={[
                styles.deviceStatusDot,
                {
                  backgroundColor: section.device.online
                    ? colors.green
                    : colors.muted,
                },
              ]}
              testID={`device-status:${section.device.id}`}
            />
            <Text accessibilityRole="header" style={styles.deviceLabel}>
              {section.device.label}
            </Text>
          </View>
          <View style={styles.deviceActions}>
            <Text style={styles.deviceCount}>{section.device.count}</Text>
            {section.device.online ? null : (
              <Text style={styles.deviceOffline}>{t("start.offline")}</Text>
            )}
            {onStart ? (
              <Pressable
                accessibilityLabel={t("start.deviceEntry")}
                accessibilityRole="button"
                accessibilityState={{ disabled: !section.device.online }}
                disabled={!section.device.online}
                onPress={() => {
                  dropPendingReturn();
                  startReturn.current = section.device.id;
                  onStart(section.device.id);
                }}
                ref={(node) => {
                  if (node === null) {
                    deviceStartRefs.current.delete(section.device.id);
                    return;
                  }
                  deviceStartRefs.current.set(section.device.id, node);
                }}
                style={({ pressed }) => [
                  styles.deviceStart,
                  pressed && section.device.online && styles.startPressed,
                ]}
                testID={`device-start:${section.device.id}`}
              >
                <Text
                  style={[
                    styles.deviceStartText,
                    section.device.online ? null : styles.deviceStartOff,
                  ]}
                >
                  {t("start.deviceEntry")}
                </Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      )}
      renderItem={({ item, index, section }) => {
        const firstEntry = index === 0;
        const lastEntry = index === section.data.length - 1;
        if (item.kind === "project") {
          return (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{
                expanded: item.project.open,
                disabled: searching,
              }}
              disabled={searching}
              onPress={() => {
                // The reader folded or unfolded a project; a return that was
                // waiting for a hidden row must not land after that.
                dropPendingReturn();
                onToggleProject?.(item.deviceId, item.project.key);
              }}
              style={({ pressed }) => [
                styles.project,
                firstEntry && styles.groupFirst,
                lastEntry && styles.groupLast,
                pressed && styles.projectPressed,
              ]}
              testID={`project:${item.project.key}`}
            >
              <Text style={styles.projectLabel}>
                {item.project.open ? "▾" : "▸"} {item.project.label}
              </Text>
            </Pressable>
          );
        }
        const { row } = item;
        const meta = [
          row.agentId,
          row.timeLabel,
          row.statusKey ? t(row.statusKey) : null,
        ]
          .filter((part): part is string => Boolean(part))
          .join(" · ");
        // The row button is one accessible element; a child's label is never
        // read while the row has focus, so the count joins the row's words.
        const pendingLabel =
          row.pending > 0
            ? t("sessions.pendingApprovals", { count: row.pending })
            : null;
        const focused = row.id === focusedId;
        // The split's open conversation (KIN-MOBILE-001 R3): a fill plus a
        // spoken selected state. Distinct from `focused`, the keyboard ring.
        const selected = row.id === splitSelection;
        // The design's shape + colour mark (KIN-MOBILE-002 R3): decorative,
        // because the row's spoken name already carries the status word.
        const mark = rowMark(row);
        // An iOS grouped list closes the group on its last row: no separator
        // follows the last conversation row of a device section (a folded
        // project heading may still follow it).
        const lastRow = !section.data
          .slice(index + 1)
          .some((entry) => entry.kind === "row");
        return (
          <Pressable
            accessibilityLabel={[row.title, meta, pendingLabel]
              .filter(Boolean)
              .join(" · ")}
            accessibilityRole="button"
            accessibilityState={selected ? { selected: true } : undefined}
            ref={(node) => {
              if (node === null) {
                rowRefs.current.delete(row.id);
                return;
              }
              rowRefs.current.set(row.id, node);
              // A return that landed before this row was painted waits here;
              // the first committed ref is the row's arrival.
              if (pendingReturn.current !== row.id) return;
              pendingReturn.current = null;
              focusNode({ current: node });
            }}
            onPress={() => {
              // A tapped row is where the reader left the list, so the ring
              // rests there when they come back. `focusRow` drops a waiting
              // return too, but tapping the row already ringed early-returns.
              dropPendingReturn();
              focusRow(row.id);
              onOpen(row.id);
            }}
            style={({ pressed }) => [
              styles.row,
              firstEntry && styles.groupFirst,
              lastEntry && styles.groupLast,
              selected && styles.rowSelected,
              pressed && styles.rowPressed,
              focused && styles.rowFocused,
            ]}
            testID={`row:${row.id}`}
          >
            <View style={styles.titleRow}>
              <RowMark mark={mark} colors={colors} styles={styles} />
              <Text numberOfLines={1} style={styles.title}>
                {row.title}
              </Text>
            </View>
            <View style={styles.metaLine}>
              <Text numberOfLines={1} style={styles.meta}>
                {meta}
              </Text>
              {pendingLabel ? (
                <Text accessibilityLabel={pendingLabel} style={styles.pending}>
                  {row.pending}
                </Text>
              ) : null}
            </View>
            {lastRow ? null : (
              <View style={styles.hairline} testID={`hairline:${row.id}`} />
            )}
          </Pressable>
        );
      }}
      ListHeaderComponent={
        <View>
          {/*
            ADR 0037 §4: a plaintext Hub stays visibly marked while its
            session is in use. It is a line in the header, in flow above the
            first row, never an overlay and never a block.
          */}
          {insecure ? (
            <Text
              accessibilityRole="alert"
              style={styles.insecureMarker}
              testID="list-insecure-marker"
            >
              {t("pairing.hubPlaintextMarker")}
            </Text>
          ) : null}
          {/*
            While the resume band is up it is the one band: the list's own
            failure line would repeat the same sentence with a second retry.
          */}
          {!resume &&
          !searchActive &&
          hasRows &&
          (state.status === "failed" || state.status === "offline") ? (
            <View style={styles.banner}>
              <Text accessibilityRole="alert" style={styles.bannerText}>
                {t(errorKey(state.error))}
              </Text>
              <Pressable
                accessibilityRole="button"
                onPress={onRefresh}
                style={styles.retry}
              >
                <Text style={styles.retryText}>{t("pairing.retry")}</Text>
              </Pressable>
            </View>
          ) : null}
          {/*
            A search that failed beside its own matches: the rows stay, and
            one sentence names the moment. The page's banner stays out of it —
            while a term is active the search is the one status (TASTE 15).
          */}
          {searchActive && searchFailed && hasRows ? (
            <View style={styles.banner}>
              <Text accessibilityRole="alert" style={styles.bannerText}>
                {t(searchErrorKey(search!))}
              </Text>
              <Pressable
                accessibilityLabel={t("pairing.retry")}
                accessibilityRole="button"
                onPress={onSearchRetry}
                style={styles.retry}
                testID="list-search-retry"
              >
                <Text style={styles.retryText}>{t("pairing.retry")}</Text>
              </Pressable>
            </View>
          ) : null}
          {/* The first frame is the list's own shape, under its header. */}
          {firstLoad ? <ListSkeleton styles={styles} t={t} /> : null}
        </View>
      }
      ListEmptyComponent={firstLoad ? undefined : (
        <View style={styles.empty}>
          {searchActive ? (
            searchFailed ? (
              // The node did not answer the term: the search failed, never the
              // list. One sentence and one retry (TASTE 15).
              <>
                <Text accessibilityRole="alert" style={styles.emptyTitle}>
                  {t(searchErrorKey(search!))}
                </Text>
                <Pressable
                  accessibilityLabel={t("pairing.retry")}
                  accessibilityRole="button"
                  onPress={onSearchRetry}
                  style={styles.retry}
                  testID="list-search-retry"
                >
                  <Text style={styles.retryText}>{t("pairing.retry")}</Text>
                </Pressable>
              </>
            ) : search!.status === "ready" ? (
              // The node answered and the term found nothing. Saying "no
              // chats" would blame the account for the reader's search.
              <Text style={styles.emptyTitle}>
                {t("sessions.searchEmpty", { query: search!.query })}
              </Text>
            ) : null
          ) : state.status === "empty" ? (
            // The empty list names the state and where a chat comes from
            // (KIN-MOBILE-001 §2 空), then points at the header's 新建
            // (KIN-START-002 §1), in the catalogue's own words.
            <>
              <Text style={styles.emptyTitle}>{t("sessions.empty")}</Text>
              <Text style={styles.emptyHint}>{t("sessions.deviceEmpty")}</Text>
              {onStart ? (
                <Text style={styles.emptyHint}>{t("start.emptyHint")}</Text>
              ) : null}
            </>
          ) : state.status === "failed" || state.status === "offline" ? (
            resume ? (
              // The band already carries the reason and the one retry; with no
              // cached rows this repeats neither. While the series is still
              // running the empty screen is loading, not failed (KIN-MOBILE-001
              // §8: no cache shows a loading state, not an error).
              <>
                <Text style={styles.emptyTitle}>
                  {resume.status === "resuming"
                    ? t("sessions.loading")
                    : t("sessions.loadError")}
                </Text>
                {/*
                  The band's offline sentence is the generic network one; a
                  refused token or link needs its own signed words, and this is
                  the only place they can appear with no rows cached.
                */}
                {resume.status === "offline" &&
                state.error !== null &&
                !isDisconnected(state.error) ? (
                  <Text style={styles.emptyHint}>{t(errorKey(state.error))}</Text>
                ) : null}
              </>
            ) : (
              <>
                <Text accessibilityRole="alert" style={styles.emptyTitle}>
                  {t("sessions.loadError")}
                </Text>
                <Text style={styles.emptyHint}>{t(errorKey(state.error))}</Text>
                <Pressable
                  accessibilityRole="button"
                  onPress={onRefresh}
                  style={styles.retry}
                >
                  <Text style={styles.retryText}>{t("pairing.retry")}</Text>
                </Pressable>
              </>
            )
          ) : searching ? (
            // The page is fine; the query simply has no row. Saying "no
            // chats" here would blame the account for the reader's filter.
            <Text style={styles.emptyTitle}>
              {t("sessions.searchEmpty", { query: query.trim() })}
            </Text>
          ) : null}
        </View>
      )}
      onRefresh={onRefresh}
      refreshing={state.status === "loading"}
      stickySectionHeadersEnabled={false}
      ListFooterComponent={
        // The footer continues the first page. A query narrows the loaded
        // rows only (server-side search is its own story), so "load older"
        // under a search would page something the filter never sees.
        searching || onLoadOlder == null ? undefined : (
          <OlderFooter
            onLoadOlder={onLoadOlder}
            state={state}
            styles={styles}
            t={t}
          />
        )
      }
    />
    </View>
  );
}

const makeStyles = (colors: Palette, scheme: Scheme) => StyleSheet.create({
  screen: {
    // The window backdrop: grouped surfaces sit on it, the rows on `bg`.
    backgroundColor: colors.page,
    flex: 1,
  },
  banner: {
    alignItems: "center",
    backgroundColor: wash(colors.orange, 0.15),
    flexDirection: "row",
    gap: 12,
    minHeight: ROW_MIN_HEIGHT,
    paddingHorizontal: 16,
  },
  bannerText: {
    color: colors.orangeInk,
    flex: 1,
    fontSize: 14,
  },
  deviceActions: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
  },
  deviceCount: {
    color: colors.muted,
    fontSize: 13,
  },
  deviceOffline: {
    color: colors.orangeInk,
    fontSize: 13,
  },
  deviceStart: {
    alignItems: "center",
    justifyContent: "center",
    // The signed touch floor, on the heading's one control.
    minHeight: ROW_MIN_HEIGHT,
    minWidth: ROW_MIN_HEIGHT,
  },
  deviceStartOff: {
    color: colors.muted,
  },
  deviceStartText: {
    color: colors.blueInk,
    fontSize: 15,
    fontWeight: "600",
  },
  deviceIdentity: {
    alignItems: "center",
    flexDirection: "row",
    gap: 7,
  },
  deviceStatusDot: {
    borderRadius: 4,
    height: 8,
    width: 8,
  },
  deviceHeading: {
    alignItems: "center",
    // The group's heading sits on the page, not on the rows' surface.
    backgroundColor: colors.page,
    flexDirection: "row",
    justifyContent: "space-between",
    minHeight: ROW_MIN_HEIGHT,
    paddingHorizontal: 16,
  },
  deviceLabel: {
    color: colors.secondary,
    fontSize: 13,
    fontWeight: "700",
    letterSpacing: 0.6,
    textTransform: "uppercase",
  },
  empty: {
    alignItems: "center",
    gap: 8,
    padding: 24,
  },
  emptyHint: {
    color: colors.muted,
    fontSize: 14,
    textAlign: "center",
  },
  emptyTitle: {
    color: colors.text,
    fontSize: 16,
    fontWeight: "600",
  },
  insecureMarker: {
    // The same status wash the offline banner uses; the line names the risk
    // without taking the screen over.
    backgroundColor: wash(colors.orange, 0.15),
    color: colors.orangeInk,
    fontSize: 13,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  meta: {
    color: colors.muted,
    flex: 1,
    fontSize: 13,
  },
  metaLine: {
    alignItems: "center",
    flexDirection: "row",
    gap: 8,
    // The second line starts on the title's own left edge, past the mark.
    paddingLeft: MARK_SLOT_WIDTH + MARK_GAP,
  },
  pending: {
    backgroundColor: colors.red,
    borderRadius: 10,
    color: colors.onStatus,
    fontSize: 12,
    fontWeight: "700",
    minWidth: 20,
    overflow: "hidden",
    paddingHorizontal: 6,
    paddingVertical: 1,
    textAlign: "center",
  },
  project: {
    backgroundColor: colors.bg,
    justifyContent: "center",
    marginHorizontal: 16,
    minHeight: ROW_MIN_HEIGHT,
    // The group's rounded ends clip a pressed fill to the 14pt corners.
    overflow: "hidden",
    paddingHorizontal: 16,
  },
  projectPressed: {
    backgroundColor: colors.fillStrong,
  },
  projectLabel: {
    color: colors.text,
    fontSize: 15,
    fontWeight: "600",
  },
  retry: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: ROW_MIN_HEIGHT,
    minWidth: ROW_MIN_HEIGHT,
    paddingHorizontal: 12,
  },
  retryText: {
    color: colors.blueInk,
    fontSize: 15,
    fontWeight: "600",
  },
  navBar: {
    backgroundColor: colors.page,
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 6,
  },
  navTopRow: {
    alignItems: "center",
    flexDirection: "row",
    justifyContent: "space-between",
    minHeight: ROW_MIN_HEIGHT,
  },
  navTitle: {
    color: colors.text,
    ...type.largeTitle,
  },
  olderButton: {
    alignItems: "center",
    justifyContent: "center",
    // The signed touch floor, on the one control the footer offers.
    minHeight: ROW_MIN_HEIGHT,
    paddingHorizontal: 16,
  },
  olderButtonPressed: {
    backgroundColor: colors.fillStrong,
  },
  olderErrorText: {
    color: colors.orangeInk,
    fontSize: 13,
  },
  olderFooter: {
    alignItems: "center",
    gap: 4,
    paddingVertical: 8,
  },
  olderLoadingText: {
    color: colors.muted,
    fontSize: 15,
  },
  olderRow: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: ROW_MIN_HEIGHT,
    paddingHorizontal: 16,
  },
  olderText: {
    color: colors.blueInk,
    fontSize: 15,
    fontWeight: "600",
  },
  searchField: {
    alignItems: "center",
    backgroundColor: colors.elevated,
    borderRadius: 12,
    flexDirection: "row",
    minHeight: ROW_MIN_HEIGHT,
    paddingLeft: 12,
  },
  searchClear: {
    alignItems: "center",
    justifyContent: "center",
    // The signed touch floor, on the query's one control.
    minHeight: ROW_MIN_HEIGHT,
    minWidth: ROW_MIN_HEIGHT,
  },
  searchClearText: {
    color: colors.muted,
    fontSize: 22,
    lineHeight: 24,
  },
  startEntry: {
    alignItems: "center",
    backgroundColor: colors.blue,
    borderRadius: 22,
    justifyContent: "center",
    minHeight: ROW_MIN_HEIGHT,
    minWidth: ROW_MIN_HEIGHT,
    paddingHorizontal: 14,
  },
  startGlyph: {
    color: colors.onBrand,
    fontSize: 17,
    fontWeight: "700",
    lineHeight: 22,
  },
  startPressed: {
    backgroundColor: colors.fillStrong,
  },
  startPrimaryPressed: {
    opacity: 0.78,
  },
  searchInput: {
    color: colors.text,
    flex: 1,
    fontSize: 16,
    minHeight: ROW_MIN_HEIGHT,
    paddingRight: 8,
    paddingVertical: 8,
  },
  resumeBand: {
    alignItems: "center",
    // The network state is the design's orange band; it sits above the list
    // in the column and never paints over a row.
    backgroundColor: wash(colors.orange, 0.15),
    flexDirection: "row",
    gap: 12,
    minHeight: ROW_MIN_HEIGHT,
    paddingHorizontal: 16,
  },
  resumeRetry: {
    alignItems: "center",
    justifyContent: "center",
    // The signed touch floor, on the one control the band offers.
    minHeight: ROW_MIN_HEIGHT,
    minWidth: ROW_MIN_HEIGHT,
    paddingHorizontal: 12,
  },
  resumeRetryText: {
    color: colors.orangeInk,
    fontSize: 15,
    fontWeight: "600",
  },
  resumeText: {
    color: colors.orangeInk,
    flex: 1,
    fontSize: 14,
  },
  row: {
    // A row paints its own surface: it must not inherit the platform's white.
    backgroundColor: colors.bg,
    marginHorizontal: 16,
    // The visible separator is the inset hairline drawn below (a border
    // cannot be inset); the row keeps the token on its own box, which is the
    // separator the theme suite reads.
    borderBottomColor: colors.hairlineStrong,
    justifyContent: "center",
    // The design's ≥54pt grouped row; the whole box is the touch target.
    minHeight: ROW_HEIGHT,
    // A group's last entry (last row or folded project heading) carries the
    // card's 14pt corners; clipping keeps the focused ring inside them.
    overflow: "hidden",
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  groupFirst: {
    borderTopLeftRadius: 14,
    borderTopRightRadius: 14,
  },
  groupLast: {
    borderBottomLeftRadius: 14,
    borderBottomRightRadius: 14,
  },
  hairline: {
    backgroundColor: colors.hairlineStrong,
    bottom: 0,
    height: StyleSheet.hairlineWidth,
    // Inset to the row's text, the iOS grouped-list rule.
    left: 16,
    position: "absolute",
    right: 0,
  },
  markSlot: {
    alignItems: "center",
    justifyContent: "center",
    width: MARK_SLOT_WIDTH,
  },
  titleRow: {
    alignItems: "center",
    flexDirection: "row",
    gap: MARK_GAP,
  },
  rowPressed: {
    backgroundColor: colors.fillStrong,
  },
  rowSelected: {
    // The split's open conversation: the signed blue fill, painted under the
    // pressed step so a held row still answers the finger. It sets no
    // geometry, so the 44pt floor and the group's corners do not move.
    backgroundColor: selectedRowFill(colors, scheme),
  },
  rowFocused: {
    // A ring on the row's own box: the fixed height absorbs the border, so
    // neither ROW_HEIGHT nor the 44pt floor moves.
    borderColor: colors.focusRing,
    borderWidth: 2,
  },
  skeletonHeading: {
    backgroundColor: colors.fillStrong,
    borderRadius: 4,
    height: 12,
    marginHorizontal: 16,
    // The device heading's own band, so the shape holds its rhythm.
    marginVertical: (ROW_MIN_HEIGHT - 12) / 2,
    width: 96,
  },
  skeletonRow: {
    backgroundColor: colors.fillStrong,
    borderRadius: 4,
    height: 14,
    marginHorizontal: 16,
    // Centred in the signed row height the real rows will take.
    marginVertical: (ROW_HEIGHT - 14) / 2,
    width: "62%",
  },
  title: {
    color: colors.text,
    flexShrink: 1,
    ...type.navTitle,
  },
});

type Styles = ReturnType<typeof makeStyles>;
