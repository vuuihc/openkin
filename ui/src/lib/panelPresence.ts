import { useSyncExternalStore } from "react";

export type PanelShape = "overlay" | "column";

let open = 0;
let columns = 0;
const subscribers = new Set<() => void>();

function publish(): void {
  for (const notify of subscribers) notify();
}

export function subscribePanels(notify: () => void): () => void {
  subscribers.add(notify);
  return () => {
    subscribers.delete(notify);
  };
}

/** Visible panels open right now. */
export function panelOpenCount(): number {
  return open;
}

/** Visible panels that take the column beside the conversation. */
export function panelColumnCount(): number {
  return columns;
}

export function addPanel(shape: PanelShape = "overlay"): void {
  open += 1;
  if (shape === "column") columns += 1;
  publish();
}

/** That panel is gone — unmounted, or hidden. */
export function removePanel(shape: PanelShape = "overlay"): void {
  open -= 1;
  if (shape === "column") columns -= 1;
  publish();
}

/** Whether a visible panel owns the screen, so the approval keeps its strip. */
export function usePanelOpen(): boolean {
  return useSyncExternalStore(subscribePanels, panelOpenCount, () => 0) > 0;
}

/** Whether one of the open panels is the side column. */
export function usePanelColumnOpen(): boolean {
  return useSyncExternalStore(subscribePanels, panelColumnCount, () => 0) > 0;
}
