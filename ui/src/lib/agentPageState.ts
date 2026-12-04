
export type UsageDays = 7 | 30 | 90;

export type AgentSortKey =
  | "name"
  | "status"
  | "version"
  | "auth"
  | "cost"
  | "tokens"
  | "tasks";

export type AgentSortDir = "asc" | "desc";

export type AgentPagePrefs = {
  days: UsageDays;
  sortKey: AgentSortKey;
  sortDir: AgentSortDir;
};

type Store = Pick<Storage, "getItem" | "setItem">;

const CONNECTED_KEY = "kin_agents_connected:v1";
const PREFS_KEY = "kin_agents_prefs:v1";
const QUOTA_KEY = "kin_agents_quota_wait:v1";

function store(): Store | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    // A blocked storage accessor throws rather than returning undefined.
    return null;
  }
}

function readRaw(key: string, storage: Store | null): string | null {
  if (!storage) return null;
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function writeRaw(key: string, value: string, storage: Store | null): void {
  if (!storage) return;
  try {
    storage.setItem(key, value);
  } catch {
    // Full or blocked storage is not the page's problem.
  }
}

export function readConnectedFamilies(storage: Store | null = store()): string[] | null {
  const raw = readRaw(CONNECTED_KEY, storage);
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return null;
    return parsed.filter((id): id is string => typeof id === "string" && id.trim() !== "");
  } catch {
    return null;
  }
}

export function writeConnectedFamilies(
  families: readonly string[],
  storage: Store | null = store(),
): void {
  writeRaw(CONNECTED_KEY, JSON.stringify(families), storage);
}

const SORT_KEYS: readonly AgentSortKey[] = [
  "name",
  "status",
  "version",
  "auth",
  "cost",
  "tokens",
  "tasks",
];

/** The last interval and sort, ignoring anything a newer version changed. */
export function readAgentPagePrefs(storage: Store | null = store()): Partial<AgentPagePrefs> {
  const raw = readRaw(PREFS_KEY, storage);
  if (raw === null) return {};
  try {
    const parsed = JSON.parse(raw) as Partial<AgentPagePrefs> | null;
    if (!parsed || typeof parsed !== "object") return {};
    const prefs: Partial<AgentPagePrefs> = {};
    if (parsed.days === 7 || parsed.days === 30 || parsed.days === 90) prefs.days = parsed.days;
    if (parsed.sortKey && SORT_KEYS.includes(parsed.sortKey)) prefs.sortKey = parsed.sortKey;
    if (parsed.sortDir === "asc" || parsed.sortDir === "desc") prefs.sortDir = parsed.sortDir;
    return prefs;
  } catch {
    return {};
  }
}

export function writeAgentPagePrefs(
  prefs: AgentPagePrefs,
  storage: Store | null = store(),
): void {
  writeRaw(PREFS_KEY, JSON.stringify(prefs), storage);
}

function quotaKey(agent: string, periodStart: string): string {
  return `${agent}|${periodStart}`;
}

function readQuotaMap(storage: Store | null): Record<string, number> {
  const raw = readRaw(QUOTA_KEY, storage);
  if (!raw) return {};
  try {
    const candidate = JSON.parse(raw) as unknown;
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) return {};
    const parsed: Record<string, number> = {};
    for (const [key, value] of Object.entries(candidate)) {
      if (typeof value === "number" && value > 0) parsed[key] = value;
    }
    return parsed;
  } catch {
    return {};
  }
}

export function readQuotaWaitSince(
  agent: string,
  periodStart: string,
  storage: Store | null = store(),
): number | null {
  return readQuotaMap(storage)[quotaKey(agent, periodStart)] ?? null;
}

export function writeQuotaWaitSince(
  agent: string,
  periodStart: string,
  at: number,
  storage: Store | null = store(),
): void {
  const parsed = readQuotaMap(storage);
  parsed[quotaKey(agent, periodStart)] = at;
  const keys = Object.keys(parsed);
  if (keys.length > 40) {
    keys.sort((a, b) => parsed[a] - parsed[b]);
    for (const key of keys.slice(0, keys.length - 40)) delete parsed[key];
  }
  writeRaw(QUOTA_KEY, JSON.stringify(parsed), storage);
}
