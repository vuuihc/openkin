export function isImeKeyEvent(
  event: { isComposing: boolean; keyCode?: number } | null | undefined,
): boolean {
  if (!event) return false;
  return event.isComposing || event.keyCode === 229;
}
