export type TypeRole = {
  role: string;
  px: number;
  /** 400 regular · 500 medium · 600 semibold · 700 bold */
  weight: 400 | 500 | 600 | 700;
  /** Ink token name; the class is `text-kin-<ink>`. */
  ink: "text" | "secondary" | "muted";
  absorbed: string[];
};

export const TYPE_ROLES: TypeRole[] = [
  { role: "micro", px: 11, weight: 600, ink: "muted", absorbed: ["8px", "9px", "10px"] },
  {
    role: "caption",
    px: 12,
    weight: 400,
    ink: "secondary",
    absorbed: ["10.5px", "11px", "11.5px"],
  },
  {
    role: "body",
    px: 13,
    weight: 400,
    ink: "text",
    absorbed: ["xs", "12px", "12.5px"],
  },
  {
    role: "strong",
    px: 14,
    weight: 500,
    ink: "text",
    absorbed: ["13px", "13.5px", "14px", "sm"],
  },
  { role: "subtitle", px: 16, weight: 600, ink: "text", absorbed: ["14.5px", "15px", "16px"] },
  { role: "title", px: 18, weight: 600, ink: "text", absorbed: ["17px", "lg"] },
  {
    role: "hero",
    px: 24,
    weight: 700,
    ink: "text",
    absorbed: ["xl", "2xl", "22px", "28px", "32px"],
  },
  { role: "display", px: 28, weight: 600, ink: "text", absorbed: [] },
];

/** What `tailwind.config.ts` assigns to `theme.lineHeight`, less the 4px ruler. */
export const LEADING = {
  /** A row, a label, a control — text that sits in a line box of its own. */
  ui: "1.375",
  /** Running text: a paragraph follows its font size, not the ruler. */
  prose: "1.625",
  /** One line that must not grow: footer labels, badges. */
  flush: "1",
} as const;

export const FONT_SIZE: Record<string, [string, { lineHeight: string }]> = Object.fromEntries(
  TYPE_ROLES.map((r) => [r.role, [`${r.px}px`, { lineHeight: LEADING.ui }]]),
);

/** Weight number → the Tailwind class the test checks it against. */
export const WEIGHT_CLASS: Record<number, string> = {
  400: "font-normal",
  500: "font-medium",
  600: "font-semibold",
  700: "font-bold",
};

export const ROLE_PREVIEW: Record<string, string> = {
  micro: "text-micro font-semibold text-kin-muted",
  caption: "text-caption font-normal text-kin-secondary",
  body: "text-body font-normal text-kin-text",
  strong: "text-strong font-medium text-kin-text",
  subtitle: "text-subtitle font-semibold text-kin-text",
  title: "text-title font-semibold text-kin-text",
  hero: "text-hero font-bold text-kin-text",
  display: "text-display font-semibold text-kin-text",
};
