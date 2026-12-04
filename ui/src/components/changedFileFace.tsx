import type { ChangedFileAction } from "../lib/changedFiles";

/** The i18n key for a file's action. Callers resolve it, so this stays pure. */
export function actionLabelKey(action: ChangedFileAction): string {
  switch (action) {
    case "write":
      return "workspace.changed.write";
    case "edit":
      return "workspace.changed.edit";
    case "delete":
      return "workspace.changed.delete";
    default:
      return "workspace.changed.other";
  }
}

export function actionDotClass(action: ChangedFileAction): string {
  switch (action) {
    case "write":
      return "bg-kin-green";
    case "edit":
      return "bg-kin-blue";
    case "delete":
      return "bg-kin-red";
    default:
      return "bg-kin-muted";
  }
}

/** Added / removed line counts. Counts the payload could not reconstruct are absent, not zero. */
export default function DeltaInline({
  additions,
  deletions,
}: {
  additions: number;
  deletions: number;
}) {
  if (additions === 0 && deletions === 0) {
    return <span className="text-kin-muted">±0</span>;
  }
  return (
    <span>
      {additions > 0 && <span className="text-kin-green-ink">+{additions}</span>}
      {additions > 0 && deletions > 0 && <span className="text-kin-muted"> </span>}
      {deletions > 0 && <span className="text-kin-red-ink">−{deletions}</span>}
    </span>
  );
}

export function FileSize({
  additions,
  deletions,
  label,
}: {
  additions?: number | null;
  deletions?: number | null;
  /** The translated "size unknown" text. */
  label: string;
}) {
  if (additions == null && deletions == null) {
    return <span className="text-kin-muted">{label}</span>;
  }
  const adds = additions ?? 0;
  const dels = deletions ?? 0;
  if (adds === 0 && dels === 0 && (additions == null || deletions == null)) {
    return <span className="text-kin-muted">{label}</span>;
  }
  return <DeltaInline additions={adds} deletions={dels} />;
}
