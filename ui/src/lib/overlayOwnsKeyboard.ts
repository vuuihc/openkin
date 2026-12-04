const OVERLAY_SELECTOR = [
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="listbox"]',
  "[data-sheet-layer]",
].join(", ");

function rendered(element: Element): boolean {
  for (let node: Element | null = element; node; node = node.parentElement) {
    if (node.getAttribute("aria-hidden") === "true" || node.hasAttribute("hidden")) return false;
    const style = window.getComputedStyle(node);
    if (style.display === "none" || style.visibility === "hidden") return false;
  }
  return true;
}

export function overlayOwnsKeyboard(root: ParentNode = document): boolean {
  for (const element of root.querySelectorAll(OVERLAY_SELECTOR)) {
    if (rendered(element)) return true;
  }
  return false;
}

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(", ");

function isUsableFocusTarget(element: HTMLElement, panel: HTMLElement): boolean {
  if (element.tabIndex < 0) return false;
  const own = window.getComputedStyle(element);
  if (own.visibility === "hidden" || own.visibility === "collapse") return false;
  for (let node: HTMLElement | null = element; node; node = node.parentElement) {
    if (node.hasAttribute("inert")) return false;
    if (window.getComputedStyle(node).display === "none") return false;
    if (node === panel) break;
  }
  return true;
}

/** Focusable stops inside `panel` in document order; optionally filter hidden nodes. */
export function focusableWithin(panel: HTMLElement, checkVisibility = false): HTMLElement[] {
  const nodes = Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  return checkVisibility ? nodes.filter((el) => isUsableFocusTarget(el, panel)) : nodes;
}

/** Cycle Tab / Shift+Tab inside an overlay container without letting focus escape. */
export function trapTabFocus(
  container: HTMLElement,
  event: Pick<KeyboardEvent, "key" | "shiftKey" | "preventDefault">,
  options?: {
    checkVisibility?: boolean;
    extraItems?: HTMLElement[];
    focusOutsideToFirst?: boolean;
    preventScroll?: boolean;
  },
): void {
  if (event.key !== "Tab") return;
  const items = [
    ...focusableWithin(container, options?.checkVisibility),
    ...(options?.extraItems ?? []),
  ];
  const focusOpts = options?.preventScroll ? { preventScroll: true } : undefined;
  if (items.length === 0) {
    event.preventDefault();
    container.focus(focusOpts);
    return;
  }
  const first = items[0]!;
  const last = items[items.length - 1]!;
  const active = document.activeElement;
  if (options?.focusOutsideToFirst && (!(active instanceof Node) || !container.contains(active))) {
    event.preventDefault();
    first.focus(focusOpts);
  } else if (event.shiftKey && (active === first || active === container)) {
    event.preventDefault();
    last.focus(focusOpts);
  } else if (!event.shiftKey && (active === last || (options?.checkVisibility && active === container))) {
    event.preventDefault();
    first.focus(focusOpts);
  }
}
