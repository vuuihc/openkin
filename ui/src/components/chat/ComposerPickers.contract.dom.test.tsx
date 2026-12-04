// @vitest-environment jsdom
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setLocale } from "../../i18n";
import type { PermissionMode } from "../../lib/permissionMode";
import ModelPicker from "./ModelPicker";
import PermissionModePicker from "./PermissionModePicker";

vi.mock("../../api/client", () => ({}));

const MODELS = [{ id: "opus", label: "Opus" }];

type Spies = {
  permission: (mode: PermissionMode) => void;
  model: (id: string) => void;
};

/** The composer's pickers in the `overflow-x-auto` control row. */
function ComposerPickers({ spies }: { spies: Spies }) {
  const [permission, setPermission] = useState<PermissionMode>("default");
  const [model, setModel] = useState("");
  return (
    <div data-testid="composer-row" className="flex items-center overflow-x-auto">
      <ModelPicker
        compact
        value={model}
        models={MODELS}
        onChange={(id) => {
          spies.model(id);
          setModel(id);
        }}
      />
      <PermissionModePicker
        compact
        value={permission}
        onChange={(mode) => {
          spies.permission(mode);
          setPermission(mode);
        }}
      />
    </div>
  );
}

function setup() {
  const spies: Spies = { permission: vi.fn(), model: vi.fn() };
  render(<ComposerPickers spies={spies} />);
  return spies;
}

/** The console's Mac viewport, so the permission picker takes its menu path. */
function viewport(width: number) {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(min-width: 768px)",
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
}

/** Every open floating layer, in document order. */
const layers = () => Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]'));
const composerRow = () => screen.getByTestId("composer-row");
/** The model picker's desktop trigger (the phone one is a sheet). */
const modelTrigger = () =>
  document.querySelector<HTMLButtonElement>('[aria-haspopup="listbox"]') as HTMLButtonElement;
const permissionTrigger = () =>
  screen.getByRole("button", { name: /^Permissions/ }) as HTMLButtonElement;

beforeEach(() => {
  setLocale("en");
  viewport(1280);
});

describe("the composer pickers' shared layer contract", () => {
  it("the model and permission pickers each open exactly one layer, portaled out of the composer row", async () => {
    setup();

    // The model picker was already on the facade; it stays the reference.
    await userEvent.click(modelTrigger());
    await waitFor(() => expect(layers()).toHaveLength(1));
    expect(layers()[0].parentElement).toBe(document.body);
    expect(composerRow().contains(layers()[0])).toBe(false);
    await userEvent.keyboard("{Escape}");
    expect(layers()).toHaveLength(0);

    // The permission menu is the shared `Menu` on the same layer: one dialog
    // holding one menu, not a second portal with its own listeners.
    await userEvent.click(permissionTrigger());
    await waitFor(() => expect(layers()).toHaveLength(1));
    expect(screen.getByRole("menu", { name: "Permissions" })).toBeTruthy();
    expect(layers()[0].parentElement).toBe(document.body);
    expect(composerRow().contains(layers()[0])).toBe(false);
    await userEvent.keyboard("{Escape}");
    expect(layers()).toHaveLength(0);
  });

  it("choosing a mode or a model fires its callback once and closes the layer", async () => {
    const spies = setup();

    await userEvent.click(modelTrigger());
    await userEvent.click(await screen.findByRole("option", { name: /Opus/ }));
    expect(spies.model).toHaveBeenCalledTimes(1);
    expect(spies.model).toHaveBeenCalledWith("opus");
    expect(layers()).toHaveLength(0);

    await userEvent.click(permissionTrigger());
    await userEvent.click(screen.getByRole("menuitemradio", { name: /^YOLO/ }));
    expect(spies.permission).toHaveBeenCalledTimes(1);
    expect(spies.permission).toHaveBeenCalledWith("yolo");
    expect(layers()).toHaveLength(0);
  });
});
