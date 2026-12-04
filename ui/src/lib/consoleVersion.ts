
const ENTRY_CHUNK = /^\/assets\/index-[A-Za-z0-9_-]+\.js$/;

const SCRIPT_TAG = /<script\b[^>]*>/gi;
const TYPE_ATTR = /\btype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;
const SRC_ATTR = /\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i;

function attr(tag: string, pattern: RegExp): string | null {
  const match = pattern.exec(tag);
  if (!match) return null;
  return match[1] ?? match[2] ?? match[3] ?? null;
}

function entryPath(src: string): string | null {
  let pathname: string;
  try {
    pathname = new URL(src, "http://localhost").pathname;
  } catch {
    return null;
  }
  return ENTRY_CHUNK.test(pathname) ? pathname : null;
}

export function parseEntryChunk(html: string): string | null {
  for (const tag of html.matchAll(SCRIPT_TAG)) {
    const markup = tag[0];
    const type = attr(markup, TYPE_ATTR);
    if (!type || type.toLowerCase() !== "module") continue;
    const src = attr(markup, SRC_ATTR);
    if (!src) continue;
    const path = entryPath(src);
    if (path) return path;
  }
  return null;
}

export type ConsoleFreshness = "current" | "stale" | "skipped";

/** The parts of a `fetch` response this check reads. */
export interface ConsoleVersionResponse {
  ok: boolean;
  text(): Promise<string>;
}

export interface ConsoleVersionDeps {
  fetchImpl: (url: string, init: RequestInit) => Promise<ConsoleVersionResponse>;
  /** The entry chunk the running document loaded, or null when it has none. */
  currentEntry: string | null;
  reload: () => void;
  storage: Pick<Storage, "getItem" | "setItem">;
}

const reloadedDocuments = new WeakSet<object>();

/** One marker per stale entry, because that is the reload it would cause. */
const RELOAD_MARKER = "kin.consoleReloaded";

function markerFor(entry: string): string {
  return `${RELOAD_MARKER}:${entry}`;
}

export async function checkConsoleVersion(deps: ConsoleVersionDeps): Promise<ConsoleFreshness> {
  const current = deps.currentEntry ? entryPath(deps.currentEntry) : null;
  if (!current) return "skipped";

  let html: string;
  try {
    const response = await deps.fetchImpl("/", {
      cache: "no-store",
      credentials: "same-origin",
    });
    if (!response.ok) return "skipped";
    html = await response.text();
  } catch {
    return "skipped";
  }

  const served = parseEntryChunk(html);
  if (!served) return "skipped";
  if (served === current) return "current";

  const marker = markerFor(served);
  let alreadyMarked = false;
  try {
    alreadyMarked = deps.storage.getItem(marker) === "1";
  } catch {
  }

  if (!alreadyMarked && !reloadedDocuments.has(deps.storage)) {
    reloadedDocuments.add(deps.storage);
    try {
      deps.storage.setItem(marker, "1");
    } catch {
    }
    try {
      deps.reload();
    } catch {
      // A reload that cannot run must not surface as a console failure.
    }
  }

  return "stale";
}
