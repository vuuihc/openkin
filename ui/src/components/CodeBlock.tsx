import { useEffect, useMemo, useState } from "react";

type Highlighter = typeof import("./codeHighlight");

let highlighter: Promise<Highlighter> | null = null;

function loadHighlighter(): Promise<Highlighter> {
  if (!highlighter) highlighter = import("./codeHighlight");
  return highlighter;
}

export default function CodeBlock({ code, lang }: { code: string; lang?: string }) {
  const [loaded, setLoaded] = useState<Highlighter | null>(null);

  useEffect(() => {
    if (!lang || loaded) return;
    let live = true;
    void loadHighlighter().then((module) => {
      if (live) setLoaded(module);
    });
    return () => {
      live = false;
    };
  }, [lang, loaded]);

  const html = useMemo(() => (loaded ? loaded.highlight(code, lang) : null), [loaded, code, lang]);

  return (
    <pre className="kin-code overflow-x-auto rounded-lg bg-[var(--kin-fill)] border border-[var(--kin-hairline)] p-3 text-body font-mono text-kin-secondary">
      {lang ? (
        <div className="mb-1.5 text-micro font-semibold uppercase tracking-label text-kin-muted">
          {lang}
        </div>
      ) : null}
      {html ? (
        <code className="whitespace-pre" dangerouslySetInnerHTML={{ __html: html }} />
      ) : (
        <code className="whitespace-pre">{code}</code>
      )}
    </pre>
  );
}
