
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

export const PRESSED_BG = palette.light.fillStrong;

export const FOCUS_RING = palette.light.focusRing;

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

const SCROLL_RETRY_MS = 100;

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
  returnFocusEpoch?: number;
  resume?: ResumeBandState;
  insecure?: boolean;
  onLoadOlder?: () => void;
};

type ListKeyEvent = {
  nativeEvent: { key: string };
  preventDefault?: () => void;
};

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
  const insets = useContext(SafeAreaInsetsContext) ?? NO_INSETS;
  const { colors, scheme } = useTheme();
  const styles = useMemo(() => makeStyles(colors, scheme), [colors, scheme]);
  const splitSelectionSegment = useSplitSelection();
  const splitSelection =
    splitSelectionSegment === null
      ? null
      : decodedSelection(splitSelectionSegment);
  const searching = query.trim() !== "";
  const searchActive = searching && search !== undefined;
  const shownGroups = searchActive ? search!.groups : state.groups;
  const hasRows = shownGroups.some((device) => device.count > 0);
  const sections = hasRows ? sectionsOf(shownGroups) : [];
  const searchPending =
    searchActive && (search!.status === "idle" || search!.status === "loading");
  const searchFailed =
    searchActive && (search!.status === "failed" || search!.status === "offline");
  const firstLoad =
    (!searchActive && state.status === "loading" && !hasRows) ||
    (searchPending && !hasRows);
  const listRef = useRef<SectionList<Entry, Section>>(null);
  const restored = useRef(false);
  const rowIds = sections.flatMap((section) =>
    section.data.flatMap((entry) =>
      entry.kind === "row" ? [entry.row.id] : [],
    ),
  );
  const [focusedId, setFocusedId] = useState(initialFocusId);
  // While the caret is in the search field the arrows belong to the text.
  const [searchFocused, setSearchFocused] = useState(false);
  const pendingScroll = useRef<{
    sectionIndex: number;
    itemIndex: number;
  } | null>(null);
  const rowRefs = useRef(new Map<string, PressableInstance>());
  const pendingReturn = useRef<string | null>(null);
  const returnBaseline = useRef(returnFocusEpoch);
  // A draft return lands on the entry that opened it, never on a row.
  const headerStartRef = useRef<PressableInstance | null>(null);
  const deviceStartRefs = useRef(new Map<string, PressableInstance>());
  const startReturn = useRef<string | null>(null);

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
    if (focusedId === "") return;
    const node = rowRefs.current.get(focusedId);
    if (node == null) {
      pendingReturn.current = focusedId;
      return;
    }
    pendingReturn.current = null;
    focusNode({ current: node });
  }, [returnFocusEpoch, focusedId]);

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
      onKeyDown={handleKeyDown}
      onScrollToIndexFailed={(info) => {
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
      keyboardShouldPersistTaps="handled"
      testID="list-scroller"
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
        const pendingLabel =
          row.pending > 0
            ? t("sessions.pendingApprovals", { count: row.pending })
            : null;
        const focused = row.id === focusedId;
        const selected = row.id === splitSelection;
        const mark = rowMark(row);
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
              if (pendingReturn.current !== row.id) return;
              pendingReturn.current = null;
              focusNode({ current: node });
            }}
            onPress={() => {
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
              <Text style={styles.emptyTitle}>
                {t("sessions.searchEmpty", { query: search!.query })}
              </Text>
            ) : null
          ) : state.status === "empty" ? (
            <>
              <Text style={styles.emptyTitle}>{t("sessions.empty")}</Text>
              <Text style={styles.emptyHint}>{t("sessions.deviceEmpty")}</Text>
              {onStart ? (
                <Text style={styles.emptyHint}>{t("start.emptyHint")}</Text>
              ) : null}
            </>
          ) : state.status === "failed" || state.status === "offline" ? (
            resume ? (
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
    borderBottomColor: colors.hairlineStrong,
    justifyContent: "center",
    // The design's ≥54pt grouped row; the whole box is the touch target.
    minHeight: ROW_HEIGHT,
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
    backgroundColor: selectedRowFill(colors, scheme),
  },
  rowFocused: {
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
