// @vitest-environment jsdom
import type { ComponentProps } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { UserQuestion } from "../../api/client";
import { setLocale, t } from "../../i18n";
import UserQuestionCard from "./UserQuestionCard";

const options = [
  { label: "Alpha", description: "The first way" },
  { label: "Beta", description: "The second way" },
];

const single: UserQuestion = {
  id: "question-1",
  task_id: "task-1",
  payload: { question: "Which approach?", options },
  status: "pending",
  created_at: 1_700_000_000_000,
};

const multi: UserQuestion = {
  ...single,
  payload: { question: "Which ones?", options, multi_select: true },
};

beforeEach(() => setLocale("en"));

function renderCard(overrides: Partial<ComponentProps<typeof UserQuestionCard>> = {}) {
  const onAnswer = vi.fn();
  return {
    ...render(<UserQuestionCard question={single} busy={false} onAnswer={onAnswer} {...overrides} />),
    onAnswer,
  };
}

const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;

describe("UserQuestionCard", () => {
  it("handles single-select and multi-select option toggling with facade buttons", async () => {
    const user = userEvent.setup();
    const first = renderCard();
    const alpha = button("Alpha");
    expect(alpha.className).toContain("kin-btn");
    expect(screen.getByRole("button", { name: "Alpha", description: "The first way" })).toBe(alpha);

    await user.click(alpha);
    expect(alpha.getAttribute("aria-pressed")).toBe("true");
    await user.click(button("Beta"));
    expect(alpha.getAttribute("aria-pressed")).toBe("false");
    expect(button("Beta").getAttribute("aria-pressed")).toBe("true");
    first.unmount();

    renderCard({ question: multi });
    await user.click(button("Alpha"));
    await user.click(button("Beta"));
    await user.click(button("Alpha"));
    expect(button("Alpha").getAttribute("aria-pressed")).toBe("false");
    expect(button("Beta").getAttribute("aria-pressed")).toBe("true");
  });

  it("handles number shortcuts only when focused and never steals keys from inputs or buttons", async () => {
    const user = userEvent.setup();
    const { rerender, onAnswer } = renderCard({ focused: false });

    fireEvent.keyDown(window, { key: "1" });
    expect(button("Alpha").getAttribute("aria-pressed")).toBe("false");

    rerender(<UserQuestionCard question={single} focused busy={false} onAnswer={onAnswer} />);
    fireEvent.keyDown(window, { key: "1" });
    expect(button("Alpha").getAttribute("aria-pressed")).toBe("true");

    const other = screen.getByPlaceholderText(t("question.otherPlaceholder")) as HTMLInputElement;
    await user.click(other);
    await user.keyboard("2");
    expect(other.value).toBe("2");
    expect(button("Beta").getAttribute("aria-pressed")).toBe("false");

    await user.clear(other);
    await user.keyboard("Ship it{Enter}");
    expect(onAnswer).toHaveBeenCalledWith({ selected: ["Alpha"], other_text: "Ship it" });

    onAnswer.mockClear();
    button("Alpha").focus();
    await user.keyboard("{Enter}");
    expect(onAnswer).not.toHaveBeenCalled();
    expect(button("Alpha").getAttribute("aria-pressed")).toBe("false");
  });

  it("gates submit state, reflects busy, and marks footer rows as hit-rows", async () => {
    const user = userEvent.setup();
    const view = renderCard();

    expect(view.container.querySelectorAll(".kin-btn-approve")).toHaveLength(1);
    const submit = button(t("question.submit"));
    expect(submit.disabled).toBe(true);

    const other = screen.getByPlaceholderText(t("question.otherPlaceholder")) as HTMLInputElement;
    const otherRow = other.closest("[data-kin-hit-row]");
    const submitRow = submit.closest("[data-kin-hit-row]");
    expect(otherRow).not.toBeNull();
    expect(submitRow).not.toBeNull();
    expect(otherRow).not.toBe(submitRow);
    expect(otherRow).not.toBe(view.container.firstElementChild);
    expect(submitRow).not.toBe(view.container.firstElementChild);

    await user.click(button("Alpha"));
    expect(submit.disabled).toBe(false);

    view.rerender(<UserQuestionCard question={single} busy onAnswer={view.onAnswer} />);
    expect(button("Alpha").disabled).toBe(true);
    expect(other.disabled).toBe(true);
    expect(button(t("question.submitting")).disabled).toBe(true);
  });
});
