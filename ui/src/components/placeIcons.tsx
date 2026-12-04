import type { ReactNode } from "react";
import type { PanelId } from "../lib/panels";
import type { PlaceId } from "../lib/places";
import {
  IconAgents,
  IconExternal,
  IconFile,
  IconPlus,
  IconPullRequest,
  IconRoutines,
  IconSessions,
  IconSettings,
  IconTerminal,
  type IconProps,
} from "./icons";

export const PLACE_ICONS: Record<PlaceId, (p: IconProps) => ReactNode> = {
  new: IconPlus,
  sessions: IconSessions,
  routines: IconRoutines,
  agents: IconAgents,
  settings: IconSettings,
};

export const PANEL_ICONS: Record<PanelId, (p: IconProps) => ReactNode> = {
  files: IconFile,
  pr: IconPullRequest,
  publish: IconExternal,
  terminal: IconTerminal,
};
