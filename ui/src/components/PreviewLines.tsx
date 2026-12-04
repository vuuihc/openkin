import type { PreviewLine } from "../lib/diffPreview";

export default function PreviewLines({
  lines,
  className = "",
}: {
  lines: PreviewLine[];
  className?: string;
}) {
  if (lines.length === 0) return null;
  return (
    <div
      className={[
        "rounded-lg overflow-hidden border border-[var(--kin-hairline)] font-mono text-caption leading-prose",
        className,
      ].join(" ")}
    >
      {lines.map((line, index) => (
        <div
          key={index}
          className={
            line.type === "add"
              ? "px-2.5 py-0.5 bg-kin-green/10 text-kin-green-ink"
              : line.type === "del"
                ? "px-2.5 py-0.5 bg-kin-red/10 text-kin-red-ink"
                : "px-2.5 py-0.5 text-kin-secondary"
          }
        >
          {line.type === "add" ? "+ " : line.type === "del" ? "- " : "  "}
          <span className="whitespace-pre-wrap break-all">{line.text}</span>
        </div>
      ))}
    </div>
  );
}
