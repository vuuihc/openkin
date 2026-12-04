/** Known models from GET /api/agents for the composer model picker. */

export type AgentModelOption = {
  id: string;
  label?: string;
  tier?: string;
};

/** Short label for UI: prefer catalog label, else last path segment of id. */
export function modelPickerLabel(m: AgentModelOption): string {
  const label = (m.label || "").trim();
  if (label) return label;
  const id = m.id.trim();
  const slash = id.lastIndexOf("/");
  return slash >= 0 ? id.slice(slash + 1) : id;
}

/** Models for one agent id from the agents list. */
export function modelsForAgent(
  agents: { id: string; models?: AgentModelOption[] }[],
  agentId: string,
): AgentModelOption[] {
  const a = agents.find((x) => x.id === agentId);
  return a?.models ?? [];
}

export function isListedModel(models: AgentModelOption[], modelId: string): boolean {
  return models.some((model) => model.id === modelId.trim());
}

/** Resolve display value: empty string means "agent default". */
export function normalizeModelSelection(value: string | null | undefined): string {
  return (value || "").trim();
}

export const CUSTOM_MODEL_ID = "__custom__";

function modelPickerProvider(id: string): string {
  const trimmed = id.trim();
  const slash = trimmed.lastIndexOf("/");
  return slash > 0 ? trimmed.slice(0, slash) : "";
}

/** Rows every model picker shows: Default, the agent's catalog, Custom. */
export function modelPickerOptions(
  models: AgentModelOption[],
  copy: { default: string; custom: string },
): { id: string; label: string; detail?: string; group?: string }[] {
  const rows: { id: string; label: string; detail?: string; group?: string }[] = [];
  const seen = new Set<string>();
  for (const m of models) {
    const key = m.id.trim();
    if (seen.has(key)) continue;
    seen.add(key);
    const provider = modelPickerProvider(m.id);
    const detail = [m.tier, provider].filter(Boolean).join(" · ");
    rows.push({
      id: m.id,
      label: modelPickerLabel(m),
      ...(detail ? { detail } : {}),
      ...(provider ? { group: provider } : {}),
    });
  }
  return [{ id: "", label: copy.default }, ...rows, { id: CUSTOM_MODEL_ID, label: copy.custom }];
}

export function modelPickerSelection(current: string, custom: boolean): string {
  return custom ? CUSTOM_MODEL_ID : current;
}

export function modelPickTarget(id: string): { custom: boolean; value: string } {
  return id === CUSTOM_MODEL_ID ? { custom: true, value: "" } : { custom: false, value: id };
}
