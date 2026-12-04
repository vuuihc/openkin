
export function isTriplet(name: string): boolean {
  return name.endsWith("-rgb");
}

/** The token as a value a `style` property can take, triplet or not. */
export function cssValue(name: string): string {
  return isTriplet(name) ? `rgb(var(${name}) / 1)` : `var(${name})`;
}

export type TokenGroup = {
  labelKey: string;
  noteKey: string;
  kind: "swatch" | "ink" | "focus" | "on-fill" | "elevation";
  /** These tokens are pigments a foreground is drawn on, so each needs a pairing. */
  fills?: boolean;
  /** These tokens are surfaces a colour is measured against. */
  surfaces?: boolean;
  tokens: readonly string[];
};

const SURFACES = [
  "--kin-page",
  "--kin-sidebar",
  "--kin-bg",
  "--kin-inspector",
  "--kin-elevated-rgb",
  "--kin-panel-rgb",
] as const;

export const SURFACE_TOKENS: readonly string[] = SURFACES;

export const TOKEN_GROUPS: readonly TokenGroup[] = [
  {
    labelKey: "design.groupSurfaces",
    noteKey: "design.noteSurfaces",
    kind: "swatch",
    surfaces: true,
    tokens: SURFACES,
  },
  {
    labelKey: "design.groupInk",
    noteKey: "design.noteInk",
    kind: "ink",
    tokens: ["--kin-text", "--kin-secondary", "--kin-muted-rgb"],
  },
  {
    labelKey: "design.groupLines",
    noteKey: "design.noteLines",
    kind: "swatch",
    tokens: ["--kin-hairline", "--kin-hairline-strong", "--kin-fill", "--kin-fill-strong"],
  },
  {
    labelKey: "design.groupFocus",
    noteKey: "design.noteFocus",
    kind: "focus",
    tokens: ["--kin-focus-ring"],
  },
  {
    labelKey: "design.groupFills",
    noteKey: "design.noteFills",
    kind: "swatch",
    fills: true,
    tokens: [
      "--kin-blue-rgb",
      "--kin-orange-rgb",
      "--kin-green-rgb",
      "--kin-red-rgb",
      "--kin-bubble-user",
      "--kin-agent-claude",
      "--kin-agent-codex",
      "--kin-agent-droid",
      "--kin-agent-workbuddy",
      "--kin-agent-trae",
      "--kin-agent-doubao",
      "--kin-agent-zcode",
    ],
  },
  {
    labelKey: "design.groupStatusInk",
    noteKey: "design.noteStatusInk",
    kind: "ink",
    tokens: [
      "--kin-blue-ink-rgb",
      "--kin-orange-ink-rgb",
      "--kin-green-ink-rgb",
      "--kin-red-ink-rgb",
    ],
  },
  {
    labelKey: "design.groupOnFill",
    noteKey: "design.noteOnFill",
    kind: "on-fill",
    tokens: ["--kin-on-status", "--kin-on-brand"],
  },
  {
    labelKey: "design.groupElevation",
    noteKey: "design.noteElevation",
    kind: "elevation",
    tokens: ["--kin-shadow-1", "--kin-shadow-2", "--kin-shadow-3"],
  },
];

export const ELEVATION_CLASS: Record<string, string> = {
  "--kin-shadow-1": "shadow-e1",
  "--kin-shadow-2": "shadow-e2",
  "--kin-shadow-3": "shadow-e3",
};

export const PRESENTED_TOKENS: string[] = TOKEN_GROUPS.flatMap((g) => [...g.tokens]);

/** Every token that is a pigment, gathered from the groups that say so. */
export const FILL_TOKENS: string[] = TOKEN_GROUPS.filter((g) => g.fills).flatMap((g) => [
  ...g.tokens,
]);

export const TINTED_FILLS: readonly string[] = FILL_TOKENS.filter((n) => n.endsWith("-rgb")).map(
  (n) => n.slice("--".length, -"-rgb".length),
);

export const TINT_CEILING = 15;
/** Above this a status colour is its own surface rather than a wash. */
export const TINT_SOLID = 70;

export const FILL_INK: readonly { fill: string; ink: string; min?: number }[] = [
  { fill: "--kin-blue-rgb", ink: "--kin-on-brand", min: 3 },
  { fill: "--kin-bubble-user", ink: "--kin-on-brand", min: 3 },
  { fill: "--kin-orange-rgb", ink: "--kin-on-status" },
  { fill: "--kin-green-rgb", ink: "--kin-on-status" },
  { fill: "--kin-red-rgb", ink: "--kin-on-status" },
  { fill: "--kin-agent-claude", ink: "--kin-on-status" },
  { fill: "--kin-agent-codex", ink: "--kin-on-status" },
  { fill: "--kin-agent-droid", ink: "--kin-on-brand" },
  { fill: "--kin-agent-workbuddy", ink: "--kin-on-brand" },
  { fill: "--kin-agent-trae", ink: "--kin-on-status" },
  { fill: "--kin-agent-doubao", ink: "--kin-on-status" },
  { fill: "--kin-agent-zcode", ink: "--kin-on-brand" },
];

/** The two foregrounds, spelled once so the test can check the table only uses them. */
export const ON_FILL_INKS = ["--kin-on-status", "--kin-on-brand"] as const;
