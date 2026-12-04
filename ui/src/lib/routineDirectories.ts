import type { SheetOption } from "../components/ui/SheetSelect";

export function directoryLabel(cwd: string): string {
  const trimmed = cwd.trim();
  if (!trimmed) return "";
  const path = trimmed.replace(/\/+$/, "");
  if (!path) return "/";
  const parts = path.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

/** The last `depth` segments of a path, without its leading slash. */
function trailingSegments(cwd: string, depth: number): string {
  const path = cwd.trim().replace(/\/+$/, "");
  if (!path) return "/";
  const parts = path.split("/").filter(Boolean);
  if (parts.length === 0) return "/";
  return parts.slice(Math.max(0, parts.length - depth)).join("/");
}

export function directoryOptions(cwds: string[]): SheetOption[] {
  const unique = [...new Set(cwds.map((cwd) => cwd.trim()).filter(Boolean))];
  const labels = unique.map((cwd) => ({ cwd, label: directoryLabel(cwd) }));
  const count = new Map<string, number>();
  for (const { label } of labels) count.set(label, (count.get(label) ?? 0) + 1);
  const options = labels.map(({ cwd, label }) => {
    if ((count.get(label) ?? 0) < 2) return { id: cwd, label };
    const segments = cwd.trim().replace(/\/+$/, "").split("/").filter(Boolean).length;
    let depth = 1;
    while (depth < segments) {
      const suffix = trailingSegments(cwd, depth);
      const collides = unique.some(
        (other) => other !== cwd && trailingSegments(other, depth) === suffix,
      );
      if (!collides) break;
      depth += 1;
    }
    return { id: cwd, label: trailingSegments(cwd, depth) };
  });
  options.sort((a, b) => {
    if (a.label !== b.label) return a.label < b.label ? -1 : 1;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  return options;
}
