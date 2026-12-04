// @vitest-environment jsdom
import { createRef } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { t } from "../../i18n";
import { localTimeZone, ROUTINE_HOUR_STEPS, ROUTINE_MINUTE_STEPS, type RoutineRule } from "../../lib/routineRecurrence";
import RoutineEditor, { type FormDraft, type RoutineEditorProps } from "./RoutineEditor";
import RoutineScheduleFields from "./RoutineScheduleFields";

vi.mock("../ui/SheetSelect", () => ({
  default: ({ label, value, onChange }: { label: string; value: string; onChange: (id: string) => void }) => (
    <input aria-label={label} value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));
vi.mock("../chat/CwdPicker", () => ({
  default: ({ cwd, locked, onChange }: { cwd: string; locked?: boolean; onChange: (v: string) => void }) => (
    <input aria-label="cwd" value={cwd} disabled={locked} onChange={(e) => onChange(e.target.value)} />
  ),
}));
vi.mock("../chat/PermissionModePicker", () => ({
  default: ({ value, onChange }: { value: string; onChange: (v: "yolo") => void }) => (
    <input aria-label={t("permission.label")} value={value} onChange={(e) => onChange(e.target.value as "yolo")} />
  ),
}));

const agent = { id: "kin", name: "Kin", installed: true, available: true, default: true, model_list_source: "configured" as const, model_list_status: "available" as const };
const baseDraft: FormDraft = {
  title: "Morning review", prompt: "Review new PRs", cwd: "/work/alpha", agentId: "kin", model: "",
  permissionMode: "default", conversationMode: "continue", intervalSecs: 86400, rule: null, ruleZone: null, nextRunLocal: "",
};

function setupEditor(value: Partial<FormDraft> = {}, props: Partial<RoutineEditorProps> = {}) {
  const onChange = vi.fn();
  const onSubmit = vi.fn();
  const onCancel = vi.fn();
  const utils = render(
    <RoutineEditor
      value={{ ...baseDraft, ...value }} editing={null} onChange={onChange} onSubmit={onSubmit} onCancel={onCancel}
      creating={false} formLocked={false} agents={[agent]} models={[]} deviceId="node-1" nextRunPreview={null}
      conversationHint="hint" sectionRef={createRef<HTMLElement>()} titleRef={createRef<HTMLInputElement>()} {...props}
    />,
  );
  return { ...utils, onChange, onSubmit, onCancel };
}
const form = () => screen.getByRole("region", { name: t("routines.createPanelTitle") });
const saveButton = () => screen.getByRole("button", { name: t("routines.createAndOpen") }) as HTMLButtonElement;
const cancelButton = () => screen.getByRole("button", { name: t("routines.cancel") }) as HTMLButtonElement;

describe("RoutineEditor", () => {
  it("renders labelled controls, reports patches (clearing model on agent change), and respects Cmd+Enter / Esc / picker Esc", async () => {
    const e = setupEditor({}, { models: [{ id: "opus", label: "Opus" }] });
    for (const label of [t("routines.titleLabel"), t("routines.promptLabel"), t("routines.agentLabel"), t("permission.label"), t("routines.conversationFresh"), t("routines.firstRunLabel")]) {
      expect(screen.getByLabelText(label)).toBeTruthy();
    }
    fireEvent.change(screen.getByLabelText(t("routines.titleLabel")), { target: { value: "Evening review" } });
    expect(e.onChange).toHaveBeenCalledWith({ title: "Evening review" });
    fireEvent.change(screen.getByLabelText("cwd"), { target: { value: "/work/beta" } });
    expect(e.onChange).toHaveBeenCalledWith({ cwd: "/work/beta" });
    fireEvent.change(screen.getByLabelText(t("permission.label")), { target: { value: "yolo" } });
    expect(e.onChange).toHaveBeenCalledWith({ permissionMode: "yolo" });
    fireEvent.click(screen.getByLabelText(t("routines.conversationFresh")));
    expect(e.onChange).toHaveBeenCalledWith({ conversationMode: "fresh" });
    fireEvent.change(screen.getByLabelText(t("routines.agentLabel")), { target: { value: "other" } });
    expect(e.onChange).toHaveBeenCalledWith({ agentId: "other", model: "" });
    fireEvent.change(screen.getByLabelText(t("routines.firstRunLabel")), { target: { value: "2026-11-16T09:00" } });
    expect(e.onChange).toHaveBeenCalledWith({ nextRunLocal: "2026-11-16T09:00" });

    expect(form().querySelectorAll(".kin-btn-primary")).toHaveLength(1);
    expect(cancelButton().className).toContain("kin-btn-secondary");
    expect(saveButton().className).toContain("kin-btn-primary");
    fireEvent.click(saveButton());
    fireEvent.keyDown(form(), { key: "Enter", metaKey: true });
    expect(e.onSubmit).toHaveBeenCalledTimes(2);

    const modelBtn = screen.getAllByRole("button", { name: new RegExp(`^${t("modelPicker.label")}`) })[0]!;
    fireEvent.click(modelBtn);
    await screen.findByRole("listbox");
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(e.onCancel).not.toHaveBeenCalled();
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(document.activeElement).toBe(modelBtn);

    fireEvent.keyDown(form(), { key: "Escape" });
    fireEvent.click(cancelButton());
    expect(e.onCancel).toHaveBeenCalledTimes(2);
    e.unmount();

    const saving = setupEditor({}, { creating: true });
    expect(cancelButton().disabled).toBe(true);
    fireEvent.keyDown(form(), { key: "Escape" });
    expect(saving.onCancel).not.toHaveBeenCalled();
  });

  it.each([
    [{}, {}, false],
    [{ prompt: "" }, {}, true],
    [{ cwd: "" }, {}, true],
    [{}, { formLocked: true }, true],
  ] as Array<[Partial<FormDraft>, Partial<RoutineEditorProps>, boolean]>)("disables save when prompt/cwd empty or formLocked=%j", (v, p, disabled) => {
    const view = setupEditor(v, p);
    expect(saveButton().disabled).toBe(disabled);
    fireEvent.keyDown(form(), { key: "Enter", metaKey: true });
    if (disabled) expect(view.onSubmit).not.toHaveBeenCalled();
  });
});

describe("RoutineScheduleFields", () => {
  function setupSchedule(rule: RoutineRule | null = null, ruleZone?: string | null, nextRunPreview?: number | null, nextRunLocal = "2026-03-02T15:00") {
    const onRuleChange = vi.fn();
    const onIntervalChange = vi.fn();
    const onNextRunLocalChange = vi.fn();
    const view = render(
      <RoutineScheduleFields
        intervalSecs={86400} onIntervalChange={onIntervalChange} nextRunLocal={nextRunLocal}
        onNextRunLocalChange={onNextRunLocalChange} rule={rule} onRuleChange={onRuleChange}
        ruleZone={ruleZone} nextRunPreview={nextRunPreview}
      />,
    );
    return { onRuleChange, onIntervalChange, onNextRunLocalChange, ...view };
  }
  const trigger = (s: "listbox" | "dialog", i = 0) => document.querySelectorAll<HTMLButtonElement>(`button[aria-haspopup="${s}"]`)[i]!;
  const pickDesktop = async (i: number, name: string) => {
    await userEvent.click(trigger("listbox", i));
    await userEvent.click(screen.getByRole("option", { name }));
  };

  it("switches between intervals, rules, step intervals, one-offs, and phone sheet", async () => {
    const s1 = setupSchedule();
    expect(trigger("listbox", 0).textContent).toContain(t("routines.interval1d"));
    expect(screen.getByLabelText(t("routines.firstRunLabel"))).toBeTruthy();
    const clear = screen.getByRole("button", { name: t("routines.clearFirstRun") });
    expect(clear.className).toContain("kin-btn");
    expect(clear.className).not.toContain("kin-btn-primary");
    fireEvent.click(clear);
    expect(s1.onNextRunLocalChange).toHaveBeenCalledWith("");
    await pickDesktop(0, t("routines.repeatWeekdays"));
    expect(s1.onRuleChange).toHaveBeenCalledWith({ kind: "weekdays", hour: 9, minute: 0 });
    expect(s1.onIntervalChange).not.toHaveBeenCalled();
    await pickDesktop(0, t("routines.repeatEveryHours"));
    expect(s1.onRuleChange).toHaveBeenCalledWith({ kind: "hours", every: 6 });
    await pickDesktop(0, t("routines.repeatEveryMinutes"));
    expect(s1.onRuleChange).toHaveBeenCalledWith({ kind: "minutes", every: 15 });
    await userEvent.click(trigger("dialog", 0));
    await userEvent.click(within(screen.getByRole("dialog", { name: t("routines.repeatLabel") })).getByRole("button", { name: t("routines.repeatWeekly") }));
    expect(s1.onRuleChange).toHaveBeenCalledWith({ kind: "weekly", hour: 9, minute: 0, weekdays: [1] });
    s1.unmount();

    const s2 = setupSchedule({ kind: "daily", hour: 9, minute: 30 }, undefined, null, "");
    expect((screen.getByLabelText(t("routines.timeLabel")) as HTMLInputElement).value).toBe("09:30");
    expect(screen.queryByLabelText(t("routines.firstRunLabel"))).toBeNull();
    expect(screen.queryByRole("button", { name: t("routines.clearFirstRun") })).toBeNull();
    await pickDesktop(0, t("routines.interval1h"));
    expect(s2.onRuleChange).toHaveBeenCalledWith(null);
    expect(s2.onIntervalChange).toHaveBeenCalledWith(3600);
    s2.unmount();

    const s3 = setupSchedule({ kind: "minutes", every: 15 });
    await userEvent.click(trigger("listbox", 1));
    expect(within(screen.getByRole("listbox", { name: t("routines.everyLabel") })).getAllByRole("option").map((o) => o.textContent)).toEqual(
      ROUTINE_MINUTE_STEPS.map((n) => t("routines.everyNMinutes", { n })),
    );
    expect(screen.queryByLabelText(t("routines.timeLabel"))).toBeNull();
    s3.unmount();

    const s4 = setupSchedule({ kind: "hours", every: 6 });
    await userEvent.click(trigger("listbox", 1));
    const hourBox = screen.getByRole("listbox", { name: t("routines.everyLabel") });
    expect(within(hourBox).getAllByRole("option").map((o) => o.textContent)).toEqual(ROUTINE_HOUR_STEPS.map((n) => t("routines.everyNHours", { n })));
    await userEvent.click(within(hourBox).getByRole("option", { name: t("routines.everyNHours", { n: 8 }) }));
    expect(s4.onRuleChange).toHaveBeenCalledWith({ kind: "hours", every: 8 });
  });

  it("edits weekly/monthly/once controls, renders zone-adjusted next-run previews, and enforces >=1 weekday", () => {
    const w = setupSchedule({ kind: "weekly", hour: 9, minute: 0, weekdays: [1] });
    fireEvent.change(screen.getByLabelText(t("routines.timeLabel")), { target: { value: "18:45" } });
    expect(w.onRuleChange).toHaveBeenCalledWith({ kind: "weekly", hour: 18, minute: 45, weekdays: [1] });
    fireEvent.click(screen.getByRole("button", { name: t("routines.weekday1") }));
    expect(w.onRuleChange).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: t("routines.weekday3") }));
    expect(w.onRuleChange).toHaveBeenLastCalledWith({ kind: "weekly", hour: 9, minute: 0, weekdays: [1, 3] });
    w.unmount();

    const m = setupSchedule({ kind: "monthly", hour: 9, minute: 0, days: [1] });
    fireEvent.change(screen.getByLabelText(t("routines.dayOfMonthLabel")), { target: { value: "15" } });
    expect(m.onRuleChange).toHaveBeenCalledWith({ kind: "monthly", hour: 9, minute: 0, days: [15] });
    m.unmount();

    const once = setupSchedule({ kind: "once" }, undefined, 1_800_000_000_000);
    expect(screen.getByLabelText(t("routines.onceLabel"))).toBeTruthy();
    expect(document.body.textContent).not.toContain(t("routines.nextRunPreview", { when: "" }).trim());
    once.unmount();

    const at = new Date("2026-03-02T09:30:00").getTime();
    const foreign = ["Asia/Shanghai", "America/New_York", "Europe/Berlin"].find((z) => z !== localTimeZone())!;
    const z1 = setupSchedule({ kind: "daily", hour: 9, minute: 30 }, foreign, at);
    expect(screen.getByText(t("routines.ruleTimezone", { zone: foreign }))).toBeTruthy();
    expect(screen.getByText(t("routines.nextRunPreview", { when: new Date(at).toLocaleString(undefined, { timeZone: foreign }) }))).toBeTruthy();
    z1.unmount();

    setupSchedule({ kind: "daily", hour: 9, minute: 0 }, "", at);
    expect(screen.getByText(t("routines.ruleTimezoneDaemon"))).toBeTruthy();
  });
});
