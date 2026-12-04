import { useCallback, useEffect, useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import {
  ApiError,
  activateProvider,
  createProvider,
  deleteProvider,
  getSettings,
  listAgentProviders,
  listAgents,
  listProviderModels,
  listProviders,
  updateProvider,
  updateSettings,
  type AgentInfo,
  type AgentProvider,
  type ProviderEntry,
  type Settings,
} from "../api/client";
import { SkeletonLine, SlowConnectHint } from "../components/Skeleton";
import { MobileEmpty } from "../components/mobile/MobileList";
import { IconAlert } from "../components/icons";
import {
  AGENT_ROLES_CHANGED_EVENT,
  parseAgentRoles,
  serializeAgentRoles,
  type AgentRole,
} from "../lib/agentRoles";
import { importToast } from "../lib/agentSessionImport";
import { useAgentSessionImport } from "../hooks/useAgentSessionImport";
import { refreshMachines } from "../hooks/useMachines";
import {
  LocalAgentSettingsSection,
  type AgentProvidersStatus,
} from "../components/settings/LocalAgentSettingsSection";
import {
  ProviderSettingsSection,
  type AgentCatalogStatus,
} from "../components/settings/ProviderSettingsSection";
import { AccountSection } from "../components/settings/AccountSection";
import { PushPermissionRow } from "../components/settings/PushPermissionRow";
import {
  SettingsLayout,
  SettingsRow,
  SettingsSection,
  SettingsTabPanel,
  type SettingsTabItem,
} from "../components/settings/SettingsPrimitives";
import Button from "../components/ui/Button";
import TextArea from "../components/ui/TextArea";
import { normalizeSettingsTab, type SettingsTabId } from "../lib/areaNavigation";
import { useSlowHint } from "../hooks/useSlowHint";
import { useLeaveGuard } from "../hooks/useLeaveGuard";
import { runGuardedNavigation } from "../lib/leaveGuard";
import { applyTheme, getThemeMode, setThemeMode, type ThemeMode } from "../lib/theme";
import { useAppStore } from "../store/appStore";
import { useT } from "../i18n/react";
import AgentsPage from "./AgentsPage";

type SettingsDraft = {
  priceTable: string;
  agentLimits: string;
  roles: AgentRole[];
  agentDefault: string;
  limitPolicy: string;
  limitFallback: string;
};

type SaveScope = "price" | "agentLimits" | "limitPolicy";

const EMPTY_SETTINGS_DRAFT: SettingsDraft = {
  priceTable: "",
  agentLimits: "",
  roles: [],
  agentDefault: "",
  limitPolicy: "wait",
  limitFallback: "[]",
};

function prettyJSON(raw: string | undefined, fallback: string): string {
  try {
    return JSON.stringify(JSON.parse(raw || fallback), null, 2);
  } catch {
    return raw ?? fallback;
  }
}

function settingsTabPath(tab: SettingsTabId, pathname: string, search: string): string {
  const params = new URLSearchParams(search);
  if (tab === "general") params.delete("tab");
  else params.set("tab", tab);
  const query = params.toString();
  return query ? `${pathname}?${query}` : pathname;
}

function settingsDraftKey(value: SettingsDraft): string {
  return JSON.stringify([
    value.priceTable,
    value.agentLimits,
    value.roles.map((role) => [role.id, role.name, role.prompt]),
    value.agentDefault,
    value.limitPolicy,
    value.limitFallback,
  ]);
}

function settingsDraftFromServer(settings: Settings): SettingsDraft {
  return {
    priceTable: prettyJSON(settings.price_table, "{}"),
    agentLimits: prettyJSON(settings.agent_limits, "{}"),
    roles: parseAgentRoles(settings.agent_roles),
    agentDefault: settings["agent.default"] ?? "",
    limitPolicy: (settings.limit_policy as string) || "wait",
    limitFallback: settings["limit_policy.fallback_agents"] || "[]",
  };
}

type ProviderDraft = {
  name: string;
  base: string;
  key: string;
  model: string;
  stream: boolean;
  keyDirty: boolean;
};

const EMPTY_PROVIDER_DRAFT: ProviderDraft = {
  name: "",
  base: "",
  key: "",
  model: "",
  stream: false,
  keyDirty: false,
};

function providerDraftKey(value: ProviderDraft): string {
  return JSON.stringify([
    value.name,
    value.base,
    value.key,
    value.model.trim(),
    value.stream,
    value.keyDirty,
  ]);
}

function errMsg(e: unknown): string {
  return e instanceof ApiError ? e.message : String(e);
}

function ScopeError({ id, message }: { id: string; message?: string }) {
  return message ? (
    <p id={id} aria-live="assertive" className="text-body leading-4 text-kin-red-ink">
      {message}
    </p>
  ) : null;
}

export default function SettingsPage() {
  const tr = useT();
  const [settings, setSettings] = useState<Settings | null>(null);
  const [draft, setDraft] = useState<SettingsDraft>(EMPTY_SETTINGS_DRAFT);
  const { importing: importingEveryMachine, importEveryMachine } = useAgentSessionImport();
  const [refreshingAgentCatalog, setRefreshingAgentCatalog] = useState(false);
  const [providers, setProviders] = useState<ProviderEntry[]>([]);
  const [activeProviderId, setActiveProviderId] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null); // null = closed, "" = new
  const [providerForm, setProviderForm] = useState<ProviderDraft>(EMPTY_PROVIDER_DRAFT);
  const [provBusy, setProvBusy] = useState(false);
  const [provModelState, setProvModelState] = useState<{
    options: string[];
    loading: boolean;
    error: string | null;
  }>({ options: [], loading: false, error: null });
  const [agentCatalog, setAgentCatalog] = useState<{
    status: AgentCatalogStatus;
    agents: AgentInfo[];
  }>({ status: "loading", agents: [] });
  const [agentProviderState, setAgentProviderState] = useState<{
    status: AgentProvidersStatus;
    providers: AgentProvider[];
    error: string | null;
  }>({ status: "loading", providers: [], error: null });
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [scopeErrors, setScopeErrors] = useState<Partial<Record<SaveScope, string>>>({});
  const [reveal, setReveal] = useState(false);
  const [busy, setBusy] = useState(false);
  const [theme, setTheme] = useState<ThemeMode>(() => getThemeMode());
  const location = useLocation();
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState<SettingsTabId>(() =>
    normalizeSettingsTab(new URLSearchParams(location.search).get("tab")),
  );
  useEffect(() => {
    setActiveTab(normalizeSettingsTab(new URLSearchParams(location.search).get("tab")));
  }, [location.search]);
  const selectTab = useCallback(
    (tab: SettingsTabId) => {
      const path = settingsTabPath(tab, location.pathname, location.search);
      if (!runGuardedNavigation(() => navigate(path, { replace: true }), true)) return;
      setActiveTab(tab);
    },
    [navigate, location.pathname, location.search],
  );
  const reconnectGen = useAppStore((s) => s.reconnectGen);
  const online = useAppStore((s) => s.wsStatus) !== "disconnected";
  const pushToast = useAppStore((s) => s.pushToast);
  const slow = useSlowHint(!settings && !loadError);
  const [settingsBaseline, setSettingsBaseline] = useState<string | null>(null);
  const [providerBaseline, setProviderBaseline] = useState<string | null>(null);

  const patchDraft = useCallback(
    (patch: Partial<SettingsDraft>) => setDraft((prev) => ({ ...prev, ...patch })),
    [],
  );
  const patchProvider = useCallback(
    (patch: Partial<ProviderDraft>) => setProviderForm((prev) => ({ ...prev, ...patch })),
    [],
  );

  const draftValuesRef = useRef(draft);
  draftValuesRef.current = draft;
  const serverDraftRef = useRef<SettingsDraft | null>(null);
  const settingsDirty =
    settings !== null && settingsBaseline !== null && settingsDraftKey(draft) !== settingsBaseline;

  const providerDraft = editingId === null ? null : providerDraftKey(providerForm);
  const providerValuesRef = useRef(providerForm);
  providerValuesRef.current = providerForm;
  const providerDirty =
    providerDraft !== null && providerBaseline !== null && providerDraft !== providerBaseline;
  const formDirty = settingsDirty || providerDirty;

  const canLeaveSettings = useCallback(
    () => !formDirty || window.confirm(tr("settings.discardConfirm")),
    [formDirty, tr],
  );
  useLeaveGuard(canLeaveSettings, formDirty);

  useEffect(() => {
    if (!formDirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [formDirty]);

  const reconcileDraft = useCallback((nextSettings: Settings, against: SettingsDraft | null) => {
    const next = settingsDraftFromServer(nextSettings);
    const current = draftValuesRef.current;
    if (against) {
      const pick = <K extends keyof SettingsDraft>(key: K): SettingsDraft[K] =>
        JSON.stringify(current[key]) !== JSON.stringify(against[key]) ? current[key] : next[key];
      setDraft({
        priceTable: pick("priceTable"),
        agentLimits: pick("agentLimits"),
        roles: pick("roles"),
        agentDefault: pick("agentDefault"),
        limitPolicy: pick("limitPolicy"),
        limitFallback: pick("limitFallback"),
      });
    } else {
      setDraft(next);
    }
    serverDraftRef.current = next;
    setSettingsBaseline(settingsDraftKey(next));
  }, []);

  const agentCatalogSeq = useRef(0);
  const loadAgentCatalog = useCallback(async () => {
    const seq = ++agentCatalogSeq.current;
    setAgentCatalog((previous) =>
      previous.status === "loading" ? previous : { ...previous, status: "loading" },
    );
    try {
      const agents = await listAgents();
      if (seq === agentCatalogSeq.current) setAgentCatalog({ status: "ready", agents });
    } catch {
      if (seq === agentCatalogSeq.current) {
        setAgentCatalog((previous) => ({ status: "failed", agents: previous.agents }));
      }
    }
  }, []);

  const agentProvidersSeq = useRef(0);
  const agentProvidersRead = useRef(false);
  const readAgentProviders = useCallback(async () => {
    const seq = ++agentProvidersSeq.current;
    setAgentProviderState((prev) => ({ ...prev, status: "loading", error: null }));
    try {
      const providers = await listAgentProviders();
      if (seq === agentProvidersSeq.current) {
        setAgentProviderState({ status: "ready", providers, error: null });
      }
    } catch (e) {
      if (seq === agentProvidersSeq.current) {
        setAgentProviderState((prev) => ({ ...prev, status: "failed", error: errMsg(e) }));
      }
    }
  }, []);

  const loadSeq = useRef(0);
  const load = useCallback(
    async (preserveDirty = false) => {
      const seq = ++loadSeq.current;
      setError(null);
      setLoadError(null);
      try {
        const s = await getSettings();
        if (seq !== loadSeq.current) return;
        setSettings(s);
        reconcileDraft(s, preserveDirty ? serverDraftRef.current : null);
        setActiveProviderId(s["provider.active_id"] ?? "");
        void loadAgentCatalog();
        try {
          const reg = await listProviders();
          if (seq !== loadSeq.current) return;
          setProviders(reg.providers ?? []);
          setActiveProviderId(reg.active_id ?? s["provider.active_id"] ?? "");
        } catch {
          if (seq === loadSeq.current) setProviders([]);
        }
      } catch (e) {
        if (seq !== loadSeq.current) return;
        if (e instanceof ApiError && e.status === 401) return;
        setLoadError(errMsg(e));
      }
    },
    [reconcileDraft, loadAgentCatalog],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const seenReconnect = useRef(reconnectGen);
  useEffect(() => {
    if (reconnectGen === seenReconnect.current) return;
    seenReconnect.current = reconnectGen;
    void load(true);
  }, [reconnectGen, load]);

  const seenProviderReconnect = useRef(reconnectGen);
  useEffect(() => {
    const reconnected = reconnectGen !== seenProviderReconnect.current;
    seenProviderReconnect.current = reconnectGen;
    if (activeTab !== "agents" || (!reconnected && agentProvidersRead.current)) return;
    agentProvidersRead.current = true;
    void readAgentProviders();
  }, [reconnectGen, activeTab, readAgentProviders]);

  const save = async (scope?: SaveScope) => {
    setBusy(true);
    setError(null);
    setScopeErrors({});
    const jsonFields: [SaveScope, string, string][] = [
      ["price", draft.priceTable, "settings.price.invalidJson"],
      ["agentLimits", draft.agentLimits, "settings.agentLimits.invalidJson"],
    ];
    for (const [key, raw, errKey] of jsonFields) {
      try {
        JSON.parse(raw);
      } catch {
        setScopeErrors({ [key]: tr(errKey) });
        setBusy(false);
        return;
      }
    }
    try {
      const submitted = draftValuesRef.current;
      const body: Parameters<typeof updateSettings>[0] = {
        price_table: draft.priceTable,
        agent_limits: draft.agentLimits,
        agent_roles: serializeAgentRoles(draft.roles),
        "agent.default": draft.agentDefault.trim(),
        limit_policy: draft.limitPolicy,
        "limit_policy.fallback_agents": draft.limitFallback.trim() || "[]",
      };
      const s = await updateSettings(body);
      setSettings(s);
      setActiveProviderId(s["provider.active_id"] ?? activeProviderId);
      reconcileDraft(s, submitted);
      pushToast(tr("settings.saved"), "info");
      window.dispatchEvent(new Event("kin:agent-sessions-changed"));
      window.dispatchEvent(new Event(AGENT_ROLES_CHANGED_EVENT));
      void refreshMachines();
      void loadAgentCatalog();
    } catch (e) {
      const message = errMsg(e);
      if (scope) setScopeErrors({ [scope]: message });
      else setError(message);
    } finally {
      setBusy(false);
    }
  };

  const importSessions = async (agentId?: string) => {
    setError(null);
    try {
      const result = await importEveryMachine(agentId ? [agentId] : undefined);
      window.dispatchEvent(
        new CustomEvent("kin:agent-sessions-changed", { detail: { skipAutoImport: true } }),
      );
      const toast = importToast(result, tr);
      pushToast(toast.message, toast.kind);
    } catch (e) {
      setError(errMsg(e));
    }
  };

  const refreshAgentCatalog = async () => {
    setRefreshingAgentCatalog(true);
    agentProvidersRead.current = true;
    try {
      await Promise.all([loadAgentCatalog(), readAgentProviders()]);
    } finally {
      setRefreshingAgentCatalog(false);
    }
  };

  const resetProviderUi = () => {
    setReveal(false);
    setProvModelState({ options: [], loading: false, error: null });
  };

  const openProviderForm = (entry?: ProviderEntry) => {
    const next: ProviderDraft = entry
      ? {
          name: entry.name || "",
          base: entry.base_url || "",
          key: entry.api_key || "",
          model: entry.model || "",
          stream: !!entry.stream,
          keyDirty: false,
        }
      : EMPTY_PROVIDER_DRAFT;
    setEditingId(entry ? entry.id : "");
    setProviderForm(next);
    resetProviderUi();
    setProviderBaseline(providerDraftKey(next));
  };

  const closeProviderForm = () => {
    setEditingId(null);
    patchProvider({ keyDirty: false });
    resetProviderUi();
    setProviderBaseline(null);
  };

  const fetchProviderModels = async () => {
    const base = providerForm.base.trim();
    if (!base) {
      setProvModelState((prev) => ({
        ...prev,
        error: tr("settings.provider.modelsNeedBaseUrl"),
      }));
      return;
    }
    setProvModelState((prev) => ({ ...prev, loading: true, error: null }));
    try {
      const res = await listProviderModels({
        id: editingId || undefined,
        kind: "openai-compatible",
        base_url: base,
        api_key: providerForm.keyDirty ? providerForm.key.trim() : undefined,
      });
      const options = res.models ?? [];
      setProvModelState({
        options,
        loading: false,
        error: options.length ? null : tr("settings.provider.modelsEmpty"),
      });
    } catch (e) {
      setProvModelState({ options: [], loading: false, error: errMsg(e) });
    }
  };

  const runProviderMutation = async (
    toastKey: string,
    fn: () => Promise<{ active_id: string; providers: ProviderEntry[] } | null>,
  ) => {
    setProvBusy(true);
    setError(null);
    try {
      const reg = await fn();
      if (!reg) return;
      setProviders(reg.providers ?? []);
      setActiveProviderId(reg.active_id ?? "");
      setSettings(await getSettings());
      pushToast(tr(toastKey), "info");
      void loadAgentCatalog();
    } catch (e) {
      setError(errMsg(e));
    } finally {
      setProvBusy(false);
    }
  };

  const saveProvider = async () => {
    const base = providerForm.base.trim();
    const model = providerForm.model.trim();
    if (!base || !model) {
      setError(tr("settings.provider.required"));
      return;
    }
    const submitted = providerDraftKey(providerValuesRef.current);
    const submittedEditingId = editingId;
    await runProviderMutation("settings.provider.savedEntry", async () => {
      const payload: Parameters<typeof createProvider>[0] = {
        name: providerForm.name.trim(),
        kind: "openai-compatible",
        base_url: base,
        model,
        stream: providerForm.stream,
        // New entries become active; edits keep current active selection.
        active: editingId === "" ? true : undefined,
      };
      if (providerForm.keyDirty) {
        if (!providerForm.key.trim()) {
          payload.clear_api_key = true;
          payload.api_key = "";
        } else {
          payload.api_key = providerForm.key.trim();
        }
      }
      const reg = editingId
        ? await updateProvider(editingId, payload)
        : await createProvider(payload);
      if (providerDraftKey(providerValuesRef.current) === submitted) {
        closeProviderForm();
      } else {
        if (submittedEditingId === "") setEditingId(reg.active_id);
        setProviderBaseline(submitted);
      }
      return reg;
    });
  };

  const onActivateProvider = (id: string) =>
    runProviderMutation("settings.provider.switched", () => activateProvider(id));

  const onDeleteProvider = async (id: string) => {
    if (!window.confirm(tr("settings.provider.confirmDelete"))) return;
    await runProviderMutation("settings.provider.deleted", async () => {
      const reg = await deleteProvider(id);
      if (editingId === id) closeProviderForm();
      return reg;
    });
  };

  const resetPriceDefaults = async () => {
    setBusy(true);
    setScopeErrors((prev) => ({ ...prev, price: undefined }));
    try {
      // Clear override → server returns embedded LiteLLM defaults.
      const s = await updateSettings({ price_table: "" });
      setSettings(s);
      patchDraft({ priceTable: prettyJSON(s.price_table, "") });
      pushToast(tr("settings.saved"), "info");
    } catch (e) {
      setScopeErrors((prev) => ({ ...prev, price: errMsg(e) }));
    } finally {
      setBusy(false);
    }
  };

  if (!settings) {
    return (
      <div
        className={[
          "flex-1 overflow-y-auto overflow-x-hidden kin-scroll phone-footer-clearance px-4 sm:px-6 py-6",
          loadError ? "" : "space-y-4",
        ]
          .filter(Boolean)
          .join(" ")}
      >
        <h1 className="hidden text-hero font-bold md:block">{tr("settings.title")}</h1>
        {loadError ? (
          <div role="alert" className="mt-3">
            <MobileEmpty
              icon={<IconAlert size={30} />}
              title={tr("settings.loadFailed")}
              hint={tr("settings.loadFailedHint")}
              action={
                <Button
                  onClick={() => {
                    setLoadError(null);
                    void load();
                  }}
                >
                  {tr("common.retry")}
                </Button>
              }
            />
            <p className="px-8 pb-2 text-center text-caption leading-4 text-kin-muted break-words">
              {loadError}
            </p>
          </div>
        ) : (
          <>
            <SlowConnectHint show={slow} />
            <div className="rounded-xl border border-[var(--kin-hairline)] p-4 space-y-3">
              <SkeletonLine className="h-40 w-40" />
              <SkeletonLine className="h-4 w-1/2" />
              <SkeletonLine className="h-4 w-2/3" />
            </div>
          </>
        )}
      </div>
    );
  }

  const themeSummary = tr(`settings.appearance.${theme}`);
  const activeProvider =
    providers.find((entry) => entry.id === activeProviderId) ??
    providers.find((entry) => entry.active);
  const providerSummary = activeProvider?.name || undefined;
  const limitSummary =
    draft.limitPolicy === "wait"
      ? tr("settings.summary.limitWait")
      : draft.limitPolicy === "ask"
        ? tr("settings.summary.limitAsk")
        : draft.limitPolicy === "switch"
          ? tr("settings.summary.limitSwitch")
          : undefined;

  const settingsTabs: SettingsTabItem[] = [
    {
      id: "general",
      label: tr("settings.tabs.general"),
      description: tr("settings.tabs.generalDesc"),
      summary: themeSummary,
    },
    {
      id: "agents",
      label: tr("settings.tabs.agents"),
      description: tr("settings.tabs.agentsDesc"),
    },
    {
      id: "operations",
      label: tr("settings.tabs.operations"),
      description: tr("settings.tabs.operationsDesc"),
    },
    {
      id: "providers",
      label: tr("settings.tabs.providers"),
      description: tr("settings.tabs.providersDesc"),
      summary: providerSummary,
    },
    {
      id: "advanced",
      label: tr("settings.tabs.advanced"),
      description: tr("settings.tabs.advancedDesc"),
      summary: limitSummary,
    },
  ];

  return (
    <SettingsLayout
      title={tr("settings.title")}
      subtitle={tr("settings.subtitle")}
      tabs={settingsTabs}
      activeTab={activeTab}
      onTabChange={selectTab}
    >
      {loadError ? (
        <p
          className="rounded-lg border border-kin-orange/30 bg-kin-orange/10 px-3 py-2 text-body leading-4 text-kin-orange-ink"
          role="alert"
        >
          {tr("settings.disconnected")}
        </p>
      ) : null}

      {error ? (
        <p
          className="rounded-lg border border-kin-red/30 bg-kin-red/10 px-3 py-2 text-body leading-4 text-kin-red-ink"
          role="alert"
        >
          {error}
        </p>
      ) : null}

      <ProviderSettingsSection
        active={activeTab === "providers"}
        providers={providers}
        activeProviderId={activeProviderId}
        providerBusy={provBusy}
        editingId={editingId}
        providerName={providerForm.name}
        providerBaseUrl={providerForm.base}
        providerApiKey={providerForm.key}
        providerModel={providerForm.model}
        providerStream={providerForm.stream}
        revealApiKey={reveal}
        providerModelOptions={provModelState.options}
        providerModelLoading={provModelState.loading}
        providerModelError={provModelState.error}
        agentDefault={draft.agentDefault}
        agentList={agentCatalog.agents}
        agentCatalogStatus={agentCatalog.status}
        onRetryAgentCatalog={() => void loadAgentCatalog()}
        settingsBusy={busy}
        onAddProvider={() => openProviderForm()}
        onActivateProvider={(id) => void onActivateProvider(id)}
        onEditProvider={openProviderForm}
        onDeleteProvider={(id) => void onDeleteProvider(id)}
        onProviderNameChange={(name) => patchProvider({ name })}
        onProviderBaseUrlChange={(base) => patchProvider({ base })}
        onProviderApiKeyChange={(key) => patchProvider({ key })}
        onProviderApiKeyDirty={(keyDirty) => patchProvider({ keyDirty })}
        onProviderModelChange={(model) => patchProvider({ model })}
        onProviderStreamChange={(stream) => patchProvider({ stream })}
        onToggleApiKeyReveal={() => setReveal((value) => !value)}
        onFetchProviderModels={() => void fetchProviderModels()}
        onCloseProviderForm={closeProviderForm}
        onSaveProvider={() => void saveProvider()}
        onAgentDefaultChange={(agentDefault) => patchDraft({ agentDefault })}
        onSaveSettings={() => void save()}
      />

      <LocalAgentSettingsSection
        active={activeTab === "agents"}
        agentProviders={agentProviderState.providers}
        providersStatus={agentProviderState.status}
        providersError={agentProviderState.error}
        online={online}
        refreshingAgentCatalog={refreshingAgentCatalog}
        importingSessions={importingEveryMachine}
        settingsBusy={busy}
        onRefreshAgentCatalog={() => void refreshAgentCatalog()}
        onImportSessions={() => void importSessions()}
        onImportProviderSessions={(agentId) => void importSessions(agentId)}
        onSaveSettings={() => void save()}
        roles={draft.roles}
        onRolesChange={(nextRoles) => patchDraft({ roles: nextRoles })}
      />

      {/* Operations hosts the agent console itself. The panel stays mounted so
          a tab switch is never a departure, but the page inside is rendered
          only while its tab is open: opening Settings must not start the
          console's reads (AGENTS.md, passive views). E4a moves the body. */}
      <SettingsTabPanel id="operations" active={activeTab === "operations"}>
        {activeTab === "operations" ? <AgentsPage embedded /> : null}
      </SettingsTabPanel>

      {/* Appearance (design 3c / 3e) */}
      <SettingsTabPanel id="general" active={activeTab === "general"}>
        <SettingsSection title={tr("settings.appearance.heading")}>
          <div className="flex flex-wrap gap-2">
            {(["system", "light", "dark"] as const).map((value) => (
              <Button
                key={value}
                variant="secondary"
                aria-pressed={theme === value}
                onClick={() => {
                  setTheme(value);
                  setThemeMode(value);
                  applyTheme(value);
                }}
                className={[
                  "px-3 text-strong font-medium",
                  theme === value
                    ? "border-kin-blue bg-kin-blue/15 text-kin-blue-ink"
                    : "border-[var(--kin-hairline)] text-kin-secondary hover:bg-[var(--kin-fill)]",
                ].join(" ")}
              >
                {tr(`settings.appearance.${value}`)}
              </Button>
            ))}
          </div>
        </SettingsSection>
        <AccountSection />
        {/* The iPhone shell's only remaining notification control: iOS adds
            Kin to Settings → Notifications only after the app asked once, and
            that ask must be a tap. Renders nothing once granted. */}
        <PushPermissionRow />
      </SettingsTabPanel>

      {/* Price table (M4) — defaults from open LiteLLM price list */}
      <SettingsTabPanel id="advanced" active={activeTab === "advanced"}>
        <SettingsSection
          title={tr("settings.price.heading")}
          titleId="settings-price-heading"
          action={
            <a
              href="https://github.com/BerriAI/litellm"
              target="_blank"
              rel="noreferrer"
              className="inline-flex min-h-11 touch-floor items-center text-caption text-kin-blue-ink hover:underline shrink-0 sm:min-h-0"
              title={tr("settings.price.sourceHint")}
            >
              {tr("settings.price.sourceName")} ↗
            </a>
          }
        >
          <p id="settings-price-description" className="text-body text-kin-muted leading-prose">
            {tr("settings.price.descA")}
            <code className="text-kin-secondary">total_cost_usd</code>
            {tr("settings.price.descB")}
            <a
              href="https://github.com/BerriAI/litellm/blob/main/model_prices_and_context_window.json"
              target="_blank"
              rel="noreferrer"
              className="text-kin-blue-ink hover:underline py-2"
            >
              {tr("settings.price.sourceName")}
            </a>
            {tr("settings.price.descC")}
            <code className="text-kin-secondary">
              {`{"model": {"in": 1.25, "out": 10.0, "ctx": 400000}}`}
            </code>
          </p>
          <p className="text-caption text-kin-muted">{tr("settings.price.ctxHint")}</p>
          <p className="text-caption text-kin-muted">
            {tr("settings.price.sourceHint")}
            {" · "}
            {tr("settings.price.overrideHint")}
          </p>
          <TextArea
            label={tr("settings.price.heading")}
            isLabelHidden
            value={draft.priceTable}
            onChange={(e) => patchDraft({ priceTable: e.target.value })}
            rows={10}
            spellCheck={false}
            aria-describedby={
              scopeErrors.price
                ? "settings-price-description settings-price-error"
                : "settings-price-description"
            }
            className="font-mono text-body leading-4 resize-y min-h-40"
          />
          <div className="flex flex-wrap items-center gap-3">
            <Button disabled={busy} onClick={() => void save("price")}>
              {busy ? tr("settings.saving") : tr("settings.price.save")}
            </Button>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => void resetPriceDefaults()}
              title={tr("settings.price.sourceHint")}
            >
              {tr("settings.price.resetDefaults")}
            </Button>
          </div>
          <ScopeError id="settings-price-error" message={scopeErrors.price} />
        </SettingsSection>

        {/* Agent usage limits */}
        <SettingsSection
          title={tr("settings.agentLimits.heading")}
          titleId="settings-agent-limits-heading"
        >
          <p id="settings-agent-limits-description" className="text-body leading-4 text-kin-muted">
            {tr("settings.agentLimits.desc")}
            <code className="text-kin-secondary">{tr("settings.agentLimits.shape")}</code>
          </p>
          <TextArea
            label={tr("settings.agentLimits.heading")}
            isLabelHidden
            value={draft.agentLimits}
            onChange={(e) => patchDraft({ agentLimits: e.target.value })}
            rows={6}
            spellCheck={false}
            aria-describedby={
              scopeErrors.agentLimits
                ? "settings-agent-limits-description settings-agent-limits-error"
                : "settings-agent-limits-description"
            }
            className="font-mono text-body leading-4 resize-y min-h-24"
          />
          <Button disabled={busy} onClick={() => void save("agentLimits")}>
            {busy ? tr("settings.saving") : tr("settings.agentLimits.save")}
          </Button>
          <ScopeError id="settings-agent-limits-error" message={scopeErrors.agentLimits} />
        </SettingsSection>
        {/* Rate-limit policy */}
        <SettingsSection title={tr("settings.limitPolicy.heading")}>
          <p className="text-body leading-4 text-kin-muted">{tr("settings.limitPolicy.desc")}</p>
          <div className="flex flex-col gap-2">
            {(
              [
                ["wait", "settings.limitPolicy.wait"],
                ["ask", "settings.limitPolicy.ask"],
                ["switch", "settings.limitPolicy.switch"],
              ] as const
            ).map(([value, labelKey]) => (
              <label
                key={value}
                className="flex items-center gap-2 text-strong text-kin-secondary cursor-pointer"
              >
                <input
                  type="radio"
                  name="limit_policy"
                  value={value}
                  checked={draft.limitPolicy === value}
                  onChange={() => patchDraft({ limitPolicy: value })}
                />
                {tr(labelKey)}
              </label>
            ))}
          </div>
          {draft.limitPolicy === "switch" ? (
            <SettingsRow
              label={tr("settings.limitPolicy.fallback")}
              description={tr("settings.limitPolicy.fallbackHint")}
              labelId="limit-policy-fallback-label"
              descriptionId="limit-policy-fallback-hint"
            >
              <input
                value={draft.limitFallback}
                onChange={(e) => patchDraft({ limitFallback: e.target.value })}
                className="kin-input font-mono text-body leading-4"
                spellCheck={false}
                aria-labelledby="limit-policy-fallback-label"
                aria-describedby="limit-policy-fallback-hint"
              />
            </SettingsRow>
          ) : null}
          <Button disabled={busy} onClick={() => void save("limitPolicy")}>
            {busy ? tr("settings.saving") : tr("settings.limitPolicy.save")}
          </Button>
          <ScopeError id="settings-limit-policy-error" message={scopeErrors.limitPolicy} />
        </SettingsSection>
      </SettingsTabPanel>
    </SettingsLayout>
  );
}
