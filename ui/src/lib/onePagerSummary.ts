
const FOCUS_HEADING = /^##\s+(Current Focus|当前焦点)\s*$/;
const HEADING = /^##\s+/;
const AUTO_START = "<!-- kin:auto:start -->";

/** The focus section's text, whitespace collapsed to one line. */
export function onePagerFocus(markdown: string): string {
  const lines = markdown.split("\n");
  const start = lines.findIndex((line) => FOCUS_HEADING.test(line));
  if (start < 0) return "";
  const body: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    if (HEADING.test(lines[i]) || lines[i].startsWith(AUTO_START)) break;
    body.push(lines[i]);
  }
  return body.join(" ").replace(/\s+/g, " ").trim();
}

export function setOnePagerFocus(markdown: string, focus: string): string {
  const next = focus.replace(/\s+/g, " ").trim();
  const lines = markdown.split("\n");
  const start = lines.findIndex((line) => FOCUS_HEADING.test(line));

  if (start >= 0) {
    let end = lines.length;
    for (let i = start + 1; i < lines.length; i++) {
      if (HEADING.test(lines[i]) || lines[i].startsWith(AUTO_START)) {
        end = i;
        break;
      }
    }
    const head = lines.slice(0, start + 1);
    const tail = lines.slice(end);
    return [...head, ...(next ? [next, ""] : [""]), ...tail].join("\n");
  }

  if (!next) return markdown;

  const auto = lines.findIndex((line) => line.startsWith(AUTO_START));
  if (auto >= 0) {
    const before = lines.slice(0, auto);
    while (before.length > 0 && before[before.length - 1].trim() === "") before.pop();
    return [...before, "", "## Current Focus", next, "", ...lines.slice(auto)].join("\n");
  }

  return `${markdown.replace(/\s+$/, "")}\n\n## Current Focus\n${next}\n`;
}
