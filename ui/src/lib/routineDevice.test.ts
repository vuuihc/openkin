import { describe, expect, it } from "vitest";
import type { Machine } from "./devices";
import { machineForRoutineDevice, resolveRoutineDevice, routineDeviceForBadge, THIS_MACHINE } from "./routineDevice";

const machine = (id: string, over: Partial<Machine> = {}): Machine => ({
  id,
  label: id,
  isSelf: false,
  online: true,
  roots: [],
  agents: [],
  ...over,
});

const SELF = machine("desktop-hub", { isSelf: true, label: "Hub" });
const LAPTOP = machine("device-laptop", { label: "Laptop" });
const STUDIO = machine("device-studio", { label: "Studio", online: false });

describe("routineDevice", () => {
  it.each([
    [[SELF, LAPTOP, STUDIO], LAPTOP.id, LAPTOP.id],
    [[SELF, LAPTOP], THIS_MACHINE, THIS_MACHINE],
    [[SELF, LAPTOP], "device-gone", LAPTOP.id],
    [[SELF, LAPTOP], "", LAPTOP.id],
    [[SELF, STUDIO, LAPTOP], "", LAPTOP.id],
    [[SELF, STUDIO], "", STUDIO.id],
    [[SELF, LAPTOP, STUDIO], STUDIO.id, STUDIO.id],
    [[SELF, STUDIO], STUDIO.id, STUDIO.id],
    [[SELF], "", THIS_MACHINE],
  ])("resolveRoutineDevice -> %s", (machines, remembered, want) => {
    expect(resolveRoutineDevice(machines, remembered)).toBe(want);
  });

  it.each([
    [[SELF, LAPTOP], "", true, false, null],
    [[SELF, LAPTOP], "", false, false, LAPTOP.id],
    [[SELF, LAPTOP], STUDIO.id, false, false, LAPTOP.id],
    [[], LAPTOP.id, false, true, LAPTOP.id],
    [[SELF], "", false, false, THIS_MACHINE],
  ])("routineDeviceForBadge -> %s", (machines, remembered, loading, failed, want) => {
    expect(routineDeviceForBadge(machines, remembered, loading, failed)).toBe(want);
  });

  it("finds self, remote, or missing machine via machineForRoutineDevice", () => {
    expect(machineForRoutineDevice([SELF, LAPTOP], "")?.isSelf).toBe(true);
    expect(machineForRoutineDevice([SELF, LAPTOP], THIS_MACHINE)?.isSelf).toBe(true);
    expect(machineForRoutineDevice([SELF, LAPTOP], SELF.id)?.id).toBe(SELF.id);
    expect(machineForRoutineDevice([SELF, LAPTOP], LAPTOP.id)?.label).toBe("Laptop");
    expect(machineForRoutineDevice([SELF], "device-gone")).toBeUndefined();
  });
});
