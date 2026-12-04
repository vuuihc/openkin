// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setLocale } from "../../i18n";
import { resetLayerDismissers } from "../../lib/backStack";
import type { PermissionMode } from "../../lib/permissionMode";
import BranchPicker from "./BranchPicker";
import ModelPicker from "./ModelPicker";
import PermissionModePicker from "./PermissionModePicker";

vi.mock("../../api/client", () => ({
  listGitBranches: vi.fn(async () => ({
    cwd: "/work/alpha",
    is_git: true,
    current: "main",
    dirty: true,
    branches: [
      { name: "main", current: true },
      { name: "feature/x", current: false },
    ],
  })),
  checkoutGitBranch: vi.fn(async () => undefined),
  ApiError: class ApiError extends Error {
    status: number;
    constructor(status: number, message: string) {
      super(message);
      this.status = status;
    }
  },
}));

function setWide() {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: 1280 });
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(min-width: 768px)",
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }));
}

function ComposerPickers({ spies }: { spies: { permission: (m: PermissionMode) => void; model: (id: string) => void } }) {
  const [permission, setPermission] = useState<PermissionMode>("default");
  const [model, setModel] = useState("");
  return (
    <div data-testid="composer-row" className="flex items-center overflow-x-auto">
      <ModelPicker
        compact
        value={model}
        models={[{ id: "opus", label: "Opus" }]}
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

const layers = () => Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]'));
const expectFacade = (el: HTMLElement) => {
  expect(el.tagName).toBe("BUTTON");
  expect(el.className).toContain("kin-btn");
  expect(el.className).toContain("focus-visible:outline-kin-focus-ring");
};

beforeEach(() => {
  setLocale("en");
  vi.unstubAllGlobals();
  setWide();
  resetLayerDismissers();
});

describe("ComposerPickers layer contract and facade", () => {
  it("opens exactly one portaled layer per picker, updates on choice, and closes cleanly", async () => {
    const spies = { permission: vi.fn(), model: vi.fn() };
    render(<ComposerPickers spies={spies} />);
    const row = screen.getByTestId("composer-row");
    const modelTrigger = document.querySelector<HTMLButtonElement>('[aria-haspopup="listbox"]')!;
    const permTrigger = screen.getByRole("button", { name: /^Permissions/ });

    await userEvent.click(modelTrigger);
    await waitFor(() => expect(layers()).toHaveLength(1));
    expect(layers()[0].parentElement).toBe(document.body);
    expect(row.contains(layers()[0])).toBe(false);
    await userEvent.click(await screen.findByRole("option", { name: /Opus/ }));
    expect(spies.model).toHaveBeenCalledWith("opus");
    expect(layers()).toHaveLength(0);

    await userEvent.click(permTrigger);
    await waitFor(() => expect(layers()).toHaveLength(1));
    expect(screen.getByRole("menu", { name: "Permissions" })).toBeTruthy();
    expect(layers()[0].parentElement).toBe(document.body);
    expect(row.contains(layers()[0])).toBe(false);
    await userEvent.keyboard("{Escape}");
    expect(layers()).toHaveLength(0);

    await userEvent.click(permTrigger);
    await userEvent.click(screen.getByRole("menuitemradio", { name: /^YOLO/ }));
    expect(spies.permission).toHaveBeenCalledWith("yolo");
    expect(layers()).toHaveLength(0);
  });

  it("renders permission and branch triggers on the shared facade and annotates raw buttons", async () => {
    const { unmount } = render(<PermissionModePicker value="default" compact onChange={vi.fn()} />);
    const perm = screen.getByRole("button", { name: /^Permissions/ });
    expectFacade(perm);
    expect(perm.className).toContain("text-kin-secondary");
    expect(perm.getAttribute("aria-haspopup")).toBe("menu");
    expect(perm.getAttribute("aria-expanded")).toBe("false");
    await userEvent.click(perm);
    expect(perm.getAttribute("aria-expanded")).toBe("true");
    expect(await screen.findByRole("menu", { name: "Permissions" })).toBeTruthy();
    unmount();

    render(<BranchPicker cwd="/work/alpha" compact />);
    const branch = await screen.findByRole("button", { name: "Branch: main" });
    expectFacade(branch);
    expect(branch.getAttribute("aria-haspopup")).toBe("listbox");
    expect(branch.getAttribute("aria-expanded")).toBe("false");
    expect(branch.querySelector(".bg-kin-orange")).toBeTruthy();
    await userEvent.click(branch);
    expect(branch.getAttribute("aria-expanded")).toBe("true");
    expect(await screen.findByRole("listbox", { name: "Git branches" })).toBeTruthy();
    await waitFor(() => expect(within(screen.getByRole("listbox")).getAllByRole("option")).toHaveLength(2));

    let raw = 0;
    for (const file of ["src/components/chat/PermissionModePicker.tsx", "src/components/chat/BranchPicker.tsx"]) {
      const lines = readFileSync(resolve(process.cwd(), file), "utf8").split("\n");
      lines.forEach((line, i) => {
        if (!line.includes("<button")) return;
        raw += 1;
        expect(lines.slice(Math.max(0, i - 2), i).join("\n")).toContain("eslint-disable-next-line kin/no-raw-button");
      });
    }
    expect(raw).toBe(2);
  });
});
