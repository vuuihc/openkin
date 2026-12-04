import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const UI = fileURLToPath(new URL("../..", import.meta.url));
const PAGE = readFileSync(join(UI, "src/pages/RoutinesPage.tsx"), "utf8");
const EDITOR = readFileSync(join(UI, "src/components/routine/RoutineEditor.tsx"), "utf8");
const LIST = readFileSync(join(UI, "src/components/routine/RoutineList.tsx"), "utf8");
const NEW_CHAT = readFileSync(join(UI, "src/pages/NewChatPage.tsx"), "utf8");

/** The source between two markers, so a test can speak about one function. */
function block(start: string, end: string, source = PAGE): string {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from + start.length);
  expect(from).toBeGreaterThan(-1);
  expect(to).toBeGreaterThan(from);
  return source.slice(from, to);
}

describe("editing a routine", () => {
  it("opens the form on the routine's own values", () => {
    expect(LIST).toContain('{tr("routines.edit")}');
    expect(LIST).toContain("onClick={() => onEdit(r)}");
    expect(PAGE).toContain("onEdit={(r) => void openEdit(r)}");
    const open = block("const openEdit = async", "focusFormSoon(true);");
    expect(open).toContain("await getRoutine(r.id, view.deviceId)");
    expect(open).toContain("const draft = routineForm(full);");
    expect(open).toContain("rule: draft.rule,");
    expect(open).toContain("ruleZone: draft.ruleZone,");
    expect(open).toContain("toLocalInputValue(new Date(draft.nextRunMs))");
    expect(open).toContain("applyDraft(next);");
  });

  it("saves through the patch rule, not the whole form", () => {
    expect(PAGE).toContain("const patch = routinePatch(editing, {");
    expect(PAGE).toContain("await patchRoutine(editing.id, patch, view.deviceId)");
    // Nothing changed is a valid save: close, and do not send an empty PATCH.
    expect(PAGE).toContain("if (!patch) {");
    const scheduled = block("const patch = routinePatch(editing, {", "});");
    expect(scheduled).toContain("ruleZone,");
    expect(EDITOR).toContain("ruleZone={ruleZone}");
  });

  it("says which of the two things the form is doing", () => {
    expect(EDITOR).toContain(
      'editing ? tr("routines.editPanelTitle") : tr("routines.createPanelTitle")',
    );
    expect(EDITOR).toContain('editing ? tr("routines.save") : tr("routines.createAndOpen")');
  });

  it("gives the create form back what the edit borrowed it from", () => {
    const snapshot = block("const formDraft = ", "const applyDraft = ");
    for (const field of [
      "title",
      "prompt",
      "cwd",
      "agentId",
      "model",
      "permissionMode",
      "intervalSecs",
      "routineRule",
      "ruleZone",
      "nextRunLocal",
    ]) {
      expect(snapshot).toContain(field);
    }
    const restore = block("const applyDraft = ", "const closeForm = ");
    for (const setter of [
      "setTitle",
      "setPrompt",
      "setCwd",
      "setAgentId",
      "setModel",
      "setPermissionMode",
      "setIntervalSecs",
      "setRoutineRule",
      "setRuleZone",
      "setNextRunLocal",
    ]) {
      expect(restore).toContain(setter);
    }
    // The draft is taken before the edit fills the form, and put back on close.
    expect(PAGE).toContain("if (!currentEditing) createDraftRef.current = formDraft();");
    expect(PAGE).toContain("if (draft) applyDraft(draft);");
    expect(PAGE).toContain("if (editing && !closeForm()) return;");
  });

  it("reports a one-off with no instant instead of greying out Save", () => {
    expect(PAGE).toContain('if (routineRule?.kind === "once" && nextMs == null) {');
    expect(PAGE).toContain('pushToast(tr("routines.needNextRun"), "error");');
    expect(EDITOR).toContain("disabled={formLocked || !prompt.trim() || !cwd.trim()}");
    expect(PAGE).not.toContain("parseLocalDateTime(nextRunLocal) == null");
  });

  it("holds the form and the rows still while a save is in flight", () => {
    expect(PAGE).toContain(
      "disabled={creating || (machineOffline && !showCreate)}\n              onClick={() => (showCreate ? closeForm() : openCreate())}",
    );
    // Four row actions: run now, edit, pause/resume, delete.
    expect(LIST.split("disabled={!!busy[r.id] || creating || machineOffline}").length - 1).toBe(4);
  });
});

describe("a routine's model", () => {
  it("is picked from the routine's own agent, not from a free list", () => {
    const picker = block("<ModelPicker", "/>", EDITOR);
    expect(picker).toContain("value={model}");
    expect(picker).toContain("models={models}");
    expect(picker).toContain("onChange={(model) => onChange({ model })}");
    expect(picker).toContain("disabled={formLocked}");
    expect(picker).toContain('key={`${editing?.id ?? "new"}:${agentId}`}');
    // The page still decides which catalog is the selected agent's.
    expect(PAGE).toContain("models={modelsForAgent(machineAgents, agentId)}");
  });

  it("is cleared when the agent changes", () => {
    const handler = block("onChange={(agentId) => {", "}}", EDITOR);
    expect(handler).toContain('onChange({ agentId, model: "" });');
  });

  it("travels with create and with a patch", () => {
    expect(PAGE).toContain("...(model.trim() ? { model: model.trim() } : {}),");
    const edit = block("const patch = routinePatch(editing, {", "});");
    expect(edit).toContain("model,");
    const open = block("const openEdit =", "openDraftRef.current = draftKey(next);");
    expect(open).toContain("agentId: draft.agent,");
    expect(open).toContain("model: draft.model,");
    expect(open).toContain("applyDraft(next);");
  });

  it("is carried by New Chat's routine mode instead of being dropped", () => {
    expect(NEW_CHAT).toContain(
      "\n            ...(selectedModel.trim() ? { model: selectedModel.trim() } : {}),",
    );
  });
});
