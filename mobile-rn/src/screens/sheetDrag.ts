
/** Points the card must travel down before a release dismisses it. */
export const SHEET_DISMISS_DISTANCE = 96;

export function dragOffset(startPageY: number, pageY: number): number {
  return Math.max(0, pageY - startPageY);
}

/** True when the sheet should close on release. Exactly 96 springs back. */
export function shouldDismiss(offset: number): boolean {
  return offset > SHEET_DISMISS_DISTANCE;
}
