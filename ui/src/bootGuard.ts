
export const BOOT_DEADLINE_MS = 12_000;

/** How long a spent automatic reload suppresses the next one. */
export const RELOAD_WINDOW_MS = 30_000;

/** Session-scoped, so a fresh tab gets its own automatic retry. */
export const RELOAD_STAMP_KEY = "kin.boot.reloadAt";

export type BootVerdict = "wait" | "reload" | "manual";

export function bootVerdict(input: {
  mounted: boolean;
  elapsedMs: number;
  attempts: number;
}): BootVerdict {
  if (input.mounted) return "wait";
  if (input.elapsedMs < BOOT_DEADLINE_MS) return "wait";
  return input.attempts === 0 ? "reload" : "manual";
}

type BootStrings = { slow: string; retry: string };

const STRINGS: { zh: BootStrings; en: BootStrings } = {
  zh: { slow: "网络有点慢，请重新加载", retry: "重新加载" },
  en: { slow: "The network is slow — reload to try again.", retry: "Reload" },
};

/** The splash's two lines, by the document's language. */
export function bootStrings(lang: string | null | undefined): BootStrings {
  return lang?.toLowerCase().startsWith("en") ? STRINGS.en : STRINGS.zh;
}

/** The last automatic reload in this tab, or `null` when it cannot be read. */
function readReloadStamp(storage: Storage | undefined): number | null {
  try {
    const raw = storage?.getItem(RELOAD_STAMP_KEY);
    if (raw === null || raw === undefined) return null;
    const at = Number(raw);
    return Number.isFinite(at) ? at : null;
  } catch {
    return null;
  }
}

function writeReloadStamp(storage: Storage | undefined, at: number): void {
  try {
    storage?.setItem(RELOAD_STAMP_KEY, String(at));
  } catch {
    // Same as above: losing the stamp costs one extra automatic retry at most.
  }
}

function showManual(boot: Element, reload: () => void): void {
  const doc = boot.ownerDocument;
  const strings = bootStrings(doc.documentElement.lang);

  const panel = doc.createElement("div");
  panel.className = "kin-boot-panel";
  const wheel = boot.querySelector(".kin-ios-spinner");
  if (wheel) {
    // Decorative, exactly as on the splash: the words carry the state.
    wheel.setAttribute("aria-hidden", "true");
    panel.appendChild(wheel);
  }

  const note = doc.createElement("p");
  note.className = "kin-boot-note";
  note.textContent = strings.slow;

  const retry = doc.createElement("button");
  retry.type = "button";
  retry.className = "kin-boot-retry";
  retry.textContent = strings.retry;
  retry.addEventListener("click", reload);

  panel.append(note, retry);
  boot.replaceChildren(panel);
  boot.removeAttribute("aria-hidden");
  retry.focus();
}

export type BootGuardOptions = {
  doc?: Document;
  now?: () => number;
  reload?: () => void;
  /** How often the guard checks; exposed only so a test need not wait. */
  tickMs?: number;
  storage?: Storage;
};

export function installBootGuard(options: BootGuardOptions = {}): () => void {
  const doc = options.doc ?? document;
  const now = options.now ?? Date.now;
  const tickMs = options.tickMs ?? 500;
  const storage =
    options.storage ?? (typeof sessionStorage === "undefined" ? undefined : sessionStorage);
  const reload = options.reload ?? (() => window.location.reload());

  const boot = doc.querySelector(".kin-boot");
  if (!boot) return () => {};

  const startedAt = now();
  const stamped = readReloadStamp(storage);
  let attempts = stamped !== null && now() - stamped < RELOAD_WINDOW_MS ? 1 : 0;
  let timer: ReturnType<typeof setInterval> | null = null;

  const stop = (): void => {
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  };

  const tick = (): void => {
    const mounted = !doc.querySelector(".kin-boot");
    const verdict = bootVerdict({ mounted, elapsedMs: now() - startedAt, attempts });
    if (verdict === "wait") {
      if (mounted) stop();
      return;
    }
    stop();
    if (verdict === "reload") {
      attempts += 1;
      writeReloadStamp(storage, now());
      reload();
      return;
    }
    showManual(boot, reload);
  };

  timer = setInterval(tick, tickMs);
  return stop;
}

if (typeof document !== "undefined" && document.querySelector(".kin-boot")) {
  installBootGuard();
}
