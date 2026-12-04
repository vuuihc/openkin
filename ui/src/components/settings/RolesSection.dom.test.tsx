// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { t } from "../../i18n";
import type { AgentRole } from "../../lib/agentRoles";
import { RolesSection } from "./RolesSection";

const review: AgentRole = { id: "review", name: "Review", prompt: "Review as a security engineer." };
const commit: AgentRole = { id: "commit", name: "Commit", prompt: "Write in the imperative." };

function setup(roles: AgentRole[] = []) {
  const onChange = vi.fn();
  const onSave = vi.fn();
  render(<RolesSection roles={roles} onChange={onChange} onSave={onSave} />);
  return { onChange, onSave };
}

describe("RolesSection", () => {
  it("shows empty copy and adds a new role", () => {
    const { onChange } = setup();
    expect(screen.getByText(t("settings.roles.empty"))).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: t("settings.roles.add") }));
    const next = onChange.mock.calls[0][0] as AgentRole[];
    expect(next).toHaveLength(1);
    expect(next[0].id).toBeTruthy();
    expect(next[0].name).toBe("");
  });

  it("edits name/prompt by id, removes only targeted row, and calls save", () => {
    const first = setup([review, commit]);
    fireEvent.change(screen.getByLabelText(t("settings.roles.name", { index: 2 })), {
      target: { value: "Commit messages" },
    });
    expect(first.onChange.mock.calls[0][0]).toEqual([review, { ...commit, name: "Commit messages" }]);

    const prompt = screen.getByLabelText(t("settings.roles.prompt", { index: 1 }));
    expect(prompt).toBeInstanceOf(HTMLTextAreaElement);
    expect(screen.getByRole("textbox", { name: t("settings.roles.prompt", { index: 1 }) })).toBe(prompt);
    fireEvent.change(prompt, { target: { value: "New text." } });
    expect(first.onChange.mock.calls[1][0]).toEqual([{ ...review, prompt: "New text." }, commit]);

    fireEvent.click(screen.getByRole("button", { name: t("settings.roles.remove", { name: "Review" }) }));
    expect(first.onChange.mock.calls[2][0]).toEqual([commit]);

    fireEvent.click(screen.getByRole("button", { name: t("settings.localAgents.save") }));
    expect(first.onSave).toHaveBeenCalledTimes(1);
  });
});
