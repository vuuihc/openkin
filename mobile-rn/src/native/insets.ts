
export const NO_INSETS = { top: 0, right: 0, bottom: 0, left: 0 };

export function headerTopInset(insetTop: number): number {
  return insetTop > 0 ? insetTop + 8 : 12;
}

export const HEADER_ROW_HEIGHT = 56;

export function headerTotalHeight(insetTop: number): number {
  return HEADER_ROW_HEIGHT + headerTopInset(insetTop);
}

export function composerBottomInset(insetBottom: number): number {
  return insetBottom > 0 ? insetBottom + 8 : 24;
}
