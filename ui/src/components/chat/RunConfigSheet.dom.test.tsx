// @vitest-environment jsdom
import { useState } from "react";
import { createPortal } from "react-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setLocale, t } from "../../i18n";
import type { AgentInfo } from "../../api/client";
import { RoutineToggle } from "../../pages/NewChatPage";
import RunConfigControl, { type RunConfigControlProps } from "./RunConfigSheet";

const MODELS = [
  { id: "opus", label: "Opus", tier: "flagship" },
  { id: "sonnet", label: "Sonnet" },
];
const MANY_MODELS = Array.from({ length: 8 }, (_, i) => ({ id: `m${i}`, label: `Model ${i}` }));
const agentInfo = (id: string, name: string): AgentInfo => ({
  id, name, installed: true, available: true, default: false, model_list_source: "none", model_list_status: "default_only",
});
const TWO_AGENTS = [agentInfo("claude-code", "Claude Code"), agentInfo("codex", "Codex")];

function setup(overrides: Partial<RunConfigControlProps> = {}) {
  const onModelChange = vi.fn();
  const onPermissionChange = vi.fn();
  const props: RunConfigControlProps = {
    agentName: "Claude Code",
    agentAvatar: { initials: "C", className: "bg-kin-agent-claude" },
    model: "sonnet",
    models: MODELS,
    onModelChange,
    permission: "default",
    permissionModes: ["default", "accept_edits", "yolo"],
    onPermissionChange,
    ...overrides,
  };
  function Harness() {
    const [model, setModel] = useState(props.model);
    const [permission, setPermission] = useState<string>(props.permission);
    return (
      <RunConfigControl
        {...props}
        model={model}
        permission={permission}
        onModelChange={(id) => { onModelChange(id); setModel(id); }}
        onPermissionChange={(mode) => { onPermissionChange(mode); setPermission(mode); }}
      />
    );
  }
  const view = render(<Harness />);
  return { onModelChange, onPermissionChange, unmount: view.unmount };
}

async function openSheet() {
  await userEvent.click(screen.getByRole("button", { name: /^Run settings/ }));
  return screen.getByRole("dialog", { name: "Run settings" });
}

const setViewport = (w: number, h: number) => {
  Object.defineProperty(window, "innerWidth", { configurable: true, value: w });
  Object.defineProperty(window, "innerHeight", { configurable: true, value: h });
};

function setWideScreen(wide: boolean, coarse = false) {
  vi.stubGlobal("matchMedia", (q: string) => ({
    matches: q.includes("pointer: coarse") ? coarse : wide && q.includes("min-width: 768px"),
    media: q, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  }));
}

const rect = (top: number, bottom: number, left = 40, width = 310, height = 30): DOMRect =>
  ({ top, bottom, left, right: left + width, width, height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;

beforeEach(() => {
  setLocale("en");
  setViewport(390, 844);
  setWideScreen(false);
});

describe("RunConfigControl", () => {
  it("renders the face on shared Button, keeps one line with truncated model, and wraps full values inside the sheet", async () => {
    const agentName = "An agent name that has no business fitting on one line";
    const otherName = "Another agent whose name is even longer than the first";
    const modelLabel = "A-model-label-long-enough-that-it-cannot-fit-on-one-line";
    setup({
      agentName,
      model: "custom-model",
      models: [{ id: "custom-model", label: modelLabel }],
      agents: [agentInfo("a1", agentName), agentInfo("a2", otherName)],
      onAgentChange: vi.fn(),
    });

    const face = screen.getByRole("button", { name: /^Run settings/ });
    expect(face.className).toContain("kin-btn");
    expect(face.className).not.toContain("kin-btn-primary");
    expect(face.className).toContain("overflow-hidden");
    expect(face.getAttribute("aria-haspopup")).toBe("dialog");
    expect(face.textContent).toContain("Ask");
    expect(face.getAttribute("aria-label")).toContain(modelLabel);

    const model = within(face).getByText(modelLabel);
    expect(model.className).toContain("truncate");
    expect(model.className).not.toContain("break-words");
    expect(model.parentElement!.className).not.toContain("flex-wrap");
    const faceRow = within(face).getByText("C").parentElement!;
    expect(faceRow).toBe(model.parentElement!.parentElement);
    expect(faceRow.className).toContain("flex");
    expect(faceRow.className).not.toContain("flex-col");
    const agent = within(face).getByText(agentName);
    expect(agent.className).toContain("hidden");
    expect(agent.className).toContain("@xl:block");
    expect(agent.className).not.toContain("sm:block");

    const dialog = await openSheet();
    expect(face.getAttribute("aria-expanded")).toBe("true");
    for (const el of [within(dialog).getByText(agentName), within(dialog).getByText(modelLabel)]) {
      expect(el.className).toContain("break-words");
      expect(el.className).not.toContain("truncate");
    }
    await userEvent.click(within(dialog).getByRole("button", { name: /^Agent/ }));
    expect((await screen.findByRole("menuitemradio", { name: new RegExp(otherName) })).textContent).toContain(otherName);
  });

  it("keys face and routine toggle sizing to pointer type and keeps 44px sheet targets on coarse pointers", async () => {
    setWideScreen(false, true);
    const coarse = setup({
      models: MANY_MODELS, model: "m0", agentId: "claude-code", agents: TWO_AGENTS, onAgentChange: vi.fn(),
      extraRows: <RoutineToggle pressed={false} onToggle={() => {}} />,
    });
    expect(screen.getByRole("button", { name: /^Run settings/ }).className).toContain("min-h-11!");

    const dialog = await openSheet();
    for (const trigger of dialog.querySelectorAll<HTMLElement>("[data-run-config-trigger]")) {
      expect(trigger.className).toContain("min-h-11");
      expect(trigger.className).not.toContain("min-h-10");
    }
    const coarseToggle = within(dialog).getByRole("button", { name: t("routines.asRoutine") });
    expect(coarseToggle.className).toMatch(/\bh-11\b/);
    expect(coarseToggle.className).toMatch(/\bw-11\b/);
    expect(coarseToggle.className).toContain("min-h-11!");

    await userEvent.click(within(dialog).getByRole("button", { name: /^Model/ }));
    await userEvent.type(screen.getByLabelText("Search models"), "model");
    const clear = screen.getByRole("button", { name: "Clear" });
    expect(clear.className.split(/\s+/)).toEqual(expect.arrayContaining(["h-11", "w-11"]));
    expect(clear.className).not.toContain("max-sm:min-w-11");
    coarse.unmount();

    setWideScreen(false, false);
    setup({ extraRows: <RoutineToggle pressed={false} onToggle={() => {}} /> });
    const fineFace = screen.getByRole("button", { name: /^Run settings/ });
    expect(fineFace.className).toContain("min-h-7!");
    expect(fineFace.className).not.toContain("min-h-11!");
    expect(fineFace.className).not.toContain("sm:min-h-7");

    const fineDialog = await openSheet();
    const fineToggle = within(fineDialog).getByRole("button", { name: t("routines.asRoutine") });
    expect(fineToggle.className).toContain("h-[26px]");
    expect(fineToggle.className).toContain("w-[26px]");
    expect(fineToggle.classList.contains("h-11")).toBe(false);
  });

  it("shows read-only agent when fixed and lets agent/model/permission menus choose and filter", async () => {
    const fixed = setup({ permissionModes: ["default"] });
    const fixedDialog = await openSheet();
    expect(within(fixedDialog).getByText("Claude Code")).toBeTruthy();
    expect(within(fixedDialog).queryByRole("button", { name: "Agent" })).toBeNull();
    await userEvent.click(within(fixedDialog).getByRole("button", { name: /^Permissions/ }));
    expect(screen.getAllByRole("menuitemradio")).toHaveLength(1);
    expect(screen.queryByRole("menuitemradio", { name: /YOLO/ })).toBeNull();
    fixed.unmount();

    const onAgentChange = vi.fn();
    const { onModelChange, onPermissionChange } = setup({ agentId: "claude-code", agents: TWO_AGENTS, onAgentChange });
    await openSheet();

    await userEvent.click(screen.getByRole("button", { name: /^Agent/ }));
    const agentMenu = screen.getByRole("menu", { name: "Agent" });
    expect(document.querySelector("[data-sheet-layer]")).toBeNull();
    expect(within(agentMenu).getByRole("menuitemradio", { name: /Claude Code/ }).getAttribute("aria-checked")).toBe("true");
    await userEvent.click(within(agentMenu).getByRole("menuitemradio", { name: /Codex/ }));
    expect(onAgentChange).toHaveBeenCalledWith("codex");
    expect(screen.queryByRole("menu")).toBeNull();

    await userEvent.click(screen.getByRole("button", { name: /^Model/ }));
    const modelMenu = screen.getByRole("menu", { name: "Model" });
    expect(within(modelMenu).getByRole("menuitemradio", { name: /Sonnet/ }).getAttribute("aria-checked")).toBe("true");
    await userEvent.click(within(modelMenu).getByRole("menuitemradio", { name: /Opus/ }));
    expect(onModelChange).toHaveBeenCalledWith("opus");
    expect(screen.getByRole("dialog", { name: "Run settings" })).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: /^Permissions/ }));
    const rows = within(screen.getByRole("menu", { name: "Permissions" })).getAllByRole("menuitemradio");
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining(t("permission.defaultHint")),
      expect.stringContaining(t("permission.acceptEditsHint")),
      expect.stringContaining(t("permission.yoloHint")),
    ]);
    await userEvent.click(rows[2]!);
    expect(onPermissionChange).toHaveBeenCalledWith("yolo");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /^Permissions/ }));
  });

  it("searches long model catalogs, handles custom model id, and navigates search <-> options", async () => {
    const short = setup();
    await openSheet();
    await userEvent.click(screen.getByRole("button", { name: /^Model/ }));
    expect(document.activeElement).toBe(screen.getByRole("menuitemradio", { name: /Sonnet/ }));
    await userEvent.click(screen.getByRole("menuitemradio", { name: "Custom model…" }));
    expect(short.onModelChange).toHaveBeenCalledWith("");
    const customField = screen.getByLabelText("Custom model ID");
    expect(document.activeElement).toBe(customField);
    await userEvent.type(customField, "my-model");
    expect(short.onModelChange).toHaveBeenLastCalledWith("my-model");
    expect(screen.getByRole("menu", { name: "Model" })).toBeTruthy();
    short.unmount();

    const { onModelChange } = setup({ models: MANY_MODELS, model: "m0" });
    await openSheet();
    await userEvent.click(screen.getByRole("button", { name: /^Model/ }));
    const menu = screen.getByRole("menu", { name: "Model" });
    const search = screen.getByLabelText("Search models");
    expect(document.activeElement).toBe(search);
    expect(menu.contains(search)).toBe(false);
    expect(search.closest('[role="dialog"]')!.contains(menu)).toBe(true);
    expect(search.compareDocumentPosition(within(menu).getAllByRole("menuitemradio")[0]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(screen.getByRole("menuitemradio", { name: "Model 0" }));
    await userEvent.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(screen.getByRole("menuitemradio", { name: "Default" }));
    await userEvent.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(search);

    await userEvent.type(search, "cus");
    expect(screen.queryByLabelText("Custom model ID")).toBeNull();
    expect(onModelChange).not.toHaveBeenCalled();
    expect(screen.getByText("No matching models")).toBeTruthy();

    await userEvent.clear(search);
    await userEvent.type(search, "Model 5");
    await userEvent.keyboard("{Enter}");
    expect(onModelChange).toHaveBeenCalledWith("m5");
    expect(screen.queryByRole("menu", { name: "Model" })).toBeNull();
  });

  it.each([
    ["Model", /^Model/, "Sonnet", /^Model/],
    ["Permissions", /^Permissions/, /Ask/, /^Model/],
  ])("R-gap-sheet-layer: %s marks portaled dialog, wraps Tab into sheet, and closes layer before sheet on Escape", async (_label, triggerRe, currentRe, wrapTargetRe) => {
    setup();
    const dialog = await openSheet();
    const trigger = within(dialog).getByRole("button", { name: triggerRe });
    await userEvent.click(trigger);

    const menu = screen.getByRole("menu", { name: _label });
    const markers = document.querySelectorAll("[data-sheet-layer]");
    expect(markers).toHaveLength(1);
    expect(markers[0]!.contains(menu)).toBe(true);
    expect(markers[0]!.getAttribute("role")).toBe("dialog");

    const current = within(menu).getByRole("menuitemradio", { name: currentRe });
    expect(document.activeElement).toBe(current);
    fireEvent.keyDown(current, { key: "Tab" });
    expect(menu.contains(document.activeElement)).toBe(false);
    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: wrapTargetRe }));

    // Escape after Tab or with trigger focused still closes the layer first, then the sheet.
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("menu", { name: _label })).toBeNull();
    expect(document.querySelector("[data-sheet-layer]")).toBeNull();
    expect(screen.getByRole("dialog", { name: "Run settings" })).toBe(dialog);
    expect(document.activeElement).toBe(trigger);

    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Run settings" })).toBeNull();
  });

  it("handles back history, scrim close, outside click, and upward placement inside the sheet", async () => {
    setViewport(390, 844);
    setup({ agents: TWO_AGENTS, onAgentChange: vi.fn() });
    const dialog = await openSheet();
    for (const row of document.querySelectorAll<HTMLElement>("[data-run-config-row], [data-run-config-trigger]")) {
      row.getBoundingClientRect = () => rect(300, 330);
    }

    for (const [btnRe, menuName] of [[/^Agent/, "Agent"], [/^Model/, "Model"], [/^Permissions/, "Permissions"]] as const) {
      await userEvent.click(screen.getByRole("button", { name: btnRe }));
      const panel = screen.getByRole("menu", { name: menuName }).closest<HTMLElement>('[role="dialog"]')!;
      expect(panel.parentElement).toBe(document.body);
      expect(dialog.contains(panel)).toBe(false);
      expect(panel.style.bottom).not.toBe("");
      expect(panel.style.top).toBe("");
      const left = Number.parseFloat(panel.style.left);
      const width = Number.parseFloat(panel.style.width);
      expect(left).toBeGreaterThanOrEqual(8);
      expect(left + width).toBeLessThanOrEqual(390 - 8);
    }
    expect(document.querySelector("select")).toBeNull();

    // Outside tap inside sheet closes open layer.
    await userEvent.click(dialog);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.getByRole("dialog", { name: "Run settings" })).toBe(dialog);

    // Popstate gives first Back to layer and second to sheet.
    const firePop = () => act(() => {
      window.history.replaceState({}, "");
      window.dispatchEvent(new PopStateEvent("popstate"));
    });
    await userEvent.click(screen.getByRole("button", { name: /^Model/ }));
    firePop();
    expect(screen.queryByRole("menu", { name: "Model" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "Run settings" })).toBeTruthy();

    firePop();
    expect(screen.queryByRole("dialog", { name: "Run settings" })).toBeNull();

    // Scrim click gives back its history entry.
    await openSheet();
    const back = vi.spyOn(window.history, "back");
    await userEvent.click(document.querySelector(".kin-scrim-enter") as HTMLElement);
    expect(screen.queryByRole("dialog", { name: "Run settings" })).toBeNull();
    expect(back).toHaveBeenCalledTimes(1);
  });
});

function PortaledExtraRow() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Dispatch</button>
      {open ? createPortal(<div role="dialog" aria-label="Dispatch"><button type="button">Inside dispatch</button></div>, document.body) : null}
    </>
  );
}

describe("RunConfigControl on a wide screen", () => {
  beforeEach(() => {
    setViewport(1024, 768);
    setWideScreen(true);
  });

  it("opens an anchored panel with quiet close, coarse 44px floor, downward catalog, and keeps panel open on selection/extra portal", async () => {
    setWideScreen(true, true);
    const { onModelChange, unmount } = setup({ models: MANY_MODELS, model: "m0", extraRows: <PortaledExtraRow /> });
    const panel = await openSheet();
    expect(document.querySelector(".kin-scrim-enter")).toBeNull();
    expect(panel.parentElement).toBe(document.body);
    expect(within(panel).getByText("Claude Code")).toBeTruthy();

    const close = within(panel).getByRole("button", { name: "Close" });
    expect(close.className).toContain("kin-btn");
    expect(close.className).not.toContain("kin-btn-primary");
    expect(close.className).toContain("h-11");
    expect(close.className).toContain("w-11");
    for (const trigger of panel.querySelectorAll<HTMLElement>("[data-run-config-trigger]")) {
      expect(trigger.className).toContain("min-h-11!");
    }

    const trigger = screen.getByRole("button", { name: /^Model/ });
    trigger.getBoundingClientRect = () => rect(171, 196, 700, 360, 25);
    await userEvent.click(trigger);
    const modelPanel = screen.getByRole("menu", { name: "Model" }).closest<HTMLElement>('[role="dialog"]')!;
    expect(modelPanel.style.top).not.toBe("");
    expect(modelPanel.style.bottom).toBe("");
    expect(Number.parseFloat(modelPanel.style.maxHeight)).toBe(360);

    await userEvent.click(screen.getByRole("menuitemradio", { name: "Model 1" }));
    expect(onModelChange).toHaveBeenCalledWith("m1");
    expect(screen.getByRole("dialog", { name: "Run settings" })).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: "Dispatch" }));
    const extra = screen.getByRole("dialog", { name: "Dispatch" });
    fireEvent.pointerDown(within(extra).getByRole("button", { name: "Inside dispatch" }));
    expect(screen.getByRole("dialog", { name: "Run settings" })).toBe(panel);
    unmount();
  });

  it("handles Tab wrap, IME/layered Escape, focus return, and outside click without history entries", async () => {
    setup();
    const push = vi.spyOn(window.history, "pushState");
    const panel = await openSheet();
    expect(push.mock.calls.some((c) => Boolean((c[0] as { kinSheet?: string })?.kinSheet))).toBe(false);

    // IME Escape is ignored.
    expect(fireEvent.keyDown(panel, { key: "Escape", isComposing: true })).toBe(true);
    expect(screen.getByRole("dialog", { name: "Run settings" })).toBe(panel);

    // Tab wraps from last control to Close.
    within(panel).getByRole("button", { name: /^Permissions/ }).focus();
    await userEvent.tab();
    expect(document.activeElement).toBe(within(panel).getByRole("button", { name: "Close" }));

    // Escape closes open row layer even when Close is focused.
    const modelTrigger = within(panel).getByRole("button", { name: /^Model/ });
    await userEvent.click(modelTrigger);
    within(panel).getByRole("button", { name: "Close" }).focus();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("menu", { name: "Model" })).toBeNull();
    expect(screen.getByRole("dialog", { name: "Run settings" })).toBe(panel);
    expect(document.activeElement).toBe(modelTrigger);

    // Next Escape closes panel and returns focus to face.
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Run settings" })).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: /^Run settings/ }));

    // Outside click closes panel.
    await openSheet();
    await userEvent.click(document.body);
    expect(screen.queryByRole("dialog", { name: "Run settings" })).toBeNull();
  });
});
