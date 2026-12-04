import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, SectionList, StyleSheet, Text, TextInput, View, type PressableInstance } from "react-native";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";
import { focusNode } from "../a11y/focus";
import { isDisconnected, transportReasonKey } from "../api/transport";
import type { Translate } from "../i18n";
import { useSplitSelection } from "../layout/splitSelection";
import { isRowKey, moveRow, openRow } from "../list/listKeys";
import type { ConversationRow, DeviceGroup, ListSearchView, ListViewState, ProjectGroup } from "../list/listModel";
import { rowMark, type RowMark as RowMarkState } from "../list/rowMark";
import { headerTopInset, NO_INSETS } from "../native/insets";
import { palette, rgbChannels, type, wash, type Palette, type Scheme } from "../theme/tokens";
import { useTheme } from "../theme/useTheme";
import { EmptyState, RetryButton, StatusDot } from "./ui";

export const ROW_MIN_HEIGHT = 44;
export const ROW_HEIGHT = 56;
export const MARK_SLOT_WIDTH = 10;
export const MARK_GAP = 8;
export const PRESSED_BG = palette.light.fillStrong;
export const FOCUS_RING = palette.light.focusRing;
export const SELECTED_WASH_ALPHA: Record<Scheme, number> = { light: 0.08, dark: 0.22 };
export const LIST_HEADER_HEIGHT = 110;
export const BOTTOM_TAB_INSET = 64;
const SCROLL_RETRY_MS = 100;

export function selectedRowFill(colors: Palette, scheme: Scheme): string {
  const washed = wash(colors.blue, SELECTED_WASH_ALPHA[scheme]);
  const rgba = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(washed);
  if (!rgba) throw new Error("wash() returned an unreadable fill");
  const alpha = Number(rgba[4]);
  const over = [Number(rgba[1]), Number(rgba[2]), Number(rgba[3])];
  const under = rgbChannels(colors.bg);
  const painted = [0, 1, 2].map((i) => Math.round(over[i]! * alpha + under[i]! * (1 - alpha)));
  return `rgb(${painted[0]}, ${painted[1]}, ${painted[2]})`;
}

export const rowsOnScreen = (screenHeight: number, header = LIST_HEADER_HEIGHT, tabInset = BOTTOM_TAB_INSET): number =>
  Math.max(0, Math.floor((screenHeight - header - tabInset) / ROW_HEIGHT));

const decodedSelection = (segment: string): string => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
};

type Entry = { kind: "project"; deviceId: string; project: ProjectGroup } | { kind: "row"; row: ConversationRow };
type Section = { device: DeviceGroup; data: Entry[] };
export type ResumeBandState = { status: "resuming" | "offline"; onRetry: () => void };

export type ConversationListProps = {
  state: ListViewState;
  t: Translate;
  onOpen: (taskId: string) => void;
  onStart?: (deviceId?: string) => void;
  onRefresh: () => void;
  onToggleProject?: (deviceId: string, projectKey: string) => void;
  query: string;
  onQueryChange: (next: string) => void;
  search?: ListSearchView;
  onSearchRetry?: () => void;
  initialOffset?: number;
  onScrollOffset?: (offset: number) => void;
  initialFocusId?: string;
  onFocusChange?: (rowId: string) => void;
  returnFocusEpoch?: number;
  resume?: ResumeBandState;
  insecure?: boolean;
  onLoadOlder?: () => void;
};

type ListKeyEvent = { nativeEvent: { key: string }; preventDefault?: () => void };

const errorKey = (reason: ListViewState["olderError"]): string =>
  transportReasonKey(reason, { fallback: "sessions.loadErrorHint" });

const searchErrorKey = (search: ListSearchView): string =>
  search.error === "offline"
    ? "pairing.deviceOffline"
    : search.error === "unreachable"
      ? "pairing.nodeUnreachable"
      : "sessions.loadError";

function RowMark({ mark, colors, styles }: { mark: RowMarkState; colors: Palette; styles: Styles }) {
  const tone = mark.tone === "blue" ? colors.blue : mark.tone === "orange" ? colors.orange : mark.tone === "red" ? colors.red : colors.muted;
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={styles.markSlot} testID="row-mark">
      {mark.shape === "dot" ? (
        <View style={{ backgroundColor: tone, borderRadius: 999, height: 8, width: 8 }} testID="mark-dot" />
      ) : mark.shape === "square" ? (
        <View style={{ backgroundColor: tone, borderRadius: 2, height: 8, width: 8 }} testID="mark-square" />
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

function sectionsOf(groups: readonly DeviceGroup[]): Section[] {
  return groups.map((device) => ({
    device,
    data: device.projects.flatMap((project): Entry[] => [
      { kind: "project", deviceId: device.id, project },
      ...(project.open ? project.rows.map((row): Entry => ({ kind: "row", row })) : []),
    ]),
  }));
}

function locateRow(sections: readonly Section[], rowId: string): { sectionIndex: number; itemIndex: number } | null {
  for (let sectionIndex = 0; sectionIndex < sections.length; sectionIndex += 1) {
    const itemIndex = sections[sectionIndex]!.data.findIndex((entry) => entry.kind === "row" && entry.row.id === rowId);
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
  const splitSegment = useSplitSelection();
  const splitSelection = splitSegment === null ? null : decodedSelection(splitSegment);
  const searching = query.trim() !== "";
  const searchActive = searching && search !== undefined;
  const shownGroups = searchActive ? search!.groups : state.groups;
  const hasRows = shownGroups.some((device) => device.count > 0);
  const sections = hasRows ? sectionsOf(shownGroups) : [];
  const searchPending = searchActive && (search!.status === "idle" || search!.status === "loading");
  const searchFailed = searchActive && (search!.status === "failed" || search!.status === "offline");
  const firstLoad = (!searchActive && state.status === "loading" && !hasRows) || (searchPending && !hasRows);
  const listRef = useRef<SectionList<Entry, Section>>(null);
  const restored = useRef(false);
  const rowIds = sections.flatMap((s) => s.data.flatMap((e) => (e.kind === "row" ? [e.row.id] : [])));
  const [focusedId, setFocusedId] = useState(initialFocusId);
  const [searchFocused, setSearchFocused] = useState(false);
  const pendingScroll = useRef<{ sectionIndex: number; itemIndex: number } | null>(null);
  const rowRefs = useRef(new Map<string, PressableInstance>());
  const pendingReturn = useRef<string | null>(null);
  const returnBaseline = useRef(returnFocusEpoch);
  const headerStartRef = useRef<PressableInstance | null>(null);
  const deviceStartRefs = useRef(new Map<string, PressableInstance>());
  const startReturn = useRef<string | null>(null);

  useEffect(() => {
    if (returnBaseline.current === returnFocusEpoch) return;
    returnBaseline.current = returnFocusEpoch;
    const fromStart = startReturn.current;
    if (fromStart !== null) {
      startReturn.current = null;
      const node = fromStart === "header" ? headerStartRef.current : (deviceStartRefs.current.get(fromStart) ?? null);
      if (node !== null) {
        focusNode({ current: node });
        return;
      }
    }
    if (focusedId === "") return;
    const node = rowRefs.current.get(focusedId);
    if (node == null) pendingReturn.current = focusedId;
    else {
      pendingReturn.current = null;
      focusNode({ current: node });
    }
  }, [returnFocusEpoch, focusedId]);

  const dropPendingReturn = () => {
    pendingReturn.current = null;
    startReturn.current = null;
  };

  const focusRow = (rowId: string, scroll = false) => {
    if (rowId === focusedId) return;
    dropPendingReturn();
    setFocusedId(rowId);
    onFocusChange?.(rowId);
    if (!scroll) return;
    const where = locateRow(sections, rowId);
    if (where === null) return;
    pendingScroll.current = where;
    listRef.current?.scrollToLocation({ ...where, animated: true, viewPosition: 0.5 });
  };

  const handleKeyDown = (event: ListKeyEvent) => {
    if (searchFocused) return;
    const key = event?.nativeEvent?.key;
    if (typeof key !== "string" || !isRowKey(key)) return;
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

  const headerBanner =
    searchActive && searchFailed && hasRows
      ? { text: t(searchErrorKey(search!)), onPress: onSearchRetry, testID: "list-search-retry", a11y: t("pairing.retry") }
      : !resume && !searchActive && hasRows && (state.status === "failed" || state.status === "offline")
        ? { text: t(errorKey(state.error)), onPress: onRefresh }
        : null;

  const renderEmpty = () => {
    if (searchActive) {
      if (searchFailed) {
        return (
          <View style={styles.empty}>
            <Text accessibilityRole="alert" style={styles.emptyTitle}>{t(searchErrorKey(search!))}</Text>
            {onSearchRetry ? (
              <RetryButton accessibilityLabel={t("pairing.retry")} label={t("pairing.retry")} onPress={onSearchRetry} style={styles.retry} testID="list-search-retry" textStyle={styles.retryText} />
            ) : null}
          </View>
        );
      }
      return search!.status === "ready" ? <EmptyState colors={colors} title={t("sessions.searchEmpty", { query: search!.query })} /> : undefined;
    }
    if (state.status === "empty") {
      return <EmptyState colors={colors} hints={[t("sessions.deviceEmpty"), onStart ? t("start.emptyHint") : null]} title={t("sessions.empty")} />;
    }
    if (state.status === "failed" || state.status === "offline") {
      if (resume) {
        const hint =
          resume.status === "offline" && state.error !== null && !isDisconnected(state.error) ? t(errorKey(state.error)) : null;
        return <EmptyState colors={colors} hints={[hint]} title={t(resume.status === "resuming" ? "sessions.loading" : "sessions.loadError")} />;
      }
      return (
        <View style={styles.empty}>
          <Text accessibilityRole="alert" style={styles.emptyTitle}>{t("sessions.loadError")}</Text>
          <Text style={styles.emptyHint}>{t(errorKey(state.error))}</Text>
          <RetryButton label={t("pairing.retry")} onPress={onRefresh} style={styles.retry} textStyle={styles.retryText} />
        </View>
      );
    }
    return searching ? <EmptyState colors={colors} title={t("sessions.searchEmpty", { query: query.trim() })} /> : undefined;
  };

  return (
    <View style={styles.screen} testID="list-root">
      <View style={[styles.navBar, { paddingTop: headerTopInset(insets.top) }]} testID="list-nav">
        <View style={styles.navTopRow}>
          <Text accessibilityRole="header" style={styles.navTitle}>{t("nav.sessions")}</Text>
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
              style={({ pressed }) => [styles.startEntry, pressed && styles.startPrimaryPressed]}
              testID="list-start"
            >
              <Text style={styles.startGlyph}>{`＋ ${t("start.entryShort")}`}</Text>
            </Pressable>
          ) : null}
        </View>
        <View style={styles.searchField} testID="list-search-field">
          <TextInput
            accessibilityLabel={t("sessions.searchPlaceholder")}
            autoCapitalize="none"
            autoCorrect={false}
            onBlur={() => setSearchFocused(false)}
            onChangeText={(next) => {
              dropPendingReturn();
              onQueryChange(next);
            }}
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
            <Pressable accessibilityLabel={t("common.clear")} accessibilityRole="button" onPress={() => onQueryChange("")} style={styles.searchClear} testID="list-search-clear">
              <Text style={styles.searchClearText}>{"×"}</Text>
            </Pressable>
          )}
        </View>
      </View>

      {resume ? (
        <View style={styles.banner} testID="list-resume-band">
          <Text accessibilityLiveRegion="polite" accessibilityRole={resume.status === "offline" ? "alert" : undefined} style={styles.bannerText}>
            {t(resume.status === "resuming" ? "app.reconnecting" : "pairing.unreachable")}
          </Text>
          {resume.status === "offline" ? (
            <RetryButton label={t("pairing.retry")} onPress={resume.onRetry} style={styles.retry} testID="list-resume-retry" textStyle={styles.bannerText} />
          ) : null}
        </View>
      ) : null}

      <SectionList<Entry, Section>
        contentOffset={{ x: 0, y: initialOffset }}
        keyExtractor={(item) => (item.kind === "project" ? `project:${item.deviceId}:${item.project.key}` : `row:${item.row.id}`)}
        keyboardShouldPersistTaps="handled"
        ListEmptyComponent={firstLoad ? undefined : renderEmpty()}
        ListFooterComponent={
          searching || onLoadOlder == null || state.hasMore !== true ? undefined : state.loadingOlder === true ? (
            <View style={styles.olderRow} testID="list-older-loading">
              <Text accessibilityLiveRegion="polite" style={styles.olderLoadingText}>{t("sessions.loadingOlder")}</Text>
            </View>
          ) : (
            <View style={styles.olderFooter}>
              {state.olderError != null ? <Text accessibilityRole="alert" style={styles.olderErrorText}>{t(errorKey(state.olderError))}</Text> : null}
              <Pressable accessibilityRole="button" onPress={onLoadOlder} style={({ pressed }) => [styles.olderButton, pressed && styles.fillPressed]} testID="list-older">
                <Text style={styles.olderText}>{t(state.olderError != null ? "pairing.retry" : "sessions.loadOlder")}</Text>
              </Pressable>
            </View>
          )
        }
        ListHeaderComponent={
          <View>
            {insecure ? (
              <Text accessibilityRole="alert" style={styles.insecureMarker} testID="list-insecure-marker">{t("pairing.hubPlaintextMarker")}</Text>
            ) : null}
            {headerBanner ? (
              <View style={styles.banner}>
                <Text accessibilityRole="alert" style={styles.bannerText}>{headerBanner.text}</Text>
                {headerBanner.onPress ? (
                  <RetryButton accessibilityLabel={headerBanner.a11y} label={t("pairing.retry")} onPress={headerBanner.onPress} style={styles.retry} testID={headerBanner.testID} textStyle={styles.retryText} />
                ) : null}
              </View>
            ) : null}
            {firstLoad ? (
              <View accessible accessibilityLabel={t("sessions.loading")} testID="list-skeleton">
                <View style={styles.skeletonHeading} testID="list-skeleton-heading" />
                {[0, 1, 2].map((bar) => (
                  <View key={bar} style={styles.skeletonRow} testID="list-skeleton-row" />
                ))}
              </View>
            ) : null}
          </View>
        }
        onContentSizeChange={() => {
          if (restored.current || initialOffset === 0) return;
          restored.current = true;
          listRef.current?.getScrollResponder()?.scrollTo({ x: 0, y: initialOffset, animated: false });
        }}
        onEndReached={() => onLoadOlder?.()}
        onEndReachedThreshold={0.2}
        onKeyDown={handleKeyDown}
        onRefresh={onRefresh}
        onScroll={(event) => onScrollOffset?.(event.nativeEvent.contentOffset.y)}
        onScrollToIndexFailed={(info) => {
          listRef.current?.getScrollResponder()?.scrollTo({ y: info.averageItemLength * info.index, animated: false });
          const target = pendingScroll.current;
          if (target === null) return;
          setTimeout(() => {
            if (pendingScroll.current === target) listRef.current?.scrollToLocation({ ...target, animated: true, viewPosition: 0.5 });
          }, SCROLL_RETRY_MS);
        }}
        ref={listRef}
        refreshing={state.status === "loading"}
        renderItem={({ item, index, section }) => {
          const firstEntry = index === 0;
          const lastEntry = index === section.data.length - 1;
          if (item.kind === "project") {
            return (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: item.project.open, disabled: searching }}
                disabled={searching}
                onPress={() => {
                  dropPendingReturn();
                  onToggleProject?.(item.deviceId, item.project.key);
                }}
                style={({ pressed }) => [styles.project, firstEntry && styles.groupFirst, lastEntry && styles.groupLast, pressed && styles.fillPressed]}
                testID={`project:${item.project.key}`}
              >
                <Text style={styles.projectLabel}>{`${item.project.open ? "▾" : "▸"} ${item.project.label}`}</Text>
              </Pressable>
            );
          }
          const { row } = item;
          const meta = [row.agentId, row.timeLabel, row.statusKey ? t(row.statusKey) : null].filter(Boolean).join(" · ");
          const pendingLabel = row.pending > 0 ? t("sessions.pendingApprovals", { count: row.pending }) : null;
          const focused = row.id === focusedId;
          const selected = row.id === splitSelection;
          const lastRow = !section.data.slice(index + 1).some((entry) => entry.kind === "row");
          return (
            <Pressable
              accessibilityLabel={[row.title, meta, pendingLabel].filter(Boolean).join(" · ")}
              accessibilityRole="button"
              accessibilityState={selected ? { selected: true } : undefined}
              onPress={() => {
                dropPendingReturn();
                focusRow(row.id);
                onOpen(row.id);
              }}
              ref={(node) => {
                if (node === null) {
                  rowRefs.current.delete(row.id);
                  return;
                }
                rowRefs.current.set(row.id, node);
                if (pendingReturn.current === row.id) {
                  pendingReturn.current = null;
                  focusNode({ current: node });
                }
              }}
              style={({ pressed }) => [
                styles.row,
                firstEntry && styles.groupFirst,
                lastEntry && styles.groupLast,
                selected && styles.rowSelected,
                pressed && styles.fillPressed,
                focused && styles.rowFocused,
              ]}
              testID={`row:${row.id}`}
            >
              <View style={styles.titleRow}>
                <RowMark colors={colors} mark={rowMark(row)} styles={styles} />
                <Text numberOfLines={1} style={styles.title}>{row.title}</Text>
              </View>
              <View style={styles.metaLine}>
                <Text numberOfLines={1} style={styles.meta}>{meta}</Text>
                {pendingLabel ? <Text accessibilityLabel={pendingLabel} style={styles.pending}>{row.pending}</Text> : null}
              </View>
              {lastRow ? null : <View style={styles.hairline} testID={`hairline:${row.id}`} />}
            </Pressable>
          );
        }}
        renderSectionHeader={({ section }) => (
          <View style={styles.deviceHeading} testID={`device:${section.device.id}`}>
            <View style={styles.deviceIdentity}>
              <StatusDot color={section.device.online ? colors.green : colors.muted} size={8} testID={`device-status:${section.device.id}`} />
              <Text accessibilityRole="header" style={styles.deviceLabel}>{section.device.label}</Text>
            </View>
            <View style={styles.deviceActions}>
              <Text style={styles.deviceCount}>{section.device.count}</Text>
              {section.device.online ? null : <Text style={styles.deviceOffline}>{t("start.offline")}</Text>}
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
                    if (node === null) deviceStartRefs.current.delete(section.device.id);
                    else deviceStartRefs.current.set(section.device.id, node);
                  }}
                  style={({ pressed }) => [styles.deviceStart, pressed && section.device.online && styles.fillPressed]}
                  testID={`device-start:${section.device.id}`}
                >
                  <Text style={[styles.deviceStartText, !section.device.online && styles.deviceStartOff]}>{t("start.deviceEntry")}</Text>
                </Pressable>
              ) : null}
            </View>
          </View>
        )}
        scrollEventThrottle={16}
        sections={sections}
        stickySectionHeadersEnabled={false}
        style={styles.screen}
        testID="list-scroller"
      />
    </View>
  );
}

const makeStyles = (colors: Palette, scheme: Scheme) =>
  StyleSheet.create({
    banner: { alignItems: "center", backgroundColor: wash(colors.orange, 0.15), flexDirection: "row", gap: 12, minHeight: ROW_MIN_HEIGHT, paddingHorizontal: 16 },
    bannerText: { color: colors.orangeInk, flex: 1, fontSize: 14, fontWeight: "600" },
    deviceActions: { alignItems: "center", flexDirection: "row", gap: 8 },
    deviceCount: { color: colors.muted, fontSize: 13 },
    deviceHeading: { alignItems: "center", backgroundColor: colors.page, flexDirection: "row", justifyContent: "space-between", minHeight: ROW_MIN_HEIGHT, paddingHorizontal: 16 },
    deviceIdentity: { alignItems: "center", flexDirection: "row", gap: 7 },
    deviceLabel: { color: colors.secondary, fontSize: 13, fontWeight: "700", letterSpacing: 0.6, textTransform: "uppercase" },
    deviceOffline: { color: colors.orangeInk, fontSize: 13 },
    deviceStart: { alignItems: "center", justifyContent: "center", minHeight: ROW_MIN_HEIGHT, minWidth: ROW_MIN_HEIGHT },
    deviceStartOff: { color: colors.muted },
    deviceStartText: { color: colors.blueInk, fontSize: 15, fontWeight: "600" },
    empty: { alignItems: "center", gap: 8, padding: 24 },
    emptyHint: { color: colors.muted, fontSize: 14, textAlign: "center" },
    emptyTitle: { color: colors.text, fontSize: 16, fontWeight: "600" },
    fillPressed: { backgroundColor: colors.fillStrong },
    groupFirst: { borderTopLeftRadius: 14, borderTopRightRadius: 14 },
    groupLast: { borderBottomLeftRadius: 14, borderBottomRightRadius: 14 },
    hairline: { backgroundColor: colors.hairlineStrong, bottom: 0, height: StyleSheet.hairlineWidth, left: 16, position: "absolute", right: 0 },
    insecureMarker: { backgroundColor: wash(colors.orange, 0.15), color: colors.orangeInk, fontSize: 13, paddingHorizontal: 16, paddingVertical: 8 },
    markSlot: { alignItems: "center", justifyContent: "center", width: MARK_SLOT_WIDTH },
    meta: { color: colors.muted, flex: 1, fontSize: 13 },
    metaLine: { alignItems: "center", flexDirection: "row", gap: 8, paddingLeft: MARK_SLOT_WIDTH + MARK_GAP },
    navBar: { backgroundColor: colors.page, gap: 10, paddingHorizontal: 16, paddingVertical: 6 },
    navTitle: { color: colors.text, ...type.largeTitle },
    navTopRow: { alignItems: "center", flexDirection: "row", justifyContent: "space-between", minHeight: ROW_MIN_HEIGHT },
    olderButton: { alignItems: "center", justifyContent: "center", minHeight: ROW_MIN_HEIGHT, paddingHorizontal: 16 },
    olderErrorText: { color: colors.orangeInk, fontSize: 13 },
    olderFooter: { alignItems: "center", gap: 4, paddingVertical: 8 },
    olderLoadingText: { color: colors.muted, fontSize: 15 },
    olderRow: { alignItems: "center", justifyContent: "center", minHeight: ROW_MIN_HEIGHT, paddingHorizontal: 16 },
    olderText: { color: colors.blueInk, fontSize: 15, fontWeight: "600" },
    pending: { backgroundColor: colors.red, borderRadius: 10, color: colors.onStatus, fontSize: 12, fontWeight: "700", minWidth: 20, overflow: "hidden", paddingHorizontal: 6, paddingVertical: 1, textAlign: "center" },
    project: { backgroundColor: colors.bg, justifyContent: "center", marginHorizontal: 16, minHeight: ROW_MIN_HEIGHT, overflow: "hidden", paddingHorizontal: 16 },
    projectLabel: { color: colors.text, fontSize: 15, fontWeight: "600" },
    retry: { paddingHorizontal: 12 },
    retryText: { color: colors.blueInk, fontSize: 15, fontWeight: "600" },
    row: { backgroundColor: colors.bg, borderBottomColor: colors.hairlineStrong, justifyContent: "center", marginHorizontal: 16, minHeight: ROW_HEIGHT, overflow: "hidden", paddingHorizontal: 16, paddingVertical: 8 },
    rowFocused: { borderColor: colors.focusRing, borderWidth: 2 },
    rowSelected: { backgroundColor: selectedRowFill(colors, scheme) },
    screen: { backgroundColor: colors.page, flex: 1 },
    searchClear: { alignItems: "center", justifyContent: "center", minHeight: ROW_MIN_HEIGHT, minWidth: ROW_MIN_HEIGHT },
    searchClearText: { color: colors.muted, fontSize: 22, lineHeight: 24 },
    searchField: { alignItems: "center", backgroundColor: colors.elevated, borderRadius: 12, flexDirection: "row", minHeight: ROW_MIN_HEIGHT, paddingLeft: 12 },
    searchInput: { color: colors.text, flex: 1, fontSize: 16, minHeight: ROW_MIN_HEIGHT, paddingRight: 8, paddingVertical: 8 },
    skeletonHeading: { backgroundColor: colors.fillStrong, borderRadius: 4, height: 12, marginHorizontal: 16, marginVertical: (ROW_MIN_HEIGHT - 12) / 2, width: 96 },
    skeletonRow: { backgroundColor: colors.fillStrong, borderRadius: 4, height: 14, marginHorizontal: 16, marginVertical: (ROW_HEIGHT - 14) / 2, width: "62%" },
    startEntry: { alignItems: "center", backgroundColor: colors.blue, borderRadius: 22, justifyContent: "center", minHeight: ROW_MIN_HEIGHT, minWidth: ROW_MIN_HEIGHT, paddingHorizontal: 14 },
    startGlyph: { color: colors.onBrand, fontSize: 17, fontWeight: "700", lineHeight: 22 },
    startPrimaryPressed: { opacity: 0.78 },
    title: { color: colors.text, flexShrink: 1, ...type.navTitle },
    titleRow: { alignItems: "center", flexDirection: "row", gap: MARK_GAP },
  });

type Styles = ReturnType<typeof makeStyles>;
