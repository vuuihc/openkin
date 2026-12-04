import { readStorage, removeStorage, writeStorage } from "./safeStorage";

const KEY = "kin.returnToPlace";

const KNOWN_IDS = new Set(["routines", "agents", "settings", "new"]);

export function rememberPlaceReturn(id: string): void {
  writeStorage("session", KEY, id);
}

/** The entry to focus, once — reads and clears the mark. */
export function takePlaceReturn(): string | null {
  const id = readStorage("session", KEY);
  removeStorage("session", KEY);
  return id && KNOWN_IDS.has(id) ? id : null;
}

let deviceNewReturn: string | null = null;

export function rememberDeviceNewReturn(id: string): void {
  deviceNewReturn = id;
}

/** The machine action to focus, once — reads and clears the mark. */
export function takeDeviceNewReturn(): string | null {
  const id = deviceNewReturn;
  deviceNewReturn = null;
  return id;
}

export function forgetDeviceNewReturn(): void {
  deviceNewReturn = null;
}

export function forgetPlaceReturn(): void {
  forgetDeviceNewReturn();
  removeStorage("session", KEY);
}

export function focusPlaceReturn(id: string, root: ParentNode = document): boolean {
  const element = root.querySelector<HTMLElement>(`[data-phone-return="${id}"]`);
  if (!element) return false;
  element.focus();
  return true;
}
