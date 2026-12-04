import { useCallback, useSyncExternalStore } from "react";

let revealedKey: string | null = null;
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const setRevealedKey = (next: string | null) => {
  if (revealedKey === next) return;
  revealedKey = next;
  for (const listener of listeners) listener();
};

/** Toggle the actions of one message; revealing another hides the first. */
export const toggleMobileMessageActions = (messageKey: string) => {
  setRevealedKey(revealedKey === messageKey ? null : messageKey);
};

export const useMobileMessageActionsRevealed = (messageKey: string): boolean => {
  const getSnapshot = useCallback(() => revealedKey === messageKey, [messageKey]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
};

const INTERACTIVE_TARGET_SELECTOR =
  'a, button, input, textarea, select, summary, label, [role="button"], [role="link"], [role="menuitem"], [contenteditable="true"]';

export const isMessageActionsToggleTap = (target: EventTarget | null): boolean => {
  if (!(target instanceof Element)) return false;
  if (target.closest(INTERACTIVE_TARGET_SELECTOR)) return false;
  const selection = typeof window === "undefined" ? null : window.getSelection();
  return !selection || selection.isCollapsed;
};
