export const PANEL_IDS = ["files", "pr", "publish", "terminal"] as const;

export type PanelId = (typeof PANEL_IDS)[number];

export const SHELL_VIEW = "";

export type PanelContext = {
  taskId: string | null;
  /** The session's checkout is on another machine, so publishing applies to it. */
  remote: boolean;
  /** This is the desktop shell, which is the only place a terminal can exist. */
  desktop: boolean;
};

export type PanelDescriptor = {
  id: PanelId;
  /** Locale key for the panel's title, and for whatever control opens it. */
  titleKey: string;
  hint?: string;
  available(ctx: PanelContext): boolean;
};

export const PANELS: PanelDescriptor[] = [
  {
    id: "files",
    titleKey: "workspace.title",
    available: (ctx) => ctx.taskId !== null,
  },
  {
    id: "pr",
    titleKey: "pr.title",
    available: (ctx) => ctx.taskId !== null,
  },
  {
    id: "publish",
    titleKey: "publish.title",
    available: (ctx) => ctx.remote,
  },
  {
    id: "terminal",
    titleKey: "terminal.title",
    hint: "Ctrl+`",
    available: (ctx) => ctx.desktop,
  },
];

export function panelById(id: PanelId): PanelDescriptor {
  const found = PANELS.find((p) => p.id === id);
  if (!found) {
    throw new Error(`unknown panel: ${id}`);
  }
  return found;
}

export function isPanelAvailable(id: PanelId, ctx: PanelContext): boolean {
  return panelById(id).available(ctx);
}

/** The panels offered in this context, in table order. */
export function availablePanels(ctx: PanelContext): PanelDescriptor[] {
  return PANELS.filter((p) => p.available(ctx));
}

export type OpenPanel = { view: string; id: PanelId } | null;

/** What `view` is showing, if the open panel belongs to it. */
export function panelForView(open: OpenPanel, view: string): PanelId | null {
  return open && open.view === view ? open.id : null;
}

export function nextOpenPanel(open: OpenPanel, view: string, id: PanelId): OpenPanel {
  const shown = panelForView(open, view);
  return shown === id ? null : { view, id };
}

/** Closing is only ever about the view in front; another view's panel is not yours to close. */
export function closeOpenPanel(open: OpenPanel, view: string): OpenPanel {
  return open && open.view === view ? null : open;
}

export function resolvePanel(current: PanelId | null, ctx: PanelContext): PanelId | null {
  if (current === null) return null;
  return isPanelAvailable(current, ctx) ? current : null;
}
