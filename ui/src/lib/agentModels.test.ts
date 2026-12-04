import { describe, expect, it } from "vitest";
import {
  CUSTOM_MODEL_ID,
  isListedModel,
  modelPickerOptions,
  modelPickerSelection,
  modelPickTarget,
  normalizeModelSelection,
} from "./agentModels";

describe("agentModels", () => {
  it("normalizes selections, checks listed ids, and maps picker selections/targets", () => {
    expect(isListedModel([{ id: "sonnet" }], "sonnet")).toBe(true);
    expect(isListedModel([{ id: "sonnet" }], "proxy/preview-model")).toBe(false);
    expect(normalizeModelSelection(" proxy/preview-model ")).toBe("proxy/preview-model");
    expect(normalizeModelSelection("  ")).toBe("");

    expect(modelPickerSelection("", false)).toBe("");
    expect(modelPickerSelection("claude-opus-5-5", false)).toBe("claude-opus-5-5");
    expect(modelPickerSelection("", true)).toBe(CUSTOM_MODEL_ID);
    expect(modelPickerSelection("claude-opus-5-5", true)).toBe(CUSTOM_MODEL_ID);

    expect(modelPickTarget(CUSTOM_MODEL_ID)).toEqual({ custom: true, value: "" });
    expect(modelPickTarget("")).toEqual({ custom: false, value: "" });
    expect(modelPickTarget("claude-opus-5-5")).toEqual({ custom: false, value: "claude-opus-5-5" });
  });

  it("builds grouped, deduplicated picker options bounded by Default and Custom", () => {
    const labels = { default: "Default", custom: "Custom" };
    expect(modelPickerOptions([{ id: "gw/opus", label: "Opus", tier: "strong" }, { id: "sonnet" }], labels)).toEqual([
      { id: "", label: "Default" },
      { id: "gw/opus", label: "Opus", detail: "strong · gw", group: "gw" },
      { id: "sonnet", label: "sonnet" },
      { id: CUSTOM_MODEL_ID, label: "Custom" },
    ]);

    const nested = modelPickerOptions(
      [
        { id: "gw/dashscope/glm-5.3[1m]", label: "GLM 5.3" },
        { id: "gw/volcengine/glm-5.3[1m]", label: "GLM 5.3" },
        { id: "gw/glm-5.3[1m]", label: "GLM 5.3" },
        { id: " gw/glm-5.3[1m] ", label: "Duplicate" },
      ],
      labels,
    );
    expect(nested.slice(1, -1)).toEqual([
      { id: "gw/dashscope/glm-5.3[1m]", label: "GLM 5.3", detail: "gw/dashscope", group: "gw/dashscope" },
      { id: "gw/volcengine/glm-5.3[1m]", label: "GLM 5.3", detail: "gw/volcengine", group: "gw/volcengine" },
      { id: "gw/glm-5.3[1m]", label: "GLM 5.3", detail: "gw", group: "gw" },
    ]);
  });
});
