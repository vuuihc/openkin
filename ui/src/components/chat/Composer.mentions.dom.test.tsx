// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setLocale } from "../../i18n";
import type { AgentInfo } from "../../api/client";
import type { AgentRole } from "../../lib/agentRoles";
import Composer from "./Composer";

function agent(id: string): AgentInfo {
  return {
    id,
    name: id,
    installed: true,
    available: true,
    default: false,
    model_list_source: "none",
    model_list_status: "unavailable",
  };
}

const review: AgentRole = { id: "review", name: "Review", prompt: "Review as a security engineer." };
const commit: AgentRole = { id: "commit", name: "Commit", prompt: "Write the message in the imperative." };

function setup(props: Partial<Parameters<typeof Composer>[0]> = {}) {
  const onSubmit = vi.fn();
  const utils = render(<Composer onSubmit={onSubmit} {...props} />);
  return { onSubmit, box: screen.getByRole("textbox") as HTMLTextAreaElement, ...utils };
}

beforeEach(() => {
  setLocale("en");
});

describe("Composer file mentions", () => {
  it("debounces workspace search, orders agents before files, supports CJK, and inserts picked path without sending", async () => {
    const user = userEvent.setup();
    const fileSearch = vi.fn(async () => ["src/readme.md"]);
    const first = setup({ fileSearch });
    await user.type(first.box, "@rea");
    await waitFor(() => expect(fileSearch).toHaveBeenCalledWith("rea"));
    const option = await screen.findByRole("option", { name: /src\/readme\.md/ });
    expect(screen.getByText("files")).toBeTruthy();
    await user.click(option);
    expect(first.box.value).toBe("@src/readme.md ");
    expect(first.onSubmit).not.toHaveBeenCalled();
    first.unmount();

    const ordered = setup({ agents: [agent("codex")], fileSearch: vi.fn(async () => ["config/app.ts"]) });
    await user.type(ordered.box, "@co");
    await screen.findByRole("option", { name: /config\/app\.ts/ });
    const opts = screen.getAllByRole("option");
    expect(opts.map((o) => o.textContent)).toEqual([expect.stringContaining("@codex"), expect.stringContaining("config/app.ts")]);
    ordered.unmount();

    const cjkSearch = vi.fn(async () => ["文档/说明.md"]);
    const cjk = setup({ fileSearch: cjkSearch });
    await user.type(cjk.box, "@文档/说明");
    await waitFor(() => expect(cjkSearch).toHaveBeenCalledWith("文档/说明"));
    expect(await screen.findByRole("option", { name: /文档\/说明\.md/ })).toBeTruthy();
  });

  it.each([
    ["workspace rejects", vi.fn(async () => { throw new Error("not a checkout"); })],
    ["no workspace search provided", undefined],
  ])("shows agents alone when %s", async (_label, fileSearch) => {
    const user = userEvent.setup();
    const { box } = setup({ agents: [agent("codex")], fileSearch });
    await user.type(box, "@co");
    if (fileSearch) await waitFor(() => expect(fileSearch).toHaveBeenCalledWith("co"));
    expect(await screen.findByRole("option", { name: /@codex/ })).toBeTruthy();
    expect(screen.queryByText("files")).toBeNull();
    expect(screen.queryByText("Searching files…")).toBeNull();
    expect(screen.getByText("@ agents · workers only run tasks")).toBeTruthy();
  });

  it("resets highlight on query change, drops stale/superseded results, closes on punctuation, and scrolls chosen row", async () => {
    const user = userEvent.setup();
    const agentsOnly = setup({ agents: [agent("ab"), agent("ba")] });
    await user.type(agentsOnly.box, "@");
    await screen.findByRole("option", { name: /@ba/ });
    await user.keyboard("{ArrowDown}");
    await user.type(agentsOnly.box, "a");
    await user.keyboard("{Enter}");
    expect(agentsOnly.box.value).toBe("@ab ");
    agentsOnly.unmount();

    let answerFirst: (files: string[]) => void = () => {};
    const raceSearch = vi.fn((q: string) =>
      q === "aa" ? new Promise<string[]>((r) => { answerFirst = r; }) : Promise.resolve(["second.md"]),
    );
    const race = setup({ fileSearch: raceSearch });
    await user.type(race.box, "@aa");
    await waitFor(() => expect(raceSearch).toHaveBeenCalledWith("aa"));
    await user.type(race.box, "b");
    expect(await screen.findByRole("option", { name: /second\.md/ })).toBeTruthy();
    answerFirst(["first.md"]);
    await waitFor(() => expect(screen.queryByText("first.md")).toBeNull());
    race.unmount();

    const scrollIntoView = vi.fn();
    const origScroll = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollIntoView;
    try {
      const slowSearch = vi.fn((q: string) =>
        q === "rea" ? Promise.resolve(["readme.md"]) : new Promise<string[]>(() => {}),
      );
      const typingPast = setup({ fileSearch: slowSearch });
      await user.type(typingPast.box, "@rea");
      await screen.findByRole("option", { name: /readme\.md/ });
      await waitFor(() => expect(scrollIntoView).toHaveBeenCalled());
      await user.type(typingPast.box, "x");
      await waitFor(() => expect(screen.queryByText("readme.md")).toBeNull());
      expect(screen.getByText("Searching files…")).toBeTruthy();
      typingPast.unmount();
    } finally {
      Element.prototype.scrollIntoView = origScroll;
    }

    const stop = setup({ fileSearch: vi.fn(async () => ["CLAUDE.md"]) });
    await user.type(stop.box, "ask @claude.");
    await new Promise((r) => setTimeout(r, 300));
    expect(screen.queryByRole("option")).toBeNull();
    await user.keyboard("{Enter}");
    expect(stop.box.value).toBe("ask @claude.\n");
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    expect(stop.onSubmit).toHaveBeenCalledWith("ask @claude.", undefined);
  });
});

describe("Composer prompt shortcuts", () => {
  it("lists roles on `/`, filters by name/prompt, previews first non-empty line, and inserts without sending", async () => {
    const user = userEvent.setup();
    const onValueChange = vi.fn();
    const spaced: AgentRole = { id: "spaced", name: "Spaced", prompt: "\n\nLead with the conclusion.\nDetail." };
    const { onSubmit, box } = setup({ roles: [review, commit, spaced], onValueChange });

    await user.type(box, "/");
    expect(screen.getByRole("listbox", { name: "Prompt shortcuts" })).toBeTruthy();
    expect(screen.getAllByRole("option")).toHaveLength(3);
    expect(screen.getByText("Review as a security engineer.")).toBeTruthy();
    expect(screen.getByText("Lead with the conclusion.")).toBeTruthy();
    expect(screen.getByText(/edit it before sending/)).toBeTruthy();
    expect(screen.getByText("↑↓ navigate · ↵ select")).toBeTruthy();

    await user.type(box, "comm");
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([expect.stringContaining("Commit")]);

    await user.clear(box);
    await user.type(box, "/security");
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([expect.stringContaining("Review")]);

    await user.click(screen.getByRole("option", { name: /Review/ }));
    expect(box.value).toBe("Review as a security engineer.");
    expect(onValueChange).toHaveBeenLastCalledWith("Review as a security engineer.");
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.queryByRole("listbox")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(box));
  });

  it("supports keyboard navigation, wrap-around, Tab/Enter pick, highlight reset/clamp, and ignores IME/repeat/modified Enter", async () => {
    const user = userEvent.setup();
    const { onSubmit, box, rerender } = setup({ roles: [review, commit] });

    await user.type(box, "/");
    expect(screen.getAllByRole("option")[0].getAttribute("aria-selected")).toBe("true");
    await user.keyboard("{ArrowUp}");
    expect(screen.getAllByRole("option")[1].getAttribute("aria-selected")).toBe("true");
    await user.keyboard("{ArrowDown}");
    expect(screen.getAllByRole("option")[0].getAttribute("aria-selected")).toBe("true");
    await user.keyboard("{ArrowDown}");
    await user.keyboard("{Tab}");
    expect(box.value).toBe("Write the message in the imperative.");

    // Highlight resets on query change and clamps when roles shrink.
    await user.clear(box);
    await user.type(box, "/");
    await user.keyboard("{ArrowDown}");
    await user.type(box, "e");
    fireEvent.keyDown(box, { key: "Enter", isComposing: true });
    expect(box.value).toBe("/e");
    await user.keyboard("{Shift>}{Enter}{/Shift}");
    expect(box.value).toBe("/e\n");

    await user.clear(box);
    await user.type(box, "/");
    await user.keyboard("{ArrowDown}");
    rerender(<Composer onSubmit={onSubmit} roles={[review]} />);
    expect(screen.getAllByRole("option")[0].getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(box, { key: "Enter" });
    expect(box.value).toBe("Review as a security engineer.");
    fireEvent.keyDown(box, { key: "Enter", repeat: true });
    expect(onSubmit).not.toHaveBeenCalled();

    // Picking a prompt that itself starts with `/` does not reopen the menu.
    const compact: AgentRole = { id: "compact", name: "Compact", prompt: "/compact" };
    rerender(<Composer onSubmit={onSubmit} roles={[compact]} />);
    await user.clear(box);
    await user.type(box, "/");
    await user.keyboard("{Enter}");
    expect(box.value).toBe("/compact");
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("handles Escape dismissal lifecycle, spaces, and re-arming on edit/clear/send", async () => {
    const user = userEvent.setup();
    const { onSubmit, box } = setup({ roles: [review, commit] });

    await user.type(box, "/rev");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(box.value).toBe("/rev");

    await user.keyboard("{ArrowLeft}{ArrowRight}");
    expect(screen.queryByRole("listbox")).toBeNull();

    await user.type(box, "i");
    expect(screen.getByRole("listbox")).toBeTruthy();

    await user.keyboard("{Escape}");
    await user.clear(box);
    await user.paste("/rev");
    expect(screen.getByRole("listbox")).toBeTruthy();

    await user.keyboard("{Escape}");
    fireEvent.submit(box.closest("form")!);
    expect(onSubmit).toHaveBeenCalledWith("/rev", undefined);
    await user.paste("/rev");
    expect(screen.getByRole("listbox")).toBeTruthy();

    await user.clear(box);
    await user.type(box, "/rev ");
    expect(screen.queryByRole("listbox")).toBeNull();
    await user.keyboard("{Enter}");
    expect(box.value).toBe("/rev \n");
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(onSubmit).toHaveBeenLastCalledWith("/rev", undefined);
  });

  it.each<[string, AgentRole[] | null | undefined, string, string]>([
    ["no roles yet", undefined, "/", "No saved roles yet. Add one in Settings → Agents → Roles."],
    ["roles unavailable", null, "/", "Saved roles are unavailable right now."],
    ["no role matches", [review, commit], "/zzz", "No role matches that."],
  ])("shows empty/error guidance when %s and sends raw token", async (_label, roles, typed, message) => {
    const user = userEvent.setup();
    const { onSubmit, box } = setup({ roles });
    await user.type(box, typed);
    expect(screen.getByText(message)).toBeTruthy();
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    expect(screen.queryByText(/edit it before sending/)).toBeNull();
    expect(screen.queryByText("↑↓ navigate · ↵ select")).toBeNull();

    await user.keyboard("{Enter}");
    expect(box.value).toBe(`${typed}\n`);
    expect(onSubmit).not.toHaveBeenCalled();
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    expect(onSubmit).toHaveBeenCalledWith(typed, undefined);
  });

  it.each([
    ["replaced with text", "Review as a security engineer.", false],
    ["replaced with different token", "/com", false],
    ["echoed unchanged", "/rev", true],
  ])("menu state when draft is %s from outside", async (_label, nextValue, staysOpen) => {
    const user = userEvent.setup();
    const { onSubmit, box, rerender } = setup({ roles: [review] });
    await user.type(box, "/rev");
    expect(screen.getByRole("listbox")).toBeTruthy();

    rerender(<Composer onSubmit={onSubmit} roles={[review]} initialValue={nextValue} />);
    expect(box.value).toBe(nextValue);
    if (staysOpen) {
      expect(screen.getByRole("listbox")).toBeTruthy();
    } else {
      expect(screen.queryByRole("listbox")).toBeNull();
    }
  });
});
