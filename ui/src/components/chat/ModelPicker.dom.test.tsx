// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setLocale } from "../../i18n";
import { CUSTOM_MODEL_ID, modelPickerOptions } from "../../lib/agentModels";
import ModelPicker from "./ModelPicker";

vi.mock("../ui/SearchSelect", () => ({
  default: (props: {
    label: string;
    value: string;
    display?: string;
    onChange: (id: string) => void;
  }) => (
    <>
      <button
        type="button"
        data-testid="trigger"
        data-value={props.value}
        data-display={props.display ?? ""}
        onClick={() => props.onChange("__custom__")}
      >
        {props.label}
      </button>
      <button type="button" data-testid="pick" onClick={() => props.onChange("opus")}>
        pick opus
      </button>
    </>
  ),
}));

const MODELS = [{ id: "opus", label: "Opus" }];

function setup(value: string, onChange = vi.fn()) {
  render(<ModelPicker value={value} models={MODELS} compact onChange={onChange} />);
  return { trigger: screen.getByTestId("trigger"), onChange };
}

beforeEach(() => {
  setLocale("en");
});

describe("ModelPicker compact sheet selection", () => {
  it("marks the custom row for a model the catalog does not list", () => {
    const { trigger } = setup("my-model");
    expect(trigger.dataset.value).toBe(CUSTOM_MODEL_ID);
    // The chip still names the model itself, not the menu entry.
    expect(trigger.dataset.display).toBe("my-model");
  });

  it("marks the default row when no model is selected", () => {
    const { trigger } = setup("");
    expect(trigger.dataset.value).toBe("");
    expect(trigger.dataset.display).toBe("");
  });

  it("marks the custom row after Custom is chosen, not Default", async () => {
    const { trigger, onChange } = setup("");
    await userEvent.click(trigger);
    // Choosing Custom clears the selection so the user can type an id.
    expect(onChange).toHaveBeenCalledWith("");
    expect(trigger.dataset.value).toBe(CUSTOM_MODEL_ID);
    expect(trigger.dataset.display).toBe("Custom model…");
  });

  it("passes a listed model id through unchanged", async () => {
    const { trigger, onChange } = setup("");
    await userEvent.click(screen.getByTestId("pick"));
    expect(onChange).toHaveBeenCalledWith("opus");
    expect(trigger.dataset.value).toBe("");
  });
});

describe("the desktop model panel", () => {
  it("heads each provider's models and walks them with the arrow keys", async () => {
    const { default: SearchSelect } =
      await vi.importActual<typeof import("../ui/SearchSelect")>("../ui/SearchSelect");
    const options = modelPickerOptions(
      [
        { id: "volcengine/opus", label: "Opus" },
        { id: "volcengine/sonnet", label: "Sonnet" },
        { id: "openai/gpt", label: "GPT" },
      ],
      { default: "Default model", custom: "Custom model…" },
    );

    render(
      <SearchSelect
        label="Model"
        value=""
        options={options}
        onChange={() => {}}
        searchable
        searchPlaceholder="Search models"
      />,
    );

    await userEvent.click(screen.getAllByRole("button", { name: /^Model/ })[0]);

    expect(screen.getByText("volcengine")).toBeTruthy();
    expect(screen.getByText("openai")).toBeTruthy();
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(screen.getAllByRole("option")[0]);
  });

  it("separates same-named gateway models under their full provider path", async () => {
    const { default: SearchSelect } =
      await vi.importActual<typeof import("../ui/SearchSelect")>("../ui/SearchSelect");
    const options = modelPickerOptions(
      [
        { id: "volcengine-gw/dashscope/glm-5.3[1m]", label: "GLM 5.3" },
        { id: "volcengine-gw/volcengine/glm-5.3[1m]", label: "GLM 5.3" },
      ],
      { default: "Default model", custom: "Custom model…" },
    );

    render(
      <SearchSelect
        label="Model"
        value=""
        options={options}
        onChange={() => {}}
        searchable
        searchPlaceholder="Search models"
      />,
    );
    await userEvent.click(screen.getAllByRole("button", { name: /^Model/ })[0]);

    expect(screen.getByText("volcengine-gw/dashscope")).toBeTruthy();
    expect(screen.getByText("volcengine-gw/volcengine")).toBeTruthy();
    expect(screen.getAllByText("GLM 5.3")).toHaveLength(2);

    await userEvent.type(screen.getByRole("combobox"), "dashscope");
    expect(screen.getAllByRole("option")).toHaveLength(1);
  });
});
