import type { LanguageFn } from "highlight.js";
import hljs from "highlight.js/lib/core";
import bash from "highlight.js/lib/languages/bash";
import c from "highlight.js/lib/languages/c";
import cpp from "highlight.js/lib/languages/cpp";
import csharp from "highlight.js/lib/languages/csharp";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import dockerfile from "highlight.js/lib/languages/dockerfile";
import go from "highlight.js/lib/languages/go";
import ini from "highlight.js/lib/languages/ini";
import java from "highlight.js/lib/languages/java";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import kotlin from "highlight.js/lib/languages/kotlin";
import makefile from "highlight.js/lib/languages/makefile";
import markdown from "highlight.js/lib/languages/markdown";
import php from "highlight.js/lib/languages/php";
import python from "highlight.js/lib/languages/python";
import ruby from "highlight.js/lib/languages/ruby";
import rust from "highlight.js/lib/languages/rust";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";

const GRAMMARS: Record<string, LanguageFn> = {
  bash,
  diff,
  // What a tool returned: the shapes a machine prints in.
  json,
  yaml,
  ini,
  xml,
  sql,
  // Files a repo is named after rather than written in.
  dockerfile,
  makefile,
  typescript,
  javascript,
  go,
  python,
  rust,
  java,
  c,
  cpp,
  csharp,
  ruby,
  php,
  kotlin,
  // Markup and prose: a chat quotes both.
  css,
  markdown,
};

for (const [name, grammar] of Object.entries(GRAMMARS)) {
  hljs.registerLanguage(name, grammar);
}

export const HIGHLIGHT_LANGUAGES: readonly string[] = Object.keys(GRAMMARS);

export function resolveLanguage(fence?: string): string | null {
  if (!fence) return null;
  const [word] = fence
    .trim()
    .toLowerCase()
    .split(/[\s{:]/);
  return word && hljs.getLanguage(word) ? word : null;
}

export function highlight(code: string, fence?: string): string | null {
  const language = resolveLanguage(fence);
  if (!language) return null;
  try {
    const { value } = hljs.highlight(code, { language, ignoreIllegals: true });
    return SPAN_ONLY.test(value) ? value : null;
  } catch {
    return null;
  }
}

const SPAN_ONLY = /^(?:[^<]|<\/?span(?: class="[^"]*")?>)*$/;
