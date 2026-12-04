import { create } from "zustand";
import type { WSMessage } from "../api/contract";
import { closeOpenPanel, nextOpenPanel, type OpenPanel, type PanelId } from "../lib/panels";
import type { LensPick, WorkspaceLens } from "../lib/workspaceLens";

export type AccountMode = "claim" | "join" | "login";

/** Auth gate: session is usable until a 401 (or missing token) forces reconnect. */
export type AuthState =
  | { status: "ok" }
  | { status: "need_token"; reason: "missing" | "unauthorized" }
  | { status: "need_account"; mode: AccountMode };

export type PendingAppSignIn = {
  deviceKey: string;
  open: (url: string) => void;
};

/** One sign-in method offered by the Hub. Empty on a standalone daemon. */
export type AccountProvider = {
  id: string;
  label: string;
  kind: "password" | "oidc";
  start_url?: string;
};

export type AccountState = {
  enabled: boolean;
  authenticated: boolean;
  needsBootstrap: boolean;
  claimable: boolean;
  providers: AccountProvider[];
  email?: string;
  displayName?: string;
  identities: string[];
  linked: { id: string; provider: string }[];
};

export const NO_ACCOUNT: AccountState = {
  enabled: false,
  authenticated: false,
  needsBootstrap: false,
  claimable: false,
  providers: [],
  identities: [],
  linked: [],
};

export type WSStatus = "connecting" | "connected" | "disconnected";

export type Toast = {
  id: number;
  message: string;
  tone: "error" | "info";
};

type WSListener = (msg: WSMessage) => void;

/** Module-level fan-out so App holds one socket; pages subscribe without extra connections. */
const wsListeners = new Set<WSListener>();

export function subscribeWS(listener: WSListener): () => void {
  wsListeners.add(listener);
  return () => {
    wsListeners.delete(listener);
  };
}

export function dispatchWS(msg: WSMessage): void {
  for (const l of wsListeners) {
    try {
      l(msg);
    } catch {
      // page listener errors must not break the bus
    }
  }
}

type AppState = {
  auth: AuthState;
  account: AccountState;
  wsStatus: WSStatus;
  /** Bumped on every successful WS open so list pages can re-fetch (self-heal). */
  reconnectGen: number;
  toasts: Toast[];
  shownPanel: OpenPanel;
  showPanel: (view: string, id: PanelId) => void;
  hidePanel: (view: string) => void;
  togglePanel: (view: string, id: PanelId) => void;
  lensPick: LensPick;
  pickWorkspaceLens: (taskId: string, view: string, lens: WorkspaceLens) => void;
  setAuthOk: () => void;
  requireToken: (reason: "missing" | "unauthorized") => void;
  requireAccount: (mode: AccountMode) => void;
  setAccount: (account: AccountState) => void;
  /** Set while an app sign-in is out in the system browser; null otherwise. */
  pendingAppSignIn: PendingAppSignIn | null;
  setPendingAppSignIn: (pending: PendingAppSignIn | null) => void;
  setWSStatus: (s: WSStatus) => void;
  noteReconnect: () => void;
  pushToast: (message: string, tone?: "error" | "info") => void;
  dismissToast: (id: number) => void;
};

let toastSeq = 0;

function hasStoredToken(): boolean {
  try {
    return !!localStorage.getItem("kin_token");
  } catch {
    return false;
  }
}

export const useAppStore = create<AppState>((set) => ({
  auth: hasStoredToken() ? { status: "ok" } : { status: "need_token", reason: "missing" },
  account: NO_ACCOUNT,
  wsStatus: "connecting",
  reconnectGen: 0,
  toasts: [],
  shownPanel: null,
  showPanel: (view, id) => set({ shownPanel: { view, id } }),
  hidePanel: (view) => set((s) => ({ shownPanel: closeOpenPanel(s.shownPanel, view) })),
  togglePanel: (view, id) => set((s) => ({ shownPanel: nextOpenPanel(s.shownPanel, view, id) })),
  lensPick: null,
  pickWorkspaceLens: (taskId, view, lens) => set({ lensPick: { taskId, view, lens } }),
  setAuthOk: () => set({ auth: { status: "ok" } }),
  requireToken: (reason) => set({ auth: { status: "need_token", reason } }),
  requireAccount: (mode) => set({ auth: { status: "need_account", mode } }),
  setAccount: (account) => set({ account }),
  pendingAppSignIn: null,
  setPendingAppSignIn: (pendingAppSignIn) => set({ pendingAppSignIn }),
  setWSStatus: (wsStatus) => set({ wsStatus }),
  noteReconnect: () => set((s) => ({ reconnectGen: s.reconnectGen + 1 })),
  pushToast: (message, tone = "error") => {
    const id = ++toastSeq;
    set((s) => ({ toasts: [...s.toasts, { id, message, tone }] }));
    // Auto-dismiss after 5s.
    window.setTimeout(() => {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    }, 5000);
  },
  dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
}));
