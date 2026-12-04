// @vitest-environment jsdom
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { canImportAgentSessions, LocalAgentSettingsSection } from "./LocalAgentSettingsSection";
import type { AgentProvider } from "../../api/client";
import { setLocale, t } from "../../i18n";

beforeEach(() => setLocale("en"));
afterEach(() => vi.unstubAllGlobals());

const provider = (over: Partial<AgentProvider> & { id: string }): AgentProvider => ({
  name: over.id,
  kind: "cli",
  state: "available",
  installed: true,
  available: true,
  last_scanned_at: "2026-10-26T09:07:00",
  ...over,
});

const codex = provider({
  id: "codex",
  name: "Codex",
  capabilities: [{ capability: "session_list", state: "available" }],
});
const claude = provider({
  id: "claude-code",
  name: "Claude Code",
  capabilities: [{ capability: "session_list", state: "available" }],
});
const gemini = provider({
  id: "gemini-cli",
  name: "Gemini CLI",
  state: "unsupported",
  installed: false,
  available: false,
  capabilities: [{ capability: "session_list", state: "unsupported" }],
});

const hhmm = (iso: string) => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
const lastDetected = (iso: string) => t("settings.localAgents.lastDetected", { value: hhmm(iso) });
const group = (title: string) =>
  screen.getByRole("heading", { name: title, level: 2 }).closest("section") as HTMLElement;

function renderSection(over: Partial<ComponentProps<typeof LocalAgentSettingsSection>> = {}) {
  return render(
    <LocalAgentSettingsSection
      active
      agentProviders={[codex]}
      providersStatus="ready"
      providersError={null}
      online
      refreshingAgentCatalog={false}
      importingSessions={false}
      settingsBusy={false}
      onRefreshAgentCatalog={vi.fn()}
      onImportSessions={vi.fn()}
      onImportProviderSessions={vi.fn()}
      onSaveSettings={vi.fn()}
      roles={[]}
      onRolesChange={vi.fn()}
      {...over}
    />,
  );
}

describe("LocalAgentSettingsSection", () => {
  it("renders import + roles groups with facade weights, no auto-import, and no lifecycle controls", () => {
    renderSection({ agentProviders: [codex, gemini] });
    expect(screen.getAllByRole("heading", { level: 2 }).map((h) => h.textContent)).toEqual([
      t("settings.localAgents.importHeading"),
      t("settings.roles.heading"),
    ]);
    expect(screen.getAllByText(lastDetected("2026-10-26T09:07:00")).length).toBeGreaterThan(0);
    expect(screen.queryByText(/auto-import|automatic sync/i)).toBeNull();
    expect(screen.getByRole("button", { name: "Refresh detection" }).className).toContain("kin-btn-secondary");
    expect(screen.getByRole("button", { name: "Import sessions now" }).className).toContain("kin-btn-secondary");
    expect(screen.getByRole("button", { name: "Save session settings" }).className).toContain("kin-btn-primary");
    expect(screen.queryByRole("button", { name: t("settings.localAgents.importProvider") })).toBeNull();
    expect(
      screen.queryByRole("button", {
        name: t("settings.localAgents.importProviderLabel", { name: "Gemini CLI" }),
      }),
    ).toBeNull();
    expect(screen.getByText(t("settings.localAgents.importUnsupportedReason"))).toBeTruthy();

    for (const forbidden of [/install/i, /update/i, /uninstall/i, /sign in/i, /login/i, /smoke/i, /usage/i]) {
      expect(screen.queryByRole("button", { name: forbidden, hidden: true })).toBeNull();
      expect(screen.queryByRole("link", { name: forbidden, hidden: true })).toBeNull();
    }
  });

  it.each([
    ["failed with existing rows", "failed", [codex], () => t("settings.localAgents.detectionFailed", { reason: "daemon down" }), () => t("settings.localAgents.retryDetection"), false],
    ["failed initial empty read", "failed", [], () => t("settings.localAgents.firstReadFailed"), () => t("common.retry"), true],
    ["loading initial read", "loading", [], () => t("settings.localAgents.refreshing"), null, true],
    ["ready empty read", "ready", [], () => t("settings.localAgents.emptyImport"), null, false],
  ] as const)("provider read state: %s", (_name, providersStatus, agentProviders, expectedText, retryBtn, checkNoEmpty) => {
    renderSection({ providersStatus, providersError: "daemon down", agentProviders: [...agentProviders] });
    const imports = group(t("settings.localAgents.importHeading"));
    expect(within(imports).getAllByText(expectedText()).length).toBeGreaterThan(0);
    if (retryBtn) expect((within(imports).getByRole("button", { name: retryBtn() }) as HTMLButtonElement).disabled).toBe(false);
    if (checkNoEmpty) expect(screen.queryByText(t("settings.localAgents.emptyImport"))).toBeNull();
  });

  it("handles refresh busy transitions, explicit imports, and disables all imports while busy", async () => {
    const user = userEvent.setup();
    const onRefreshAgentCatalog = vi.fn();
    const onImportSessions = vi.fn();
    const onImportProviderSessions = vi.fn();
    const old = provider({ ...codex, last_scanned_at: "2026-10-26T08:00:00" });

    const { rerender } = renderSection({
      agentProviders: [old, claude],
      onRefreshAgentCatalog,
      onImportSessions,
      onImportProviderSessions,
    });
    expect(onRefreshAgentCatalog).not.toHaveBeenCalled();
    expect(onImportSessions).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: t("settings.localAgents.refresh") }));
    expect(onRefreshAgentCatalog).toHaveBeenCalledTimes(1);
    expect(onImportSessions).not.toHaveBeenCalled();

    rerender(
      <LocalAgentSettingsSection
        active
        agentProviders={[old, claude]}
        providersStatus="ready"
        providersError={null}
        online
        refreshingAgentCatalog
        importingSessions={false}
        settingsBusy={false}
        onRefreshAgentCatalog={onRefreshAgentCatalog}
        onImportSessions={onImportSessions}
        onImportProviderSessions={onImportProviderSessions}
        onSaveSettings={vi.fn()}
        roles={[]}
        onRolesChange={vi.fn()}
      />,
    );
    expect(screen.getByText(lastDetected("2026-10-26T08:00:00"))).toBeTruthy();
    expect((screen.getByRole("button", { name: t("settings.localAgents.refreshing") }) as HTMLButtonElement).disabled).toBe(true);

    rerender(
      <LocalAgentSettingsSection
        active
        agentProviders={[provider({ ...codex, last_scanned_at: "2026-10-26T09:42:00" }), claude]}
        providersStatus="ready"
        providersError={null}
        online
        refreshingAgentCatalog={false}
        importingSessions={false}
        settingsBusy={false}
        onRefreshAgentCatalog={onRefreshAgentCatalog}
        onImportSessions={onImportSessions}
        onImportProviderSessions={onImportProviderSessions}
        onSaveSettings={vi.fn()}
        roles={[]}
        onRolesChange={vi.fn()}
      />,
    );
    expect(screen.getByText(lastDetected("2026-10-26T09:42:00"))).toBeTruthy();
    expect(screen.queryByRole("combobox")).toBeNull();

    await user.click(screen.getByRole("button", { name: "Import sessions now" }));
    expect(onImportSessions).toHaveBeenCalledTimes(1);
    await user.click(
      screen.getByRole("button", { name: t("settings.localAgents.importProviderLabel", { name: "Claude Code" }) }),
    );
    expect(onImportProviderSessions).toHaveBeenCalledWith("claude-code");

    rerender(
      <LocalAgentSettingsSection
        active
        agentProviders={[codex, claude]}
        providersStatus="ready"
        providersError={null}
        online
        refreshingAgentCatalog={false}
        importingSessions
        settingsBusy={false}
        onRefreshAgentCatalog={onRefreshAgentCatalog}
        onImportSessions={onImportSessions}
        onImportProviderSessions={onImportProviderSessions}
        onSaveSettings={vi.fn()}
        roles={[]}
        onRolesChange={vi.fn()}
      />,
    );
    const imports = group(t("settings.localAgents.importHeading"));
    for (const button of [
      ...within(imports).getAllByRole("button", { name: /^Import sessions from / }),
      within(imports).getByRole("button", { name: t("settings.localAgents.importing") }),
    ]) {
      expect((button as HTMLButtonElement).disabled).toBe(true);
    }
  });

  it("renders saved roles, disables writes offline, and applies 44px floor on coarse pointer", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(pointer: coarse)",
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    }));
    const { rerender } = renderSection({
      online: false,
      roles: [{ id: "role-1", name: "Security review", prompt: "Review this diff." }],
    });
    expect(
      (screen.getByLabelText(t("settings.roles.name", { index: 1 })) as HTMLInputElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByLabelText(t("settings.roles.prompt", { index: 1 })) as HTMLTextAreaElement).value,
    ).toBe("Review this diff.");
    expect(screen.getAllByText(/^Offline/)).toHaveLength(2);
    const imports = group(t("settings.localAgents.importHeading"));
    const refresh = within(imports).getByRole("button", { name: t("settings.localAgents.refresh") });
    expect(refresh.title).toBe(t("settings.localAgents.offlineImport"));
    for (const btn of within(imports).getAllByRole("button")) {
      expect((btn as HTMLButtonElement).disabled).toBe(true);
    }
    expect(
      (
        within(group(t("settings.roles.heading"))).getByRole("button", {
          name: t("settings.localAgents.save"),
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);

    rerender(
      <LocalAgentSettingsSection
        active
        agentProviders={[codex]}
        providersStatus="ready"
        providersError={null}
        online
        refreshingAgentCatalog={false}
        importingSessions={false}
        settingsBusy={false}
        onRefreshAgentCatalog={vi.fn()}
        onImportSessions={vi.fn()}
        onImportProviderSessions={vi.fn()}
        onSaveSettings={vi.fn()}
        roles={[]}
        onRolesChange={vi.fn()}
      />,
    );
    expect(
      screen.getByRole("button", { name: t("settings.localAgents.importProviderLabel", { name: "Codex" }) })
        .className,
    ).toContain("min-h-11 px-2.5 py-1 text-caption");
  });
});

describe("canImportAgentSessions", () => {
  it.each([
    ["available session_list", [{ capability: "session_list", state: "available" as const }], true],
    ["unsupported session_list", [{ capability: "session_list", state: "unsupported" as const }], false],
    ["no capabilities", [], false],
  ])("%s", (_name, capabilities, expected) => {
    expect(canImportAgentSessions(provider({ id: "claude", capabilities }))).toBe(expected);
  });
});
