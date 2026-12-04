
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
