// @vitest-environment jsdom
import type { ComponentProps } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import type { ProviderEntry } from "../../api/client";
import { setLocale, t } from "../../i18n";
import {
  providerDisplayName,
  providerSummary,
  ProviderSettingsSection,
} from "./ProviderSettingsSection";

const baseProvider: ProviderEntry = {
  id: "openai",
  name: "OpenAI",
  kind: "openai-compatible",
  base_url: "https://api.openai.com/v1",
  model: "gpt-4.1-mini",
  active: false,
};

function renderSection(over: Partial<ComponentProps<typeof ProviderSettingsSection>> = {}) {
  return render(
    <MemoryRouter>
      <ProviderSettingsSection
        active
        providers={[baseProvider]}
        activeProviderId=""
        providerBusy={false}
        editingId={null}
        providerName=""
        providerBaseUrl=""
        providerApiKey=""
        providerModel=""
        providerStream
        revealApiKey={false}
        providerModelOptions={[]}
        providerModelLoading={false}
        providerModelError={null}
        agentDefault=""
        agentList={[]}
        settingsBusy={false}
        onAddProvider={vi.fn()}
        onActivateProvider={vi.fn()}
        onEditProvider={vi.fn()}
        onDeleteProvider={vi.fn()}
        onProviderNameChange={vi.fn()}
        onProviderBaseUrlChange={vi.fn()}
        onProviderApiKeyChange={vi.fn()}
        onProviderApiKeyDirty={vi.fn()}
        onProviderModelChange={vi.fn()}
        onProviderStreamChange={vi.fn()}
        onToggleApiKeyReveal={vi.fn()}
        onFetchProviderModels={vi.fn()}
        onCloseProviderForm={vi.fn()}
        onSaveProvider={vi.fn()}
        onAgentDefaultChange={vi.fn()}
        onSaveSettings={vi.fn()}
        {...over}
      />
    </MemoryRouter>,
  );
}

const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;

beforeEach(() => setLocale("en"));

describe("provider formatting helpers", () => {
  it.each([
    [baseProvider, "OpenAI"],
    [{ ...baseProvider, id: "fallback", name: "" }, "gpt-4.1-mini"],
    [{ ...baseProvider, id: "fallback", name: "", model: "" }, "fallback"],
  ])("providerDisplayName -> %s", (entry, expected) => {
    expect(providerDisplayName(entry)).toBe(expected);
  });

  it.each([
    [baseProvider, "gpt-4.1-mini · https://api.openai.com/v1"],
    [{ ...baseProvider, model: "", base_url: "https://proxy.example.com/v1" }, " · https://proxy.example.com/v1"],
  ])("providerSummary -> %s", (entry, expected) => {
    expect(providerSummary(entry)).toBe(expected);
  });
});

describe("ProviderSettingsSection", () => {
  it("uses shared TextInput and Button facade weights, wires Delete, and hides Use on active rows", async () => {
    const onDeleteProvider = vi.fn();
    const { rerender } = render(
      <MemoryRouter>
        <ProviderSettingsSection
          active
          providers={[baseProvider]}
          activeProviderId=""
          providerBusy={false}
          editingId="openai"
          providerName=""
          providerBaseUrl=""
          providerApiKey=""
          providerModel=""
          providerStream
          revealApiKey={false}
          providerModelOptions={[]}
          providerModelLoading={false}
          providerModelError={null}
          agentDefault=""
          agentList={[]}
          settingsBusy={false}
          onAddProvider={vi.fn()}
          onActivateProvider={vi.fn()}
          onEditProvider={vi.fn()}
          onDeleteProvider={onDeleteProvider}
          onProviderNameChange={vi.fn()}
          onProviderBaseUrlChange={vi.fn()}
          onProviderApiKeyChange={vi.fn()}
          onProviderApiKeyDirty={vi.fn()}
          onProviderModelChange={vi.fn()}
          onProviderStreamChange={vi.fn()}
          onToggleApiKeyReveal={vi.fn()}
          onFetchProviderModels={vi.fn()}
          onCloseProviderForm={vi.fn()}
          onSaveProvider={vi.fn()}
          onAgentDefaultChange={vi.fn()}
          onSaveSettings={vi.fn()}
        />
      </MemoryRouter>,
    );

    for (const key of ["settings.provider.apiKey", "settings.provider.model"] as const) {
      const field = screen.getByLabelText(t(key));
      expect(field).toBeInstanceOf(HTMLInputElement);
      expect(field.classList.contains("kin-input")).toBe(true);
      expect(field.closest("label")).toBeNull();
    }

    expect(button("Save provider").className).toContain("kin-btn-primary");
    expect(button("Save default agent").className).toContain("kin-btn-primary");
    for (const name of ["Add provider", "Use", "Edit", "Delete", "Reveal", "Cancel"]) {
      expect(button(name).className).toContain("kin-btn-secondary");
      expect(button(name).disabled).toBe(false);
    }
    const fetchBtn = screen.getAllByRole("button").find((el) => el.textContent === "Fetch models")!;
    expect(fetchBtn.className).toContain("text-kin-blue-ink!");

    const remove = button("Delete");
    expect(remove.className).toContain("text-kin-red-ink");
    await userEvent.click(remove);
    expect(onDeleteProvider).toHaveBeenCalledWith("openai");

    rerender(
      <MemoryRouter>
        <ProviderSettingsSection
          active
          providers={[{ ...baseProvider, active: true }]}
          activeProviderId=""
          providerBusy
          editingId="openai"
          providerName=""
          providerBaseUrl=""
          providerApiKey=""
          providerModel=""
          providerStream
          revealApiKey={false}
          providerModelOptions={[]}
          providerModelLoading={false}
          providerModelError={null}
          agentDefault=""
          agentList={[]}
          settingsBusy={false}
          onAddProvider={vi.fn()}
          onActivateProvider={vi.fn()}
          onEditProvider={vi.fn()}
          onDeleteProvider={onDeleteProvider}
          onProviderNameChange={vi.fn()}
          onProviderBaseUrlChange={vi.fn()}
          onProviderApiKeyChange={vi.fn()}
          onProviderApiKeyDirty={vi.fn()}
          onProviderModelChange={vi.fn()}
          onProviderStreamChange={vi.fn()}
          onToggleApiKeyReveal={vi.fn()}
          onFetchProviderModels={vi.fn()}
          onCloseProviderForm={vi.fn()}
          onSaveProvider={vi.fn()}
          onAgentDefaultChange={vi.fn()}
          onSaveSettings={vi.fn()}
        />
      </MemoryRouter>,
    );
    expect(screen.queryByRole("button", { name: "Use" })).toBeNull();
    for (const name of ["Add provider", "Edit", "Delete", "Saving…", "Cancel"]) {
      expect(button(name).disabled).toBe(true);
    }
  });
});

// Keep renderSection callable if needed
export { renderSection };
