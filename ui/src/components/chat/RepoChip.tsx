import { useT } from "../../i18n/react";
import { repoLink } from "../../lib/repo";

export default function RepoChip({
  repo,
  className,
}: {
  repo?: string | null;
  className?: string;
}) {
  const tr = useT();
  const link = repoLink(repo);
  if (!link) {
    return null;
  }
  const { label, href } = link;
  const repoName = (repo ?? "").trim();

  const body = (
    <>
      <RepoIcon />
      <span className="truncate font-mono">{label}</span>
    </>
  );
  const classes = [
    "flex-none inline-flex items-center gap-1 rounded-lg border border-[var(--kin-hairline-strong)]",
    "bg-[var(--kin-fill)] px-1.5 py-0.5 text-caption text-kin-secondary min-w-0",
    "max-w-[min(40vw,16rem)]",
    href ? "hover:border-kin-blue/40 hover:text-kin-blue-ink" : "",
    className ?? "",
  ].join(" ");

  if (!href) {
    return (
      <span className={classes} title={tr("repo.recordedOn", { name: repoName })}>
        {body}
      </span>
    );
  }
  return (
    <a
      className={classes}
      href={href}
      target="_blank"
      rel="noreferrer noopener"
      title={tr("repo.openHint", { name: repoName })}
    >
      {body}
    </a>
  );
}

function RepoIcon() {
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="flex-none opacity-80"
      aria-hidden
    >
      <path d="M4 19V5a2 2 0 0 1 2-2h12v18H6a2 2 0 0 1-2-2Z" />
      <path d="M8 3v18" />
    </svg>
  );
}
