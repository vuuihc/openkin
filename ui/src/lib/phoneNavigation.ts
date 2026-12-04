import type { MouseEvent as ReactMouseEvent } from "react";
import type { Location, NavigateFunction } from "react-router-dom";
import { runGuardedNavigation } from "./leaveGuard";
import {
  readStorage,
  readStorageJson,
  removeStorage,
  writeStorage,
} from "./safeStorage";

const LIST_PATH = "/sessions";
const LIST_URL_KEY = "kin.listUrl";
const LIST_TOKEN_KEY = "kin.listToken";
const LIST_PARENTS_KEY = "kin.listParents";
/** Each phone root's last URL, so a tab reopens where the reader left it. */
const PHONE_TAB_URLS_KEY = "kin.phoneTabUrls";
const PHONE_QUERY = "(min-width: 768px)";
const LIST_STATE_KEYS = ["search", "status", "scope", "routine", "project"] as const;

const LIST_PARENT_KEY = "kinListParent";
const MAX_LIST_RECORDS = 64;

type ListParentMarker = { token: string; parentIdx: number | null };
type ListParentRecord = { idx: number | null; url: string };
type ListParentLedger = Record<string, ListParentRecord>;
export type TrackedRoute = Pick<Location, "pathname" | "search"> & {
  key?: string;
  visit?: number;
};

let currentListToken: string | null = null;
let currentRoute: TrackedRoute | null = null;
let routeVisit = 0;

function randomToken(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function historyIndex(): number | null {
  if (typeof window === "undefined") return null;
  const idx = (window.history.state as { idx?: unknown } | null)?.idx;
  return typeof idx === "number" ? idx : null;
}

function routeIndex(location: Pick<Location, "pathname">): number | null {
  if (typeof window === "undefined") return null;
  if (window.location.pathname !== location.pathname) return null;
  return historyIndex();
}

function readLedger(): ListParentLedger {
  const parsed = readStorageJson("session", LIST_PARENTS_KEY);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
  const ledger: ListParentLedger = {};
  for (const [token, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof value !== "object" || value === null) continue;
    const record = value as Record<string, unknown>;
    const idx = typeof record.idx === "number" && Number.isInteger(record.idx) ? record.idx : null;
    if (typeof record.url !== "string" || !record.url.startsWith(LIST_PATH)) continue;
    ledger[token] = { idx, url: record.url };
  }
  return ledger;
}

function listParentAt(idx: number): (ListParentRecord & { token: string }) | null {
  if (!Number.isInteger(idx) || idx < 0) return null;
  for (const [token, record] of Object.entries(readLedger())) {
    if (record.idx === idx) return { token, ...record };
  }
  return null;
}

function setCurrentListToken(token: string): void {
  currentListToken = token;
  writeStorage("session", LIST_TOKEN_KEY, token);
}

export function registerListEntry(url: string, idx: number | null): string {
  const ledger = readLedger();
  let token: string | null =
    idx === null
      ? null
      : (Object.entries(ledger).find(([, record]) => record.idx === idx)?.[0] ?? null);
  if (!token) {
    const remembered = currentListToken ?? readStorage("session", LIST_TOKEN_KEY);
    const previous = remembered ? ledger[remembered] : undefined;
    token =
      remembered && (!previous || previous.idx === idx || idx === null)
        ? remembered
        : randomToken("kin-list");
  }
  for (const [other, record] of Object.entries(ledger)) {
    if (idx !== null && other !== token && record.idx === idx) delete ledger[other];
  }
  ledger[token] = { idx, url };
  const tokens = Object.keys(ledger);
  for (const stale of tokens.slice(0, Math.max(0, tokens.length - MAX_LIST_RECORDS))) {
    delete ledger[stale];
  }
  writeStorage("session", LIST_PARENTS_KEY, JSON.stringify(ledger));
  setCurrentListToken(token);
  return token;
}

function markerOf(state: unknown): ListParentMarker | null {
  if (typeof state !== "object" || state === null) return null;
  const raw = (state as Record<string, unknown>)[LIST_PARENT_KEY];
  if (typeof raw !== "object" || raw === null) return null;
  const token = (raw as Record<string, unknown>).token;
  if (typeof token !== "string") return null;
  const parentIdx = (raw as Record<string, unknown>).parentIdx;
  return {
    token,
    parentIdx: typeof parentIdx === "number" && Number.isInteger(parentIdx) ? parentIdx : null,
  };
}

/** Location state for a child whose direct parent is the recorded list. */
export function listParentState(
  token: string,
  state?: unknown,
  parentIdx?: number | null,
): Record<string, unknown> {
  const base =
    typeof state === "object" && state !== null ? (state as Record<string, unknown>) : {};
  return {
    ...base,
    [LIST_PARENT_KEY]: {
      token,
      parentIdx: typeof parentIdx === "number" && Number.isInteger(parentIdx) ? parentIdx : null,
    },
  };
}

/** Whether the entry directly below this one is the list. */
function listIsDirectParent(location: {
  pathname: string;
  state?: unknown;
  key?: string;
}): boolean {
  const idx = routeIndex(location);
  if (idx === null || idx <= 0) return false;
  const parent = listParentAt(idx - 1);
  const marker = markerOf(location.state);
  if (marker) {
    // A marker minted for another depth is not evidence for this entry.
    if (marker.parentIdx !== null && marker.parentIdx !== idx - 1) return false;
    if (parent) return marker.token === parent.token;
    return Object.keys(readLedger()).length === 0;
  }
  return parent !== null;
}

export function isPhoneLayout(win: Window = window): boolean {
  if (typeof win.matchMedia !== "function") return false;
  return !win.matchMedia(PHONE_QUERY).matches;
}

export function routerHasParent(
  location: Pick<Location, "pathname"> & { state?: unknown },
): boolean {
  if (typeof window === "undefined") return false;
  if (window.location.pathname !== location.pathname) return false;
  const state = window.history.state as { idx?: unknown } | null;
  return typeof state?.idx === "number" && state.idx > 0;
}

function isListPath(pathname: string): boolean {
  return pathname === LIST_PATH;
}

/** The four equal phone roots, shared by footer, swipe and external entries. */
export const PHONE_TAB_IDS = ["sessions", "routines", "agents", "settings"] as const;
export type PhoneTabId = (typeof PHONE_TAB_IDS)[number];

function phoneTabPath(to: string): string | null {
  if (/^(?:[a-z][a-z\d+.-]*:)?\/\//i.test(to) || !to.startsWith("/")) return null;
  const [pathAndQuery] = to.split("#", 1);
  const [pathname, query = ""] = pathAndQuery.split("?", 2);
  if (pathname === "/settings" && new URLSearchParams(query).get("tab") === "operations") {
    return "/agents";
  }
  return PHONE_TAB_IDS.some((id) => pathname === `/${id}`) ? pathname : null;
}
export function isPhoneTabPath(to: string): boolean {
  return phoneTabPath(to) !== null;
}

function readTabUrls(): Record<string, string> {
  const parsed = readStorageJson("session", PHONE_TAB_URLS_KEY);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
  const urls: Record<string, string> = {};
  for (const [id, url] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof url === "string") urls[id] = url;
  }
  return urls;
}

/** Remember a root's exact URL (params included); detail paths are ignored. */
function rememberPhoneTabUrl(url: string): void {
  const root = phoneTabPath(url);
  if (root === null) return;
  const urls = readTabUrls();
  urls[root.slice(1)] = url;
  writeStorage("session", PHONE_TAB_URLS_KEY, JSON.stringify(urls));
}

export function phoneTabUrl(id: PhoneTabId, fallback = `/${id}`): string {
  const stored = readTabUrls()[id];
  if (!stored || phoneTabPath(stored) !== `/${id}`) return fallback;
  return stored;
}

/** A destination URL that is the list itself, with or without its params. */
function isListTarget(to: string): boolean {
  return to === LIST_PATH || to.startsWith(`${LIST_PATH}?`) || to.startsWith(`${LIST_PATH}#`);
}

export function listUrlFor(search: string, fallback = LIST_PATH): string {
  const params = new URLSearchParams(search);
  const next = new URLSearchParams();
  for (const key of LIST_STATE_KEYS) {
    const value = params.get(key);
    if (value) next.set(key, value);
  }
  const text = next.toString();
  return text ? `${LIST_PATH}?${text}` : fallback;
}

/** Remember the list the reader is looking at, params included. */
function rememberListUrl(url: string): void {
  if (!url.startsWith(LIST_PATH)) return;
  writeStorage("session", LIST_URL_KEY, url);
  registerListEntry(url, historyIndex());
}

export function notePhoneLocation(location: TrackedRoute): void {
  routeVisit += 1;
  currentRoute = {
    pathname: location.pathname,
    search: location.search,
    key: location.key,
    visit: routeVisit,
  };
  const url = `${location.pathname}${location.search}`;
  rememberPhoneTabUrl(url);
  if (location.pathname === LIST_PATH) {
    const listParams = new URLSearchParams(location.search);
    listParams.delete("agent");
    const listSearch = listParams.toString();
    rememberListUrl(listSearch ? `${location.pathname}?${listSearch}` : location.pathname);
    return;
  }
  const idx = routeIndex(location);
  if (idx === null) return;
  const ledger = readLedger();
  let changed = false;
  for (const [token, record] of Object.entries(ledger)) {
    if (record.idx === idx) {
      delete ledger[token];
      changed = true;
    }
  }
  if (changed) writeStorage("session", LIST_PARENTS_KEY, JSON.stringify(ledger));
}

/** The route the shell last rendered, or null before its first note. */
export function currentPhoneLocation(): TrackedRoute | null {
  return currentRoute;
}

/** The last list URL this tab showed, or the plain list. */
export function lastListUrl(fallback = LIST_PATH): string {
  const stored = readStorage("session", LIST_URL_KEY);
  return stored && stored.startsWith(LIST_PATH) ? stored : fallback;
}

/** The list URL a screen at `location` should return to. */
export function returnListUrl(location: Pick<Location, "pathname" | "search">): string {
  if (isListPath(location.pathname)) return listUrlFor(location.search);
  return lastListUrl();
}

export type DraftEntryState = { kinDraftFrom?: string };

export function draftEntryState(from: string): DraftEntryState {
  return { kinDraftFrom: from };
}

export function draftReturnUrl(state: unknown, fallback = LIST_PATH): string {
  const from = (state as DraftEntryState | null)?.kinDraftFrom;
  return from && from.startsWith(LIST_PATH) ? from : lastListUrl(fallback);
}

export function phonePush(
  navigate: NavigateFunction,
  location: Pick<Location, "pathname" | "search"> & { state?: unknown; key?: string },
  to: string,
  options?: { replace?: boolean; phone?: boolean; state?: unknown },
): void {
  const targetPath = to.split(/[?#]/, 1)[0] || to;
  const phone = options?.phone ?? isPhoneLayout();
  const sameView =
    targetPath === location.pathname &&
    to.split("#", 1)[0] === `${location.pathname}${location.search}`;
  if (targetPath === location.pathname && (phone || sameView || options?.replace)) {
    navigate(to, { replace: true, state: options?.state });
    return;
  }
  if (phone && isListTarget(to) && listIsDirectParent(location)) {
    navigate(-1);
    return;
  }
  if (phone && isPhoneTabPath(to)) {
    navigate(to, { replace: true, state: options?.state });
    return;
  }
  if (!phone) {
    const navigateOptions =
      options?.replace === undefined && options?.state === undefined
        ? undefined
        : { replace: options?.replace, state: options?.state };
    navigate(to, navigateOptions);
    return;
  }

  if (isListPath(location.pathname)) {
    if (isListTarget(to)) {
      navigate(to, { replace: true, state: options?.state });
      return;
    }
    if (options?.replace) {
      // Replacing the list itself means the list is no longer underneath.
      navigate(to, { replace: true, state: options?.state });
      return;
    }
    // The list is the parent, so it stays underneath as the push goes on top.
    const listIdx = routeIndex(location) ?? historyIndex();
    const token = registerListEntry(`${location.pathname}${location.search}`, listIdx);
    navigate(to, { state: listParentState(token, options?.state, listIdx) });
    return;
  }
  const idx = routeIndex(location);
  const parent = idx === null ? null : listParentAt(idx - 1);
  if (listIsDirectParent(location)) {
    if (isListTarget(to)) {
      navigate(-1);
      return;
    }
    const token = parent?.token ?? markerOf(location.state)?.token;
    if (token) {
      navigate(to, {
        replace: true,
        state: listParentState(token, options?.state, idx === null ? null : idx - 1),
      });
      return;
    }
  }
  const listUrl = lastListUrl();
  const listIdx = historyIndex();
  const token = registerListEntry(listUrl, listIdx);
  navigate(listUrl, { replace: true });
  navigate(to, { state: listParentState(token, options?.state, listIdx) });
}

export function onGuardedLinkClick(
  event: ReactMouseEvent,
  navigate: NavigateFunction,
  location: Pick<Location, "pathname" | "search"> & { state?: unknown },
  to: string,
  options?: { approved?: boolean; state?: unknown },
): boolean {
  if (event.defaultPrevented) return false;
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
    return false;
  }
  event.preventDefault();
  return runGuardedNavigation(
    () => phonePush(navigate, location, to, { state: options?.state }),
    options?.approved === true,
  );
}

export function resetPhoneNavigation(options?: { keepStorage?: boolean }): void {
  currentListToken = null;
  currentRoute = null;
  if (options?.keepStorage) return;
  for (const key of [LIST_URL_KEY, LIST_TOKEN_KEY, LIST_PARENTS_KEY, PHONE_TAB_URLS_KEY]) {
    removeStorage("session", key);
  }
}
