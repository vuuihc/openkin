// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement, useState } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  nextSettingsTabId,
  offscreenEdges,
  settingsTabFromSearch,
  SettingsLayout,
  SettingsTabPanel,
  type SettingsTabId,
  type SettingsTabItem,
} from "./SettingsPrimitives";

const tabs: SettingsTabItem[] = [
  { id: "general", label: "General", description: "General settings" },
  { id: "agents", label: "Agents", description: "Agent settings" },
  { id: "providers", label: "Providers", description: "Provider settings" },
];

function setPointer(coarse: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === "(pointer: coarse)" ? coarse : false,
    media: query,
    onchange: null,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
}

const classes = (element: HTMLElement) => element.className.split(/\s+/).filter(Boolean);

function layoutHarness(initial: SettingsTabId, items: SettingsTabItem[], withPanels = false) {
  return function Harness() {
    const [active, setActive] = useState<SettingsTabId>(initial);
    return createElement(SettingsLayout, {
      title: "Settings",
      tabs: items,
      activeTab: active,
      onTabChange: setActive,
      children: withPanels
        ? [
            createElement(SettingsTabPanel, {
              key: "general",
              id: "general",
              active: active === "general",
              children: createElement("button", { type: "button" }, "Theme control"),
            }),
            createElement(SettingsTabPanel, {
              key: "providers",
              id: "providers",
              active: active === "providers",
              children:
                items[1]?.description === "No control"
                  ? "Nothing to focus yet"
                  : createElement("button", { type: "button" }, "Provider control"),
            }),
          ]
        : createElement("div", { id: "content-probe" }, "panel"),
    });
  };
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.scrollTo = vi.fn();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("settings navigation helpers", () => {
  it.each([
    ["general", "ArrowRight", "agents"],
    ["providers", "ArrowDown", "general"],
    ["agents", "ArrowLeft", "general"],
    ["general", "ArrowUp", "providers"],
    ["providers", "Home", "general"],
    ["general", "End", "providers"],
    ["agents", "Enter", "agents"],
  ] as const)("nextSettingsTabId(%s, %s) -> %s", (current, key, expected) => {
    expect(nextSettingsTabId(tabs, current, key)).toBe(expected);
  });

  it.each([
    ["?tab=providers", "providers"],
    ["?tab=operations", "operations"],
    ["?tab=unknown", "general"],
    ["?tab=remote", "general"],
    ["?tab=notifications", "general"],
    ["?cloudflare=connected", "general"],
    ["?relay=connected", "general"],
  ] as const)("settingsTabFromSearch(%s) -> %s", (search, expected) => {
    expect(settingsTabFromSearch(search)).toBe(expected);
  });

  it.each([
    [0, 700, 700, { start: false, end: false }],
    [0, 358, 451, { start: false, end: true }],
    [50, 358, 451, { start: true, end: true }],
    [93, 358, 451, { start: true, end: false }],
    [0.5, 358, 451, { start: false, end: true }],
    [92.7, 358, 451, { start: true, end: false }],
  ] as const)("offscreenEdges(%s, %s, %s)", (scrollLeft, clientWidth, scrollWidth, expected) => {
    expect(offscreenEdges(scrollLeft, clientWidth, scrollWidth)).toEqual(expected);
  });
});

describe("SettingsLayout columns, focus & touch floor", () => {
  const fullTabs: SettingsTabItem[] = [
    ...tabs,
    { id: "advanced", label: "Advanced", description: "Advanced settings" },
    { id: "operations", label: "Operations", description: "Operations settings" },
  ];

  it("renders vertical tablist, caps non-Operations columns, and hides nav column on Operations", () => {
    const ops = render(createElement(layoutHarness("operations", fullTabs)));
    const tablist = screen.getByRole("tablist", { name: "Settings" });
    expect(tablist.getAttribute("aria-orientation")).toBe("vertical");
    expect(within(tablist).getAllByRole("tab")).toHaveLength(5);
    const opsColumn = document.getElementById("content-probe")?.parentElement as HTMLElement;
    expect(opsColumn.className).toContain("flex-1");
    expect(opsColumn.className).not.toContain("md:max-w-[620px]");
    expect((tablist.parentElement as HTMLElement).className).toContain("hidden");
    expect(screen.getByRole("button", { name: "Settings" }).className).not.toContain("md:hidden");
    ops.unmount();

    render(createElement(layoutHarness("advanced", fullTabs)));
    expect(document.getElementById("content-probe")?.parentElement?.className).toContain(
      "md:max-w-[620px]",
    );
    expect(
      (screen.getByRole("tablist", { name: "Settings" }).parentElement as HTMLElement).className,
    ).toContain("md:w-56");
    expect(screen.getByRole("button", { name: "Settings" }).className).toContain("md:hidden");
  });

  it("recovers focus to visible back row when selecting Operations via click or ArrowRight", () => {
    const first = render(createElement(layoutHarness("advanced", fullTabs)));
    const operationsTab = screen.getByRole("tab", { name: "Operations" });
    act(() => {
      operationsTab.focus();
      operationsTab.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      (document.activeElement as HTMLElement | null)?.blur();
    });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Settings" }));
    first.unmount();

    const frames: FrameRequestCallback[] = [];
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => frames.push(cb));
    render(createElement(layoutHarness("advanced", fullTabs)));
    screen.getByRole("tab", { name: "Advanced" }).focus();
    fireEvent.keyDown(screen.getByRole("tablist", { name: "Settings" }), { key: "ArrowRight" });
    act(() => frames.forEach((cb) => cb(0)));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Settings" }));
  });

  it("shows summaries, falls back to descriptions, and moves focus on phone directory vs Mac tabs", () => {
    const withSummary: SettingsTabItem[] = [
      { id: "general", label: "General", description: "General settings" },
      { id: "providers", label: "Providers", description: "Provider settings", summary: "Anthropic" },
    ];
    const noSummary = render(createElement(layoutHarness("general", tabs)));
    const plainTab = screen.getByRole("tab", { name: "Providers" });
    expect(plainTab.textContent).toBe("Providers");
    expect(plainTab.getAttribute("title")).toBe("Provider settings");
    expect(screen.getByText("Provider settings").closest("button")?.textContent).toBe(
      "ProvidersProvider settings",
    );
    noSummary.unmount();

    const summary = render(createElement(layoutHarness("general", withSummary, true)));
    expect(within(screen.getByRole("tab", { name: "Providers" })).getByText("Anthropic")).toBeTruthy();
    const row = screen.getByText("Provider settings").closest("button") as HTMLElement;
    expect(within(row).getByText("Anthropic")).toBeTruthy();
    fireEvent.click(row);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Provider control" }));
    summary.unmount();

    const emptyPanelTabs: SettingsTabItem[] = [
      { id: "general", label: "General", description: "General settings" },
      { id: "providers", label: "Providers", description: "No control", summary: "Anthropic" },
    ];
    const emptyPanel = render(createElement(layoutHarness("general", emptyPanelTabs, true)));
    fireEvent.click(screen.getByText("No control").closest("button") as HTMLElement);
    expect(document.activeElement).toBe(document.getElementById("settings-panel-providers"));
    emptyPanel.unmount();

    render(createElement(layoutHarness("general", withSummary, true)));
    const macTab = screen.getByRole("tab", { name: "Providers" });
    macTab.focus();
    fireEvent.click(macTab);
    expect(document.activeElement).toBe(macTab);
  });

  it.each([
    [true, false],
    [false, true],
  ])("touch floor when coarse=%s", (coarse, expectDenseSm) => {
    setPointer(coarse);
    render(createElement(layoutHarness("general", tabs)));
    const tabClasses = screen.getAllByRole("tab").map((tab) => classes(tab));
    expect(tabClasses).toHaveLength(tabs.length);
    for (const tokens of tabClasses) {
      expect(tokens).toContain("min-h-11");
      expect(tokens.includes("sm:min-h-10")).toBe(expectDenseSm);
    }
  });

  it("clears approval strip in settings pane and keeps phone media query CSS intact", () => {
    const view = render(createElement(layoutHarness("advanced", fullTabs)));
    const pane = view.container.firstElementChild as HTMLElement;
    expect(classes(pane)).toContain("phone-footer-clearance");
    expect(classes(pane)).toContain("phone-approval-clearance");
    expect(document.documentElement.style.getPropertyValue("--approval-strip-height")).toBe("");
    expect(document.documentElement.style.getPropertyValue("--approval-strip-bottom")).toBe("");

    const css = readFileSync(join(process.cwd(), "src/index.css"), "utf8");
    const source = readFileSync(
      join(process.cwd(), "src/components/settings/SettingsPrimitives.tsx"),
      "utf8",
    );
    expect(source).toContain("phone-footer-clearance phone-approval-clearance");
    expect(css).toMatch(
      /@media \(max-width: 767\.98px\)\s*\{\s*\.phone-approval-clearance\s*\{[^}]*padding-bottom:\s*max\(\s*var\(--phone-footer-clearance\)[^}]*var\(--approval-strip-height,\s*0px\)[^}]*var\(--approval-strip-bottom,\s*0px\)[^}]*\+\s*8px/,
    );
  });

  it("leaves no raw <button> elements in settings sections", () => {
    for (const file of [
      "./ProviderSettingsSection.tsx",
      "./LocalAgentSettingsSection.tsx",
      "./AccountSection.tsx",
      "./PushPermissionRow.tsx",
    ]) {
      const source = readFileSync(fileURLToPath(new URL(file, import.meta.url)), "utf8");
      expect(source.match(/<button\b/g)?.length ?? 0).toBe(0);
    }
  });
});
