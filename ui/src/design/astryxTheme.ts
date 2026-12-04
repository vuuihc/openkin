import { defineTheme } from "@astryxdesign/core";
import { neutralTheme } from "@astryxdesign/theme-neutral";
import { cssValue, PRESENTED_TOKENS } from "./colors";

export type KinTokenBinding =
  { readonly astryx: readonly string[]; readonly note?: string } | { readonly extension: string };

export const KIN_TOKEN_BINDINGS: Readonly<Record<string, KinTokenBinding>> = {
  "--kin-page": { astryx: ["--color-background-body"] },
  "--kin-bg": { astryx: ["--color-background-surface"] },
  "--kin-elevated-rgb": {
    astryx: ["--color-background-card"],
    note: "Kin's cards, popovers and active tab share one step; Astryx splits card from popover, so the popover slot takes the panel step instead.",
  },
  "--kin-panel-rgb": { astryx: ["--color-background-popover"] },
  "--kin-sidebar": {
    extension:
      "The navigation rail is its own surface in Kin. Astryx's AppShell has navigation variants rather than a sidebar colour token, and the shell slice (S1) decides how the rail is painted.",
  },
  "--kin-inspector": {
    extension:
      "The inspector is a third content surface between the page and a card. Astryx's ladder has no slot between surface and card; the workspace slice (W1) owns how the panel is painted.",
  },

  "--kin-text": { astryx: ["--color-text-primary", "--color-icon-primary"] },
  "--kin-secondary": { astryx: ["--color-text-secondary", "--color-icon-secondary"] },
  "--kin-muted-rgb": {
    extension:
      "Astryx's third step is --color-text-disabled, which means unavailable rather than quiet. Painting captions with it would say the wrong thing, so the facade keeps reading --kin-muted.",
  },

  // Lines and washes.
  "--kin-hairline": { astryx: ["--color-border"] },
  "--kin-hairline-strong": { astryx: ["--color-border-emphasized"] },
  "--kin-fill": { astryx: ["--color-background-muted"] },
  "--kin-fill-strong": {
    extension:
      "Astryx has one muted wash; Kin keeps a second, stronger step for pressed and selected controls.",
  },

  // Keyboard focus.
  "--kin-focus-ring": { astryx: ["--focus-outline-color"] },

  "--kin-blue-rgb": { astryx: ["--color-accent", "--color-info"] },
  "--kin-orange-rgb": { astryx: ["--color-warning"] },
  "--kin-green-rgb": { astryx: ["--color-success"] },
  "--kin-red-rgb": { astryx: ["--color-error"] },

  // Status ink: text and glyphs drawn on a surface, not on the fill.
  "--kin-blue-ink-rgb": {
    astryx: [
      "--color-text-info",
      "--color-icon-info",
      "--color-text-accent",
      "--color-icon-accent",
    ],
  },
  "--kin-orange-ink-rgb": { astryx: ["--color-text-warning", "--color-icon-warning"] },
  "--kin-green-ink-rgb": { astryx: ["--color-text-success", "--color-icon-success"] },
  "--kin-red-ink-rgb": { astryx: ["--color-text-error", "--color-icon-error"] },

  "--kin-on-status": {
    astryx: ["--color-on-success", "--color-on-warning", "--color-on-error"],
    note: "Near-black, because three of the four Kin status fills are light pigments. Astryx's info slot is the blue fill, which takes --kin-on-brand instead.",
  },
  "--kin-on-brand": { astryx: ["--color-on-accent", "--color-on-info"] },

  "--kin-bubble-user": {
    extension: "The user's chat bubble is a conversation concept, not a control colour.",
  },
  "--kin-agent-claude": { extension: "Agent identity mark; the agent's own brand colour." },
  "--kin-agent-codex": { extension: "Agent identity mark; the agent's own brand colour." },
  "--kin-agent-droid": { extension: "Agent identity mark; the agent's own brand colour." },
  "--kin-agent-workbuddy": { extension: "Agent identity mark; the agent's own brand colour." },
  "--kin-agent-trae": { extension: "Agent identity mark; the agent's own brand colour." },
  "--kin-agent-doubao": { extension: "Agent identity mark; the agent's own brand colour." },
  "--kin-agent-zcode": { extension: "Agent identity mark; the agent's own brand colour." },

  "--kin-shadow-1": {
    extension:
      "Astryx elevation is a complete box-shadow value; Kin's is a colour plus the Tailwind scale's geometry. The facade translates the elevation classes instead.",
  },
  "--kin-shadow-2": {
    extension:
      "Astryx elevation is a complete box-shadow value; Kin's is a colour plus the Tailwind scale's geometry. The facade translates the elevation classes instead.",
  },
  "--kin-shadow-3": {
    extension:
      "Astryx elevation is a complete box-shadow value; Kin's is a colour plus the Tailwind scale's geometry. The facade translates the elevation classes instead.",
  },
};

/** Every Kin token that stays a Kin custom property, with its reason. */
export function kinExtensionTokens(): string[] {
  return PRESENTED_TOKENS.filter((name) => "extension" in KIN_TOKEN_BINDINGS[name]);
}

function valueFor(kinToken: string): string {
  return cssValue(kinToken);
}

export function astryxTokenValues(): Record<string, string> {
  const values: Record<string, string> = {};
  for (const [kinToken, binding] of Object.entries(KIN_TOKEN_BINDINGS)) {
    if (!("astryx" in binding)) continue;
    for (const astryxToken of binding.astryx) {
      values[astryxToken] = valueFor(kinToken);
    }
  }
  return values;
}

export const COARSE_POINTER_CONTROL_FLOOR = "44px";

const KIN_FONT_TOKENS = {
  "--font-family-body": "var(--console-font-sans)",
  "--font-family-heading": "var(--console-font-sans)",
} as const;

const coarsePointerRule = {
  when: { pointer: "coarse" as const },
  value: {
    tokens: {
      "--size-element-sm": COARSE_POINTER_CONTROL_FLOOR,
      "--size-element-md": COARSE_POINTER_CONTROL_FLOOR,
      "--size-element-lg": COARSE_POINTER_CONTROL_FLOOR,
      ...KIN_FONT_TOKENS,
    },
  },
};

export const kinAstryxTheme = defineTheme({
  name: "kin",
  extends: neutralTheme,
  tokens: {
    ...astryxTokenValues(),
    ...KIN_FONT_TOKENS,
  },
  motion: { tempo: 1, character: "standard" },
  adaptations: { rules: [coarsePointerRule] },
});

export const ASTRYX_LOCALE_TAGS: Readonly<Record<string, string>> = {
  zh: "zh-CN",
  en: "en",
};

/** The Astryx locale for a Kin locale, falling back to the shipped English catalog. */
export function astryxLocaleFor(kinLocale: string): string {
  return ASTRYX_LOCALE_TAGS[kinLocale] ?? "en";
}
