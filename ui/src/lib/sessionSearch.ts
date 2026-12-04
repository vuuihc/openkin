export function focusInsideConversationPane(): boolean {
  const focused = document.activeElement;
  return focused instanceof Element && Boolean(focused.closest("[data-conversation-pane]"));
}

export function focusSessionSearch(): boolean {
  const input = document.querySelector<HTMLInputElement>("[data-session-search]");
  if (!input) return false;
  input.focus({ preventScroll: true });
  input.select();
  return true;
}
