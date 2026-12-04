import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  ApiError,
  formatCost,
  getUsageLimits,
  getUsageSummary,
  isAuthenticated,
  listAgentManagement,
  listAgents,
  updateSettings,
  type AgentInfo,
  type AgentLimitStatus,
  type AgentManagement,
  type UsageRow,
} from "../../api/client";
import { SkeletonLine, SlowConnectHint } from "../../components/Skeleton";
import { MobileCard, MobileRow, MobileSection } from "../../components/mobile/MobileList";
import Sheet, { SheetPrimaryButton, SheetSecondaryButton } from "../../components/mobile/Sheet";
import Button from "../../components/ui/Button";
import ActionSheet from "../../components/ui/ActionSheet";
import Menu from "../../components/ui/Menu";
import RadioGroup from "../../components/ui/RadioGroup";
import { useAgentSessionImport } from "../../hooks/useAgentSessionImport";
import { refreshMachines } from "../../hooks/useMachines";
import { useSlowHint } from "../../hooks/useSlowHint";
import { useAppStore } from "../../store/appStore";
import { useT } from "../../i18n/react";
import {
  agentCatalogState,
  CATALOG_LIMIT,
  discoveredStatus,
  openInstallURL,
  planAgentCatalog,
  seedCatalogFamilies,
} from "../../lib/agentCatalog";
import { agentFamily } from "../../lib/agentFamilies";
import {
  agentLimitProgress,
  combinedStatus,
  formatLimitLabel,
  quotaWait,
  waitParts,
  type LimitStatus,
} from "../../lib/agentLimits";
import {
  readAgentPagePrefs,
  readConnectedFamilies,
  readQuotaWaitSince,
  writeAgentPagePrefs,
  writeConnectedFamilies,
  writeQuotaWaitSince,
  type AgentSortDir,
  type AgentSortKey,
  type UsageDays,
} from "../../lib/agentPageState";
import { importToast } from "../../lib/agentSessionImport";
import { draftEntryState, phonePush, returnListUrl } from "../../lib/phoneNavigation";
import { cacheRateLabel, formatTokenCount, summarizeUsage } from "../../lib/usage";

/** One thing that can be done to an agent, in either layout. */
type AgentAction = {
  key: string;
  label: string;
  /** The second line both shapes show: a consequence, or why a row cannot run. */
  hint?: string;
  /** The one or two actions a row leads with; the rest are quiet. */
  primary?: boolean;
  disabled?: boolean;
  run: () => void;
};

type StatusTone = "ok" | "warn" | "bad" | "muted";
type RowStatus = { label: string; tone: StatusTone; title?: string };

const EMPTY_FAMILIES: string[] = [];

const STATUS_RANK: Record<ReturnType<typeof agentCatalogState>, number> = {
  native: 0,
  generic: 1,
  verifying: 2,
  unavailable: 3,
  not_installed: 4,
};

const AUTH_RANK: Record<string, number> = { signed_in: 0, not_signed_in: 1 };

const AUTH_LABEL_KEY: Record<string, string> = {
  signed_in: "agents.authSignedIn",
  not_signed_in: "agents.authNotSignedIn",
};

const TONE_CLASS: Record<StatusTone, string> = {
  ok: "text-kin-green-ink",
  warn: "text-kin-orange-ink",
  bad: "text-kin-red-ink",
  muted: "text-kin-muted",
};

const LIMIT_TEXT_CLASS: Record<LimitStatus, string> = {
  over: "text-kin-red-ink",
  warn: "text-kin-orange-ink",
  ok: "text-kin-muted",
};

const LIMIT_BAR_CLASS: Record<LimitStatus, string> = {
  over: "bg-kin-red",
  warn: "bg-kin-orange",
  ok: "bg-kin-blue/70",
};

function pickBestByFamily<T>(
  items: readonly T[] | null | undefined,
  familyOfItem: (item: T) => string,
  rankOf: (item: T) => number,
  preferTie = false,
): Map<string, T> {
  const map = new Map<string, T>();
  for (const item of items ?? []) {
    const family = familyOfItem(item);
    const cur = map.get(family);
    if (!cur || (preferTie ? rankOf(item) >= rankOf(cur) : rankOf(item) > rankOf(cur))) {
      map.set(family, item);
    }
  }
  return map;
}

const DATA_CELL = "hidden px-3 py-3 whitespace-nowrap md:table-cell";

function DefaultBadge({ label, dense = false }: { label: string; dense?: boolean }) {
  return (
    <span
      className={`rounded-full bg-kin-blue/15 ${dense ? "flex-none px-1.5" : "px-2"} py-0.5 text-micro font-semibold text-kin-blue-ink`}
    >
      {label}
    </span>
  );
}

const SORT_COLUMNS: readonly {
  key: AgentSortKey;
  labelKey: string;
  align?: "left" | "right";
  className?: string;
}[] = [
  { key: "name", labelKey: "agents.colName" },
  { key: "status", labelKey: "agents.colStatus" },
  { key: "version", labelKey: "agents.version", className: "hidden md:table-cell" },
  { key: "auth", labelKey: "agents.colAuth", className: "hidden md:table-cell" },
  { key: "cost", labelKey: "usage.spend", align: "right", className: "hidden md:table-cell" },
  { key: "tokens", labelKey: "usage.tokens", align: "right", className: "hidden md:table-cell" },
  { key: "tasks", labelKey: "usage.tasks", align: "right", className: "hidden md:table-cell" },
];

export default function AgentOperationsSection({ embedded = false }: { embedded?: boolean } = {}) {
  const tr = useT();
  const navigate = useNavigate();
  const location = useLocation();
  const prefs = useMemo(() => readAgentPagePrefs(), []);
  const [days, setDays] = useState<UsageDays>(prefs.days ?? 7);
  const [rows, setRows] = useState<UsageRow[] | null>(null);
  const [usageLoading, setUsageLoading] = useState(false);
  const [usageError, setUsageError] = useState<string | null>(null);
  /** null = the limits read failed; [] = read fine, nothing configured. */
  const [limitStatuses, setLimitStatuses] = useState<AgentLimitStatus[] | null>(null);
  const [agents, setAgents] = useState<AgentInfo[] | null>(null);
  /** null = the management probe failed, so auth is unknown rather than signed out. */
  const [mgmt, setMgmt] = useState<AgentManagement[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [lastLoadedAt, setLastLoadedAt] = useState<number | null>(null);
  const [checkingAll, setCheckingAll] = useState(false);
  const [checkingId, setCheckingId] = useState<string | null>(null);
  const { importing, importEveryMachine } = useAgentSessionImport();
  /** null = this console has never stored a catalog; [] = everything was removed. */
  const [connectedFamilies, setConnectedFamilies] = useState<string[] | null>(() =>
    readConnectedFamilies(),
  );
  const [showDiscovered, setShowDiscovered] = useState(false);
  const [connectFor, setConnectFor] = useState<AgentInfo | null>(null);
  const [connecting, setConnecting] = useState(false);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [actionsFor, setActionsFor] = useState<string | null>(null);
  const [menuFor, setMenuFor] = useState<string | null>(null);
  const [sortKey, setSortKey] = useState<AgentSortKey>(prefs.sortKey ?? "cost");
  const [sortDir, setSortDir] = useState<AgentSortDir>(prefs.sortDir ?? "desc");
  const [now, setNow] = useState(() => Date.now());
  const reconnectGen = useAppStore((s) => s.reconnectGen);
  const wsStatus = useAppStore((s) => s.wsStatus);
  const pushToast = useAppStore((s) => s.pushToast);
  const offline = wsStatus === "disconnected";
  const slow = useSlowHint((rows === null || agents === null) && !error && !usageError);

  const rangeRef = useRef<UsageDays>(days);
  /** The range the control shows; a reconnect must reload this one. */
  const daysRef = useRef<UsageDays>(days);
  const usageRequest = useRef(0);
  /** The newest agents read; a slower older answer must not win. */
  const agentsRequest = useRef(0);
  const skipNextRangeLoad = useRef(false);
  const connectAttempt = useRef(0);
  /** The catalog before the optimistic add, so Cancel can restore it. */
  const connectBefore = useRef<string[]>([]);

  const noteQuotaWaits = useCallback((limits: AgentLimitStatus[]) => {
    const at = Date.now();
    for (const status of limits) {
      if (status.status !== "over") continue;
      if (readQuotaWaitSince(status.agent, status.period_start) === null) {
        writeQuotaWaitSince(status.agent, status.period_start, at);
      }
    }
  }, []);

  const commitAgents = useCallback(
    (
      list: AgentInfo[],
      management: AgentManagement[] | null,
      limits?: AgentLimitStatus[] | null,
    ) => {
      agentsRequest.current += 1;
      setAgents(list);
      setMgmt(management);
      if (limits !== undefined) {
        setLimitStatuses(limits);
        if (limits) noteQuotaWaits(limits);
      }
      setLastLoadedAt(Date.now());
      setError(null);
    },
    [noteQuotaWaits],
  );

  const setCatalogFamilies = useCallback((next: string[]) => {
    setConnectedFamilies(next);
    writeConnectedFamilies(next);
  }, []);

  const refreshAgentsSnapshot = useCallback(
    async (
      forceProbe: boolean,
      onError?: (e: unknown) => void,
    ): Promise<void> => {
      const gen = ++agentsRequest.current;
      try {
        const [list, management, limits] = await Promise.all([
          listAgents(),
          listAgentManagement(forceProbe).catch((e) => {
            if (forceProbe) throw e;
            return null;
          }),
          getUsageLimits().catch(() => null),
        ]);
        if (gen === agentsRequest.current) commitAgents(list, management, limits);
      } catch (e) {
        if (gen === agentsRequest.current) onError?.(e);
      }
    },
    [commitAgents],
  );

  const loadAgents = useCallback(async () => {
    if (!isAuthenticated()) return;
    await refreshAgentsSnapshot(false, (e) => {
      if (!(e instanceof ApiError && e.status === 401)) setError(messageOf(e));
    });
  }, [refreshAgentsSnapshot]);

  const loadUsage = useCallback(
    async (range: UsageDays) => {
      if (!isAuthenticated()) return;
      const gen = ++usageRequest.current;
      setUsageLoading(true);
      try {
        const data = await getUsageSummary(range);
        if (gen !== usageRequest.current) return;
        setRows(data);
        rangeRef.current = range;
        skipNextRangeLoad.current = false;
        setUsageError(null);
      } catch (e) {
        if (gen !== usageRequest.current) return;
        setUsageError(tr("agents.intervalFailed"));
        if (range !== rangeRef.current) {
          skipNextRangeLoad.current = true;
          setDays(rangeRef.current);
        }
      } finally {
        if (gen === usageRequest.current) setUsageLoading(false);
      }
    },
    [tr],
  );

  useEffect(() => {
    void loadAgents();
  }, [loadAgents]);

  useEffect(() => {
    daysRef.current = days;
    if (skipNextRangeLoad.current) {
      skipNextRangeLoad.current = false;
      return;
    }
    void loadUsage(days);
  }, [days, loadUsage]);

  const seenReconnect = useRef(reconnectGen);
  useEffect(() => {
    if (reconnectGen === seenReconnect.current) return;
    seenReconnect.current = reconnectGen;
    void loadAgents();
    void loadUsage(daysRef.current);
  }, [reconnectGen, loadAgents, loadUsage]);

  useEffect(() => {
    writeAgentPagePrefs({ days, sortKey, sortDir });
  }, [days, sortKey, sortDir]);

  const anyWaiting = Boolean(limitStatuses?.some((status) => status.status === "over"));
  useEffect(() => {
    if (!anyWaiting) return;
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [anyWaiting]);

  const seed = useMemo(
    () => (agents !== null && connectedFamilies === null ? seedCatalogFamilies(agents) : null),
    [agents, connectedFamilies],
  );
  useEffect(() => {
    if (seed === null || seed.length === 0) return;
    setCatalogFamilies(seed);
  }, [seed, setCatalogFamilies]);
  const families = connectedFamilies ?? seed ?? EMPTY_FAMILIES;

  const plan = useMemo(() => planAgentCatalog(agents ?? [], families), [agents, families]);
  const full = plan.full;
  const storedFamilies = families.length;

  const familyById = useMemo(() => {
    const m = new Map<string, string>();
    for (const a of agents ?? []) m.set(a.id, agentFamily(a.id, a.family));
    return m;
  }, [agents]);
  const familyOf = useCallback((id: string) => familyById.get(id) ?? agentFamily(id), [familyById]);

  const defaultFamilies = useMemo(() => {
    const set = new Set<string>();
    for (const a of agents ?? []) {
      if (a.default) set.add(agentFamily(a.id, a.family));
    }
    return set;
  }, [agents]);
  const isDefaultFamily = useCallback(
    (a: AgentInfo) => defaultFamilies.has(familyOf(a.id)),
    [defaultFamilies, familyOf],
  );

  const installSuggestions = useMemo(() => {
    const seen = new Set<string>();
    const out: AgentInfo[] = [];
    for (const a of [...(agents ?? [])].sort((x, y) => x.name.localeCompare(y.name))) {
      if (a.installed || !a.install_url) continue;
      const family = familyOf(a.id);
      if (seen.has(family)) continue;
      seen.add(family);
      out.push(a);
      if (out.length === 3) break;
    }
    return out;
  }, [agents, familyOf]);

  const mgmtById = useMemo(() => {
    const m = new Map<string, AgentManagement>();
    for (const row of mgmt ?? []) m.set(row.id, row);
    return m;
  }, [mgmt]);

  const mgmtByFamily = useMemo(
    () =>
      pickBestByFamily(
        mgmt,
        (r) => familyOf(r.id),
        (r) => (r.auth_status === "signed_in" ? 2 : r.auth_status === "not_signed_in" ? 0 : 1),
      ),
    [mgmt, familyOf],
  );

  const limitsByFamily = useMemo(
    () =>
      pickBestByFamily(
        limitStatuses,
        (s) => familyOf(s.agent),
        (s) => (s.status === "over" ? 2 : s.status === "warn" ? 1 : 0),
        true,
      ),
    [limitStatuses, familyOf],
  );

  const usageByFamily = useMemo(() => {
    const m = new Map<
      string,
      {
        tasks: number;
        cost: number;
        tokens: number;
        cacheRead: number;
        cacheEligible: number;
      }
    >();
    for (const r of rows ?? []) {
      const family = familyOf(r.agent);
      const cur = m.get(family) ?? {
        tasks: 0,
        cost: 0,
        tokens: 0,
        cacheRead: 0,
        cacheEligible: 0,
      };
      cur.tasks += r.tasks;
      cur.cost += r.cost_usd ?? 0;
      cur.tokens += r.tokens_in + r.tokens_out;
      cur.cacheRead += r.cache_read_tokens;
      cur.cacheEligible += r.cache_eligible_input_tokens;
      m.set(family, cur);
    }
    return m;
  }, [rows, familyOf]);

  /** The management answer for a catalog row: its own variant first, then the family. */
  const mgmtFor = useCallback(
    (a: AgentInfo) => mgmtById.get(a.id) ?? mgmtByFamily.get(familyOf(a.id)),
    [mgmtById, mgmtByFamily, familyOf],
  );

  const totals = useMemo(() => summarizeUsage(rows), [rows]);
  const maxDay = Math.max(0.001, ...totals.byDay.map(([, cost]) => cost));
  const updating = usageLoading && rows !== null;

  const sortedCatalog = useMemo(() => {
    const dir = sortDir === "asc" ? 1 : -1;
    const textKeys = new Set<AgentSortKey>(["status", "version", "auth"]);
    const val = (a: AgentInfo, key: AgentSortKey): string | number => {
      const u = usageByFamily.get(familyOf(a.id));
      const m = mgmtFor(a);
      switch (key) {
        case "name":
          return a.name;
        case "status":
          return STATUS_RANK[agentCatalogState(a)];
        case "version":
          return m?.version || "";
        case "auth":
          return AUTH_RANK[m?.auth_status ?? ""] ?? 2;
        case "cost":
          return u?.cost ?? 0;
        case "tokens":
          return u?.tokens ?? 0;
        case "tasks":
          return u?.tasks ?? 0;
      }
    };
    return [...plan.connected].sort((a, b) => {
      const va = val(a, sortKey);
      const vb = val(b, sortKey);
      let cmp = typeof va === "string" && typeof vb === "string" ? va.localeCompare(vb) : Number(va) - Number(vb);
      if (cmp === 0 && textKeys.has(sortKey)) cmp = a.name.localeCompare(b.name);
      if (cmp !== 0) return cmp * dir;
      return (usageByFamily.get(familyOf(b.id))?.cost ?? 0) - (usageByFamily.get(familyOf(a.id))?.cost ?? 0) || a.name.localeCompare(b.name);
    });
  }, [plan.connected, sortKey, sortDir, usageByFamily, familyOf, mgmtFor]);

  function toggleSort(key: AgentSortKey) {
    if (sortKey === key) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
      return;
    }
    const numeric: AgentSortKey[] = ["cost", "tokens", "tasks"];
    setSortKey(key);
    setSortDir(numeric.includes(key) ? "desc" : "asc");
  }

  function checkingFor(a: AgentInfo): boolean {
    return (
      checkingAll ||
      checkingId === a.id ||
      (connecting && connectFor?.id === a.id)
    );
  }

  function rowStatus(a: AgentInfo, checking: boolean): RowStatus {
    if (checking) return { label: tr("agents.checking"), tone: "muted" };
    if (!a.installed) return { label: tr("agentCatalog.notInstalled"), tone: "muted" };
    const m = mgmtFor(a);
    if (m?.auth_status === "not_signed_in") {
      return { label: tr("agents.needSignIn"), tone: "warn", title: m.auth_detail };
    }
    switch (agentCatalogState(a)) {
      case "native":
      case "generic":
        return { label: tr("agents.available"), tone: "ok" };
      case "verifying":
        return {
          label: tr("agentCatalog.verifying"),
          tone: "muted",
          title: tr("agentCatalog.verifyingHint"),
        };
      case "unavailable":
        return {
          label: tr("agentCatalog.unavailable"),
          tone: "bad",
          title: a.reason,
        };
      case "not_installed":
        return { label: tr("agentCatalog.notInstalled"), tone: "muted" };
    }
  }

  function authLabel(status: string | undefined): string {
    return tr(AUTH_LABEL_KEY[status ?? ""] ?? "agents.authUnknown");
  }

  function durationLabel(ms: number): string {
    if (ms < 60_000) return tr("agents.waitJustNow");
    const { hours, minutes } = waitParts(ms);
    return hours === 0
      ? tr("agents.waitMinutes", { count: minutes })
      : tr("agents.waitHours", { hours, minutes });
  }

  function quotaInfo(status: AgentLimitStatus | undefined) {
    if (!status) return null;
    const wait = quotaWait(status, readQuotaWaitSince(status.agent, status.period_start), now);
    if (!wait.waiting) return null;
    const dur = wait.elapsedMs === null ? null : durationLabel(wait.elapsedMs);
    const waited = dur ? tr("agents.quotaWaited", { duration: dur }) : tr("agents.quotaWaiting");
    const line = dur ? tr("agents.quotaWaitLabel", { duration: dur }) : tr("agents.quotaWaiting");
    const recovery =
      wait.recoveryAt === null
        ? tr("agents.quotaResumes")
        : tr("agents.quotaRecovers", { time: clock(wait.recoveryAt) });
    return {
      line,
      detail: `${waited} · ${recovery}`,
      label: `${tr("agents.quotaReason")} · ${recovery}`,
    };
  }

  async function onRecheck() {
    if (offline || checkingAll) return;
    setCheckingAll(true);
    setActionError(null);
    try {
      await refreshAgentsSnapshot(true, (e) =>
        setActionError(tr("agents.recheckFailed", { reason: messageOf(e) })),
      );
    } finally {
      setCheckingAll(false);
    }
  }

  async function recheckOne(a: AgentInfo) {
    if (offline || checkingFor(a)) return;
    setCheckingId(a.id);
    setActionError(null);
    try {
      await refreshAgentsSnapshot(true, (e) =>
        setActionError(tr("agents.checkFailed", { name: a.name || a.id, reason: messageOf(e) })),
      );
    } finally {
      setCheckingId((cur) => (cur === a.id ? null : cur));
    }
  }

  async function onSetDefault(id: string) {
    try {
      await updateSettings({ "agent.default": id });
      pushToast(tr("agents.defaultUpdated"), "info");
      void refreshMachines();
      await loadAgents();
    } catch (e) {
      pushToast(messageOf(e), "error");
    }
  }

  async function onImport() {
    if (offline || importing) return;
    setActionError(null);
    try {
      const result = await importEveryMachine();
      window.dispatchEvent(new CustomEvent("kin:agent-sessions-changed"));
      const { message, kind } = importToast(result, tr);
      pushToast(message, kind);
      await loadAgents();
    } catch (e) {
      const message = `${tr("settings.localAgents.importFailed")}: ${messageOf(e)}`;
      setActionError(message);
      pushToast(message, "error");
    }
  }

  async function copyText(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      pushToast(tr("agents.copied"), "info");
    } catch {
      pushToast(tr("agents.copyFailed"), "error");
    }
  }

  function openPrefilledDraft(prompt: string) {
    phonePush(navigate, location, `/new?q=${encodeURIComponent(prompt)}`, {
      state: draftEntryState(returnListUrl(location)),
    });
  }

  function beginConnect(a: AgentInfo) {
    setConnectError(null);
    setConnectFor(a);
  }

  async function confirmConnect() {
    const a = connectFor;
    if (!a || connecting || full) return;
    const family = agentFamily(a.id, a.family);
    const before = families;
    const next = before.includes(family) ? before : [...before, family];
    const attempt = ++connectAttempt.current;
    connectBefore.current = before;
    setConnecting(true);
    setConnectError(null);
    setCatalogFamilies(next);
    const gen = ++agentsRequest.current;
    try {
      const [list, management] = await Promise.all([listAgents(), listAgentManagement(true)]);
      if (attempt !== connectAttempt.current) return;
      const fresh = gen === agentsRequest.current;
      if (fresh) commitAgents(list, management);
      if (fresh && !list.some((row) => agentFamily(row.id, row.family) === family)) {
        setCatalogFamilies(before);
        setConnectError(
          tr("agents.addToCatalogFailed", {
            name: a.name || a.id,
            reason: tr("agents.connectMissing"),
          }),
        );
        return;
      }
      setConnectFor(null);
      pushToast(tr("agents.addToCatalogToast", { name: a.name || a.id }), "info");
    } catch (e) {
      if (attempt !== connectAttempt.current) return;
      setCatalogFamilies(before);
      setConnectError(
        tr("agents.addToCatalogFailed", { name: a.name || a.id, reason: messageOf(e) }),
      );
    } finally {
      if (attempt === connectAttempt.current) setConnecting(false);
    }
  }

  /** Close the connect sheet, undoing an optimistic add still in flight. */
  function closeConnect() {
    if (connecting) {
      connectAttempt.current += 1;
      setCatalogFamilies(connectBefore.current);
      setConnecting(false);
    }
    setConnectError(null);
    setConnectFor(null);
  }

  /** Free a slot held by a family this machine no longer reports. */
  function removeFamily(family: string) {
    setCatalogFamilies(families.filter((f) => f !== family));
  }

  function removeFromCatalog(a: AgentInfo) {
    removeFamily(agentFamily(a.id, a.family));
    pushToast(tr("agents.removedToast", { name: a.name || a.id }), "info");
  }

  function agentActions(a: AgentInfo): AgentAction[] {
    const m = mgmtById.get(a.id);
    const busy = checkingFor(a);
    const installCmd = m?.install_cmd;
    const updateCmd = m?.update_cmd;
    const isDef = isDefaultFamily(a);
    const candidates: Array<AgentAction | false> = [
      {
        key: "recheck",
        label: tr("agents.recheck"),
        disabled: busy || offline,
        hint: offline ? tr("agents.offlineAction") : undefined,
        run: () => void recheckOne(a),
      },
      m?.auth_status === "not_signed_in" && {
        key: "signIn",
        label: tr("agents.askSignIn"),
        hint: tr("agents.askSignInHint"),
        primary: true,
        disabled: offline,
        run: () =>
          openPrefilledDraft(
            tr("agents.signInPrompt", { agent: a.name || a.id, detail: m.auth_detail || "—" }),
          ),
      },
      a.available && !isDef && {
        key: "default",
        label: tr("agents.setDefault"),
        primary: true,
        disabled: offline || busy,
        run: () => void onSetDefault(a.id),
      },
      !a.installed && !!a.install_url && {
        key: "install",
        label: tr("agentCatalog.install"),
        hint: tr("agentCatalog.installHint"),
        primary: true,
        run: () => openInstallURL(a.install_url),
      },
      !!installCmd && !a.installed && {
        key: "askInstall",
        label: tr("agents.askInstall"),
        hint: tr("agents.askInstallHint"),
        disabled: offline,
        run: () =>
          openPrefilledDraft(
            tr("agents.installPrompt", { agent: a.name || a.id, command: installCmd }),
          ),
      },
      !!installCmd && {
        key: "copyInstall",
        label: tr("agents.copyInstall"),
        run: () => void copyText(installCmd),
      },
      !!updateCmd && a.installed && {
        key: "copyUpdate",
        label: tr("agents.copyUpdate"),
        run: () => void copyText(updateCmd),
      },
      {
        key: "remove",
        label: tr("agents.remove"),
        hint: isDef ? tr("agents.removeDefaultHint") : tr("agents.removeHint"),
        disabled: isDef,
        run: () => removeFromCatalog(a),
      },
    ];
    return candidates.filter((x): x is AgentAction => Boolean(x));
  }

  const catalogRows = sortedCatalog.map((a) => {
    const fam = familyOf(a.id);
    const state = agentCatalogState(a);
    const m = mgmtFor(a);
    const usage = usageByFamily.get(fam);
    const limitStatus = limitsByFamily.get(fam);
    const status = rowStatus(a, checkingFor(a));
    const spendProgress =
      limitStatus?.limit_spend_usd != null
        ? agentLimitProgress(limitStatus.used_spend_usd, limitStatus.limit_spend_usd)
        : null;
    const tokensProgress =
      limitStatus?.limit_tokens != null
        ? agentLimitProgress(limitStatus.used_tokens, limitStatus.limit_tokens)
        : null;
    const limitColor: LimitStatus =
      spendProgress && tokensProgress
        ? combinedStatus(spendProgress.status, tokensProgress.status)
        : (spendProgress?.status ?? tokensProgress?.status ?? "ok");
    return {
      a,
      state,
      m,
      usage,
      status,
      actions: agentActions(a),
      isDefault: isDefaultFamily(a),
      limitColorClass: LIMIT_TEXT_CLASS[limitColor],
      barBgClass: LIMIT_BAR_CLASS[limitColor],
      limitRows: [
        spendProgress && limitStatus?.limit_spend_usd != null
          ? { barPct: spendProgress.barPct, label: formatLimitLabel(limitStatus.used_spend_usd, limitStatus.limit_spend_usd, "spend") }
          : null,
        tokensProgress && limitStatus?.limit_tokens != null
          ? { barPct: tokensProgress.barPct, label: formatLimitLabel(limitStatus.used_tokens, limitStatus.limit_tokens, "tokens") }
          : null,
      ].filter((x): x is { barPct: number; label: string } => x !== null),
      quota: quotaInfo(limitStatus),
      kindBadge: state === "native" || state === "generic" ? tr(`agentCatalog.${state}`) : null,
      toneClass: TONE_CLASS[status.tone],
    };
  });

  const actionAgent = actionsFor ? (sortedCatalog.find((a) => a.id === actionsFor) ?? null) : null;
  const actionItems = actionAgent ? agentActions(actionAgent) : [];

  return (
    <div className={embedded ? "min-w-0" : "flex-1 overflow-y-auto overflow-x-hidden kin-scroll"}>
      <div className={embedded ? "min-w-0" : "max-w-page-wide mx-auto px-4 sm:px-6 py-6 sm:py-8"}>
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="min-w-0">
            {embedded ? (
              <h2 className="text-subtitle font-semibold text-kin-text">
                {tr("settings.tabs.operations")}
              </h2>
            ) : (
              <h1 className="hidden text-hero font-bold tracking-tight md:block">
                {tr("agents.title")}
              </h1>
            )}
            <p className="text-body text-kin-muted">{tr("agents.subtitle")}</p>
            {agents !== null && (
              <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-caption text-kin-muted">
                <span>
                  {tr("agents.connectedCount", {
                    count: storedFamilies,
                    limit: CATALOG_LIMIT,
                  })}
                </span>
                {plan.discovered.length > 0 && (
                  <>
                    <span aria-hidden>·</span>
                    <span>{tr("agents.discoveredCount", { count: plan.discovered.length })}</span>
                    {/* Not `quiet`: its `text-kin-text` is a utility emitted
                        after `text-kin-blue-ink`, so the caller's ink would
                        lose the cascade. `default` keeps its surface in the
                        components layer, which utilities always override —
                        the same mechanism SessionRow's row trigger uses. */}
                    <Button
                      variant="default"
                      className="inline-flex items-center bg-transparent px-1 text-kin-blue-ink hover:bg-[var(--kin-fill)] hover:underline max-md:min-h-11 md:min-h-6"
                      aria-expanded={showDiscovered}
                      onClick={() => setShowDiscovered((open) => !open)}
                    >
                      {showDiscovered ? tr("agents.hideDiscovered") : tr("agents.viewDiscovered")}
                    </Button>
                  </>
                )}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="secondary"
              className="min-h-11 px-3 text-strong"
              disabled={checkingAll || offline}
              isLoading={checkingAll}
              title={offline ? tr("agents.offlineAction") : undefined}
              onClick={() => void onRecheck()}
            >
              {tr("agents.recheckAll")}
            </Button>
            <Button
              variant="secondary"
              className="min-h-11 px-3 text-strong"
              disabled={importing || offline || agents === null}
              isLoading={importing}
              title={tr("agents.importHint")}
              onClick={() => void onImport()}
            >
              {tr("agents.importSessions")}
            </Button>
            <RangePicker value={days} onChange={setDays} />
          </div>
        </div>

        {offline && (
          <div
            className="mt-4 rounded-xl bg-kin-elevated px-4 py-2.5 text-body text-kin-secondary"
            role="status"
          >
            {tr("agents.offline", {
              time: lastLoadedAt ? clock(lastLoadedAt) : "—",
            })}
          </div>
        )}

        {actionError && (
          <AlertBanner
            tone="red"
            className="mt-4"
            message={actionError}
            actionLabel={tr("agents.dismiss")}
            onAction={() => setActionError(null)}
          />
        )}

        {(rows === null || agents === null) && !error && !usageError && (
          <div className="mt-6 space-y-3">
            <SlowConnectHint show={slow} />
            {/* Named, not just shaped: placeholder boxes with no label read as
                broken cards in a still and to a screen reader. */}
            <p className="text-body text-kin-muted" aria-live="polite">
              {tr("agents.loadingMachine")}
            </p>
            {/* The same shape the page arrives in — four stat tiles and the
                chart — rather than one grey block. A placeholder that is not
                the layout is a second layout: everything below it moves when
                the data lands. */}
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {["spend", "tokens", "cache", "tasks"].map((k) => (
                <SkeletonLine key={k} className="h-[76px] rounded-xl" />
              ))}
            </div>
            <SkeletonLine className="h-28 w-full rounded-xl" />
            <SkeletonLine className="h-24 w-full rounded-xl" />
          </div>
        )}

        {rows === null && usageError && !error && (
          <AlertBanner
            tone="orange"
            className="mt-6"
            message={usageError}
            actionLabel={tr("common.retry")}
            onAction={() => void loadUsage(daysRef.current)}
          />
        )}

        {error && (
          <AlertBanner
            tone="red"
            className="mt-6 py-3 text-strong leading-5"
            message={error}
            actionLabel={tr("common.retry")}
            onAction={() => {
              setError(null);
              void loadAgents();
              void loadUsage(rangeRef.current);
            }}
          />
        )}

        {rows !== null && agents !== null && (
          <div className="mt-6 space-y-6" aria-busy={updating}>
            {usageError && <AlertBanner tone="orange" message={usageError} />}
            {totals.empty && !usageError ? (
              <div className="rounded-xl bg-kin-elevated px-4 py-5">
                <p className="text-strong font-medium text-kin-text">{tr("agents.emptyUsage")}</p>
                <p className="mt-1 text-body text-kin-muted">{tr("agents.emptyUsageHint")}</p>
              </div>
            ) : (
              <>
                <div
                  className={`grid grid-cols-2 gap-3 sm:grid-cols-4 ${updating ? "opacity-60" : ""}`}
                >
                  {[
                    {
                      label: tr("usage.spend"),
                      value: totals.empty ? "—" : formatCost(totals.cost),
                    },
                    {
                      label: tr("usage.tokens"),
                      value: totals.empty ? "—" : formatTokenCount(totals.tokens),
                    },
                    {
                      label: tr("usage.cacheHitRate"),
                      value: totals.empty
                        ? "—"
                        : cacheRateLabel(
                            totals.cacheStatus,
                            totals.cacheEligible > 0
                              ? totals.cacheRead / totals.cacheEligible
                              : null,
                          ),
                    },
                    {
                      label: tr("usage.tasks"),
                      value: totals.empty ? "—" : String(totals.tasks),
                    },
                  ].map((c) => (
                    <div key={c.label} className="rounded-xl bg-kin-elevated px-4 py-3">
                      <div className="text-caption text-kin-muted font-semibold uppercase tracking-label">
                        {c.label}
                      </div>
                      <div className="mt-1 text-hero font-semibold tabular-nums tracking-tight">
                        {c.value}
                      </div>
                    </div>
                  ))}
                </div>

                <div>
                  <div className="mb-3 flex items-center justify-between gap-2">
                    <span className="text-strong font-medium text-kin-muted">
                      {tr("usage.dailySpend")}
                    </span>
                    {updating && (
                      <span className="text-caption text-kin-muted" role="status">
                        {tr("agents.intervalUpdating")}
                      </span>
                    )}
                  </div>
                  <div
                    className={`flex items-stretch gap-1.5 h-28 ${updating ? "opacity-60" : ""}`}
                  >
                    {totals.byDay.length === 0 && (
                      <p className="text-strong leading-5 text-kin-muted">
                        {tr("agents.emptyUsage")}
                      </p>
                    )}
                    {totals.byDay.map(([date, cost]) => (
                      <div key={date} className="flex-1 flex flex-col items-center gap-1 min-w-0">
                        {/* Bar track: definite height so the bar's % resolves against it. */}
                        <div className="flex-1 w-full flex items-end justify-center min-h-0">
                          <div
                            className="w-full max-w-[28px] rounded-t bg-kin-blue/80"
                            style={{ height: `${Math.max(2, (cost / maxDay) * 100)}%` }}
                            title={`${date}: ${formatCost(cost)}`}
                          />
                        </div>
                        <span className="text-micro text-kin-muted truncate w-full text-center">
                          {date.slice(5)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {agents !== null && plan.connected.length === 0 && (
          <div className="mt-6 rounded-xl bg-kin-elevated px-4 py-5">
            <p className="text-strong font-medium text-kin-text">{tr("agents.emptyAgents")}</p>
            <p className="mt-1 text-body text-kin-muted">{tr("agents.emptyAgentsHint")}</p>
            {plan.discovered.length > 0 && (
              <Button
                variant="secondary"
                className="mt-3 min-h-11 px-3 text-strong"
                onClick={() => setShowDiscovered(true)}
              >
                {tr("agents.installEntry")}
              </Button>
            )}
            {plan.discovered.length === 0 && installSuggestions.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-2">
                {installSuggestions.map((a) => (
                  <Button
                    key={a.id}
                    variant="secondary"
                    className="min-h-11 px-3 text-strong"
                    onClick={() => openInstallURL(a.install_url)}
                  >
                    {tr("agents.installNamed", { name: a.name })}
                  </Button>
                ))}
              </div>
            )}
          </div>
        )}

        {agents !== null && plan.connected.length > 0 && (
          <div className="mt-6">
            {/* The phone gets the same title from `MobileSection`; two
                headings over one list is a duplicate a reader has to skip. */}
            <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2 max-md:hidden">
              <h2 className="text-strong font-medium text-kin-text">{tr("agents.catalog")}</h2>
              <p className="text-caption text-kin-muted">{tr("agents.catalogHint")}</p>
            </div>
            <div className="overflow-x-auto rounded-xl bg-kin-elevated max-md:hidden">
              <table className="w-full text-left text-strong md:min-w-table">
                <thead className="bg-[var(--kin-fill)] text-caption uppercase tracking-label text-kin-muted">
                  <tr>
                    {SORT_COLUMNS.map((col) => (
                      <SortTh
                        key={col.key}
                        colKey={col.key}
                        active={sortKey === col.key}
                        dir={sortDir}
                        onSort={toggleSort}
                        align={col.align}
                        className={col.className}
                      >
                        {tr(col.labelKey)}
                      </SortTh>
                    ))}
                    {limitStatuses !== null && (
                      <th className="hidden px-3 py-2.5 font-semibold text-left whitespace-nowrap text-kin-muted md:table-cell">
                        {tr("agents.colLimits")}
                      </th>
                    )}
                    <th className="px-3 py-2.5 font-semibold text-right whitespace-nowrap text-kin-muted">
                      {tr("agents.actions")}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--kin-hairline)]">
                  {catalogRows.map((row) => {
                    const { a, state, m, usage, status, actions, isDefault, limitRows, limitColorClass, barBgClass, quota } = row;
                    return (
                      <tr key={a.id} className="align-top hover:bg-[var(--kin-fill)]">
                        <td className="px-3 py-3 md:min-w-cell">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-medium text-kin-text">{a.name}</span>
                            {isDefault ? <DefaultBadge label={tr("agents.isDefault")} /> : null}
                            {row.kindBadge ? (
                              <span
                                className="rounded-full bg-[var(--kin-fill)] px-2 py-0.5 text-micro font-semibold text-kin-secondary"
                                title={
                                  state === "generic" ? tr("agentCatalog.genericHint") : undefined
                                }
                              >
                                {row.kindBadge}
                              </span>
                            ) : null}
                          </div>
                          {a.id !== a.name ? (
                            <div className="mt-0.5 font-mono text-caption text-kin-muted">
                              {a.id}
                            </div>
                          ) : null}
                        </td>
                        <td
                          className={`px-3 py-3 whitespace-nowrap ${row.toneClass}`}
                          title={status.title || undefined}
                        >
                          {status.label}
                        </td>
                        <td className={`${DATA_CELL} tabular-nums text-kin-secondary`}>
                          {m?.version || "—"}
                        </td>
                        <td
                          className={`${DATA_CELL} text-kin-secondary`}
                          title={m?.auth_detail || tr("agents.authHint")}
                        >
                          {authLabel(m?.auth_status)}
                        </td>
                        <td className={`${DATA_CELL} text-right tabular-nums font-medium text-kin-text`}>
                          {usage ? formatCost(usage.cost) : "—"}
                        </td>
                        <td className={`${DATA_CELL} text-right tabular-nums text-kin-secondary`}>
                          {usage ? formatTokenCount(usage.tokens) : "—"}
                        </td>
                        <td className={`${DATA_CELL} text-right tabular-nums text-kin-secondary`}>
                          {usage ? usage.tasks : "—"}
                        </td>
                        {limitStatuses !== null && (
                          <td className="hidden px-3 py-3 md:table-cell">
                            <div className="flex flex-col gap-1">
                              {limitRows.map((item) => (
                                <LimitProgressRow
                                  key={item.label}
                                  barPct={item.barPct}
                                  textClass={limitColorClass}
                                  barClass={barBgClass}
                                  label={item.label}
                                />
                              ))}
                              {quota ? (
                                <span
                                  className="text-caption text-kin-orange-ink"
                                  title={quota.label}
                                  aria-label={quota.label}
                                >
                                  {quota.line}
                                </span>
                              ) : null}
                              {limitRows.length === 0 && !quota ? (
                                <span className="text-caption text-kin-muted">—</span>
                              ) : null}
                            </div>
                          </td>
                        )}
                        <td className="px-3 py-3 whitespace-nowrap text-right">
                          <RowMenu
                            name={a.name}
                            actions={actions}
                            open={menuFor === a.id}
                            onOpenChange={(open) => setMenuFor(open ? a.id : null)}
                          />
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* The phone's copy of the same list. One row per agent and one `…`
                that opens the same actions in a sheet, from `agentActions`
                above so the two layouts cannot disagree about what exists. */}
            <div className="-mx-4 md:hidden">
              <MobileSection title={tr("agents.catalog")}>
                <MobileCard>
                  {catalogRows.map(({ a, m, usage, status, actions, isDefault, quota }) => {
                    const detail = [
                      m?.version,
                      status.label,
                      authLabel(m?.auth_status),
                      !a.installed ? tr("agents.installToUse") : null,
                      usage ? formatCost(usage.cost) : null,
                      usage ? tr("agents.tasksCount", { count: usage.tasks }) : null,
                    ]
                      .filter(Boolean)
                      .join(" · ");
                    return (
                      <MobileRow
                        key={a.id}
                        title={
                          <span className="flex min-w-0 items-center gap-1.5">
                            <span className="truncate">{a.name}</span>
                            {isDefault ? <DefaultBadge dense label={tr("agents.isDefault")} /> : null}
                          </span>
                        }
                        detail={
                          <span className="flex min-w-0 flex-col">
                            <span className="truncate">{detail}</span>
                            {quota?.detail ? (
                              <span className="truncate text-kin-orange-ink">{quota.detail}</span>
                            ) : null}
                          </span>
                        }
                        trailing={
                          <Button
                            variant="quiet"
                            aria-label={`${tr("agents.actions")} — ${a.name}`}
                            aria-haspopup="dialog"
                            aria-expanded={actionsFor === a.id}
                            onClick={() => setActionsFor(a.id)}
                            className="flex h-11 w-11 items-center justify-center rounded-full p-0 text-subtitle"
                          >
                            …
                          </Button>
                        }
                        className={actions.length === 0 ? "opacity-50" : undefined}
                      />
                    );
                  })}
                </MobileCard>
              </MobileSection>
            </div>
          </div>
        )}

        {/* A stored family this machine has stopped reporting still holds one
            of the ten slots; without a way to remove it the catalog would sit
            full forever. */}
        {/* While the first read is in flight, the empty agent list makes every
            stored family look missing; the section is only true once the
            machine has answered. */}
        {agents !== null && plan.missing.length > 0 && (
          <section className="mt-4 rounded-xl border border-[var(--kin-hairline)] bg-kin-elevated px-4 py-3">
            <p className="text-body font-medium text-kin-text">
              {tr("agents.missingTitle", { count: plan.missing.length })}
            </p>
            <p className="mt-1 text-caption text-kin-muted">{tr("agents.missingHint")}</p>
            <ul className="mt-2 flex flex-wrap gap-2">
              {plan.missing.map((family) => (
                <li
                  key={family}
                  className="flex items-center gap-2 rounded-full bg-[var(--kin-fill)] px-3 py-1 text-caption text-kin-secondary"
                >
                  <span className="font-mono">{family}</span>
                  <Button
                    variant="quiet"
                    className="inline-flex items-center px-1 text-caption text-kin-blue-ink! hover:underline max-md:min-h-11 md:min-h-6"
                    aria-label={tr("agents.removeNamed", { name: family })}
                    onClick={() => removeFamily(family)}
                  >
                    {tr("agents.remove")}
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        )}

        {/* Discovery lives below the catalog on both surfaces. It is a prompt,
            not a second list: nothing here is part of the catalog until the
            confirmation below returns. */}
        {showDiscovered && plan.discovered.length > 0 && (
          <section className="mt-6 rounded-xl border border-[var(--kin-hairline)] bg-kin-elevated px-4 py-3 max-md:-mx-2 max-md:rounded-2xl">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-strong font-medium text-kin-text">
                  {tr("agents.discoveredTitle")}
                </h2>
                <p className="mt-1 text-body text-kin-muted">{tr("agents.discoveredHint")}</p>
              </div>
              <Button
                // `default` + utilities, for the cascade reason above.
                variant="default"
                className="inline-flex min-h-11 shrink-0 items-center bg-transparent px-1 text-body text-kin-blue-ink hover:bg-[var(--kin-fill)] hover:underline"
                onClick={() => setShowDiscovered(false)}
              >
                {tr("agents.hideDiscovered")}
              </Button>
            </div>
            <ul className="mt-2 divide-y divide-[var(--kin-hairline)]">
              {plan.discovered.map((a) => {
                const status = discoveredStatus(a);
                return (
                  <li key={a.id} className="flex items-center justify-between gap-3 py-2">
                    <div className="min-w-0">
                      <div className="truncate text-strong text-kin-text">{a.name}</div>
                      <div className="truncate text-caption text-kin-muted" title={a.reason}>
                        {a.reason ||
                          tr(
                            status === "notInCatalog"
                              ? "agents.availableNotInCatalog"
                              : "agents.notConnected",
                          )}
                      </div>
                    </div>
                    <Button
                      variant="secondary"
                      className="min-h-11 shrink-0 px-3 text-strong"
                      aria-label={tr("agents.addToCatalogAction", { name: a.name })}
                      disabled={offline || full}
                      title={full ? tr("agents.connectFull") : undefined}
                      onClick={() => beginConnect(a)}
                    >
                      {tr("agents.addToCatalog")}
                    </Button>
                  </li>
                );
              })}
            </ul>
            {full && (
              <p className="mt-2 text-caption text-kin-orange-ink">{tr("agents.connectFull")}</p>
            )}
          </section>
        )}

        <Sheet
          open={connectFor !== null}
          onClose={closeConnect}
          dialog
          title={connectFor ? tr("agents.addToCatalogTitle", { name: connectFor.name }) : undefined}
          footer={
            <>
              <SheetPrimaryButton
                onClick={() => void confirmConnect()}
                disabled={connecting || full || offline || !connectFor}
              >
                {connecting
                  ? tr("agents.addingToCatalog")
                  : connectFor
                    ? tr("agents.addToCatalogAction", { name: connectFor.name })
                    : tr("agents.addToCatalog")}
              </SheetPrimaryButton>
              <SheetSecondaryButton onClick={closeConnect}>
                {tr("common.cancel")}
              </SheetSecondaryButton>
            </>
          }
        >
          {connectFor && (
            <div className="space-y-3">
              <p className="text-body leading-5 text-kin-secondary">
                {tr("agents.addToCatalogIntro", { name: connectFor.name })}
              </p>
              <ConnectPolicyCard
                tone="blue"
                title={tr("agents.connectWillTitle")}
                body={tr("agents.connectWillBody")}
              />
              <ConnectPolicyCard
                tone="orange"
                title={tr("agents.connectWontTitle")}
                body={tr("agents.connectWontBody", { name: connectFor.name })}
              />
              <p className="text-caption text-kin-muted">
                {tr("agents.connectCapNote", {
                  count: storedFamilies,
                  limit: CATALOG_LIMIT,
                  next: Math.min(storedFamilies + 1, CATALOG_LIMIT),
                })}
              </p>
              {full && (
                <p className="text-body text-kin-orange-ink" role="alert">
                  {tr("agents.connectFull")}
                </p>
              )}
              {offline && (
                <p className="text-body text-kin-orange-ink" role="status">
                  {tr("agents.offlineAction")}
                </p>
              )}
              {connectError && (
                <p className="text-body text-kin-red-ink" role="alert">
                  {connectError}
                </p>
              )}
            </div>
          )}
        </Sheet>

        <ActionSheet
          open={actionAgent !== null}
          onClose={() => setActionsFor(null)}
          title={actionAgent?.name}
          subtitle={
            actionAgent ? rowStatus(actionAgent, checkingFor(actionAgent)).label : undefined
          }
          rows={actionItems.map((action) => ({
            id: action.key,
            label: action.label,
            hint: action.hint,
            disabled: action.disabled,
            onSelect: action.run,
          }))}
        />
      </div>
    </div>
  );
}

function SortTh({
  colKey,
  active,
  dir,
  onSort,
  children,
  className = "",
  align = "left",
}: {
  colKey: AgentSortKey;
  active: boolean;
  dir: AgentSortDir;
  onSort: (key: AgentSortKey) => void;
  /** A string, not a node: the facade derives the button's name from it. */
  children: string;
  className?: string;
  align?: "left" | "right";
}) {
  const marker = active ? (dir === "asc" ? " ↑" : " ↓") : "";
  return (
    <th
      aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : "none"}
      className={`px-3 py-2.5 font-semibold whitespace-nowrap ${
        align === "right" ? "text-right" : "text-left"
      } ${className}`}
    >
      <Button
        variant="default"
        onClick={() => onSort(colKey)}
        aria-label={`${children}${marker}`}
        className={`inline-flex items-center gap-0.5 bg-transparent px-0 py-0 text-caption hover:bg-[var(--kin-fill)] hover:text-kin-text ${
          active ? "text-kin-text" : "text-kin-muted"
        }`}
      >
        {children}
        <span className="tabular-nums text-micro w-3">{marker}</span>
      </Button>
    </th>
  );
}

/** A usage interval with three stops, over the shared radio group. */
function RangePicker({
  value,
  onChange,
}: {
  value: UsageDays;
  onChange: (next: UsageDays) => void;
}) {
  const tr = useT();
  const RANGES: UsageDays[] = [7, 30, 90];
  const label = (d: UsageDays) =>
    d === 7 ? tr("usage.thisWeek") : d === 30 ? tr("usage.days30") : tr("usage.days90");

  return (
    <RadioGroup
      value={value}
      onChange={onChange}
      options={RANGES.map((d) => ({ value: d, label: label(d) }))}
      ariaLabel={tr("agents.rangeLabel")}
    />
  );
}

function RowMenu({
  name,
  actions,
  open,
  onOpenChange,
}: {
  name: string;
  actions: AgentAction[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const tr = useT();
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const label = `${tr("agents.actions")} — ${name}`;

  return (
    <div className="relative inline-block text-left">
      <Button
        ref={buttonRef}
        variant="quiet"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        onClick={() => onOpenChange(!open)}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown") return;
          event.preventDefault();
          onOpenChange(true);
        }}
        className="h-8 w-8 flex-none rounded-lg border border-[var(--kin-hairline-strong)] p-0"
      >
        ⋯
      </Button>
      <Menu
        open={open}
        onOpenChange={onOpenChange}
        triggerRef={buttonRef}
        label={label}
        items={actions.map((action) => ({
          id: action.key,
          label: action.label,
          description: action.hint,
          disabled: action.disabled,
          onSelect: action.run,
        }))}
        align="right"
        width={256}
      />
    </div>
  );
}

function messageOf(error: unknown): string {
  return error instanceof ApiError ? error.message : String(error);
}

function clock(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function AlertBanner({
  tone,
  message,
  className = "",
  actionLabel,
  onAction,
}: {
  tone: "red" | "orange";
  message: string;
  className?: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  const palette =
    tone === "red"
      ? "border-kin-red/40 bg-kin-red/10 text-kin-red-ink"
      : "border-kin-orange/40 bg-kin-orange/10 text-kin-orange-ink";
  return (
    <div
      className={`flex items-start justify-between gap-3 rounded-xl border px-4 py-2.5 text-body ${palette} ${className}`}
      role="alert"
    >
      <span>{message}</span>
      {actionLabel && onAction && (
        <Button variant="quiet" className="shrink-0" onClick={onAction}>
          {actionLabel}
        </Button>
      )}
    </div>
  );
}

function LimitProgressRow({
  barPct,
  textClass,
  barClass,
  label,
}: {
  barPct: number;
  textClass: string;
  barClass: string;
  label: string;
}) {
  return (
    <span className={`flex items-center gap-1.5 text-caption ${textClass}`}>
      <span className="h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-[var(--kin-fill)]">
        <span className={`block h-full rounded-full ${barClass}`} style={{ width: `${barPct}%` }} />
      </span>
      <span className="tabular-nums">{label}</span>
    </span>
  );
}

function ConnectPolicyCard({
  tone,
  title,
  body,
}: {
  tone: "blue" | "orange";
  title: string;
  body: string;
}) {
  const borderBg =
    tone === "blue" ? "border-kin-blue/30 bg-kin-blue/5" : "border-kin-orange/30 bg-kin-orange/5";
  return (
    <div className={`rounded-xl border px-3 py-2.5 ${borderBg}`}>
      <p className="text-strong font-medium text-kin-text">{title}</p>
      <p className="mt-1 text-body leading-5 text-kin-secondary">{body}</p>
    </div>
  );
}
