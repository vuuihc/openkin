type Guard = { canLeave: () => boolean; dirty: () => boolean };

let current: Guard | null = null;
let armed = false;
let sentinel: string | null = null;
let listening = false;
let pendingAction: (() => void) | null = null;
/** The sentinel an in-flight departure is unwinding from. */
let pendingToken: string | null = null;
let releasing = false;
let allowing = false;
let allowFromPath: string | null = null;
let reconcileTimer: number | null = null;

function historyState(): Record<string, unknown> | null {
  if (typeof window === "undefined") return null;
  const state = window.history.state;
  return state && typeof state === "object" ? (state as Record<string, unknown>) : null;
}

function hasBrowserStack(): boolean {
  const state = historyState();
  return Boolean(state) && typeof state!.idx === "number";
}

function sentinelIsTop(): boolean {
  return armed && historyState()?.kinLeaveGuard === sentinel;
}

function sheetIsTop(): boolean {
  const state = historyState();
  return state !== null && typeof state.kinSheet === "string";
}

function armHistory(): void {
  if (armed || typeof window === "undefined" || !hasBrowserStack()) return;
  const state = historyState()!;
  const token = `kin-leave-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  window.history.pushState({ ...state, kinLeaveGuard: token }, "", window.location.href);
  sentinel = token;
  armed = true;
  if (!listening) {
    window.addEventListener("popstate", onPopState);
    listening = true;
  }
}

function releaseSentinel(): void {
  if (!armed) return;
  if (!sentinelIsTop()) {
    armed = false;
    sentinel = null;
    return;
  }
  armed = false;
  sentinel = null;
  window.history.back();
}

function reconcile(): void {
  const want = Boolean(current?.dirty());
  if (want) {
    if (armed && !sentinelIsTop() && !sheetIsTop()) {
      armed = false;
      sentinel = null;
    }
    armHistory();
  } else releaseSentinel();
}

function scheduleReconcile(): void {
  if (typeof window === "undefined") return;
  if (reconcileTimer !== null) window.clearTimeout(reconcileTimer);
  reconcileTimer = window.setTimeout(() => {
    reconcileTimer = null;
    reconcile();
  }, 0);
}

export function scheduleLeaveGuardReconcile(): void {
  scheduleReconcile();
}

function onPopState(event: PopStateEvent): void {
  if (pendingAction) {
    const state = (event.state ?? null) as Record<string, unknown> | null;
    if (
      (pendingToken !== null && state?.kinLeaveGuard === pendingToken) ||
      (state !== null && typeof state.kinSheet === "string")
    ) {
      window.history.back();
      return;
    }
    const action = pendingAction;
    pendingAction = null;
    pendingToken = null;
    releasing = false;
    armed = false;
    sentinel = null;
    const beforePathname = window.location.pathname;
    action();
    if (window.location.pathname === beforePathname) scheduleReconcile();
    return;
  }
  if (allowing) {
    allowing = false;
    releasing = false;
    const stayed = allowFromPath !== null && window.location.pathname === allowFromPath;
    allowFromPath = null;
    if (stayed) scheduleReconcile();
    return;
  }
  if (!armed) return;
  const state = (event.state ?? null) as Record<string, unknown> | null;
  if (state && typeof state.kinLeaveGuard === "string") {
    // A forward move landed on a sentinel; it is still the page's own entry.
    return;
  }
  // The sentinel was popped. The screen is still mounted and can be asked.
  armed = false;
  sentinel = null;
  if (!current) return;
  if (current.canLeave()) {
    allowing = true;
    releasing = true;
    allowFromPath = window.location.pathname;
    window.history.back();
  } else {
    armHistory();
  }
}

/** Register the screen's leave guard; returns the unregister. */
export function setLeaveGuard(canLeave: () => boolean, dirty = false): () => void {
  const guard: Guard = { canLeave, dirty: () => dirty };
  current = guard;
  scheduleReconcile();
  return () => {
    if (current !== guard) return;
    current = null;
    scheduleReconcile();
  };
}

export function canLeaveScreen(): boolean {
  return current ? current.canLeave() : true;
}

export function runGuardedNavigation(action: () => void, approved = false): boolean {
  if (releasing || pendingAction !== null) return false;
  if (!approved && !canLeaveScreen()) return false;
  if (sentinelIsTop() || (armed && sheetIsTop())) {
    pendingAction = action;
    pendingToken = sentinel;
    releasing = true;
    armed = false;
    sentinel = null;
    window.history.back();
    return true;
  }
  armed = false;
  sentinel = null;
  action();
  return true;
}

/** Whether a dirty page is currently holding a duplicate entry for Back. */
export function isLeaveGuardArmed(): boolean {
  return sentinelIsTop();
}

/** Test hook: drop a guard a failed test left behind. */
export function resetLeaveGuard(): void {
  if (typeof window !== "undefined" && reconcileTimer !== null) {
    window.clearTimeout(reconcileTimer);
  }
  reconcileTimer = null;
  if (typeof window !== "undefined" && listening) {
    window.removeEventListener("popstate", onPopState);
  }
  listening = false;
  current = null;
  armed = false;
  sentinel = null;
  pendingAction = null;
  pendingToken = null;
  releasing = false;
  allowing = false;
  allowFromPath = null;
}
