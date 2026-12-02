/**
 * KIN-MOBILE-002 R4d — the agents' identity marks, from `theme/tokens.ts`
 * (never a literal).
 *
 * One agent-family classification for every surface: the usage sheet's
 * per-agent row and the conversation's identity row both paint from here
 * (AGENTS.md §24).
 *
 * Matched case-insensitively, and a stored id may carry a suffix
 * (`claude-code`): the mark belongs to the agent family, so a prefix before a
 * hyphen still matches. An agent with no token takes the neutral blue; the dot
 * is decorative and the row's own name and amount carry the meaning.
 */

import type { Palette } from "./tokens";

export const IDENTITY_TOKENS: ReadonlyArray<readonly [string, keyof Palette]> = [
  ["claude", "agentClaude"],
  ["codex", "agentCodex"],
  ["droid", "agentDroid"],
  ["workbuddy", "agentWorkbuddy"],
  ["trae", "agentTrae"],
  ["doubao", "agentDoubao"],
  ["zcode", "agentZcode"],
];

export function agentColor(colors: Palette, agent: string): string {
  const name = agent.trim().toLowerCase();
  for (const [key, token] of IDENTITY_TOKENS) {
    if (name === key || name.startsWith(`${key}-`)) return colors[token];
  }
  return colors.blue;
}
