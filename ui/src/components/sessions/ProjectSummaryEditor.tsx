import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { ApiError, getOnePager, putOnePager, type OnePager } from "../../api/client";
import { onePagerFocus, setOnePagerFocus } from "../../lib/onePagerSummary";
import { useCoarsePointer } from "../../hooks/useMediaQuery";
import { useT } from "../../i18n/react";
import Sheet from "../mobile/Sheet";
import { SkeletonLine } from "../Skeleton";
import Button from "../ui/Button";
import Dialog from "../ui/Dialog";
import InlineAlert from "../ui/InlineAlert";
import TextArea from "../ui/TextArea";

type Base = { markdown: string; updatedAt: number };

function focusTextEnd(field: HTMLTextAreaElement) {
  field.focus();
  const end = field.value.length;
  try {
    field.setSelectionRange(end, end);
  } catch {
    // Some browsers refuse selection on a field they did not focus.
  }
}

export default function ProjectSummaryEditor({ open, projectId, offline, onClose }: {
  open: boolean;
  projectId: string | null;
  offline: boolean;
  onClose: () => void;
}) {
  const tr = useT();
  const coarse = useCoarsePointer();
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [base, setBase] = useState<Base>({ markdown: "", updatedAt: 0 });
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<OnePager | null>(null);
  const fieldRef = useRef<HTMLTextAreaElement | null>(null);
  const generation = useRef(0);

  const load = useCallback((id: string) => {
    const current = (generation.current += 1);
    setLoading(true);
    setLoaded(false);
    setLoadFailed(false);
    setConflict(null);
    setSaveError(null);
    getOnePager(id)
      .then((onePager) => {
        if (generation.current !== current) return;
        setBase({ markdown: onePager.markdown, updatedAt: onePager.updated_at });
        setDraft(onePagerFocus(onePager.markdown));
        setLoaded(true);
      })
      .catch((error: unknown) => {
        if (generation.current !== current) return;
        if (error instanceof ApiError && error.status === 404) {
          setBase({ markdown: "", updatedAt: 0 });
          setDraft("");
          setLoaded(true);
        } else if (!(error instanceof ApiError && error.status === 401)) {
          // A 401 is the account gate's to report; it is not a summary error.
          setLoadFailed(true);
        }
      })
      .finally(() => {
        if (generation.current === current) setLoading(false);
      });
  }, []);

  useEffect(() => {
    if (!open || !projectId) {
      generation.current += 1;
      return;
    }
    setDraft("");
    setBase({ markdown: "", updatedAt: 0 });
    load(projectId);
  }, [open, projectId, load]);

  useEffect(() => {
    const field = open && loaded ? fieldRef.current : null;
    if (!field) return;
    if (typeof requestAnimationFrame === "function") {
      const frame = requestAnimationFrame(() => focusTextEnd(field));
      return () => cancelAnimationFrame(frame);
    }
    focusTextEnd(field);
    return undefined;
  }, [open, loaded]);

  const save = async (body: string, from: Base) => {
    if (!projectId) return;
    const current = generation.current;
    setSaving(true);
    setSaveError(null);
    try {
      await putOnePager(projectId, setOnePagerFocus(from.markdown, body), from.updatedAt || undefined);
      if (generation.current === current) onClose();
    } catch (error) {
      if (generation.current !== current) return;
      if (error instanceof ApiError && error.status === 409) {
        try {
          const theirs = await getOnePager(projectId);
          if (generation.current === current) setConflict(theirs);
        } catch {
          if (generation.current === current) setSaveError(tr("projects.conflict"));
        }
      } else if (!(error instanceof ApiError && error.status === 401)) {
        // 401 belongs to the account gate.
        setSaveError(error instanceof Error && error.message ? error.message : tr("projects.saveFailed"));
      }
    } finally {
      if (generation.current === current) setSaving(false);
    }
  };

  const takeTheirs = () => {
    if (!conflict) return;
    setBase({ markdown: conflict.markdown, updatedAt: conflict.updated_at });
    setDraft(onePagerFocus(conflict.markdown));
    setConflict(null);
    setSaveError(null);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      if (loaded && !saving && !offline && !conflict) void save(draft, base);
    }
  };

  const label = tr("nav.editSummary");
  const conflictActions = conflict ? [
    { key: "keep", variant: "default" as const, disabled: saving, label: tr("projects.conflictKeepMine"), onClick: () => void save(draft, { markdown: conflict.markdown, updatedAt: conflict.updated_at }) },
    { key: "take", variant: "secondary" as const, disabled: false, label: tr("projects.conflictTakeTheirs"), onClick: takeTheirs },
    { key: "dismiss", variant: "quiet" as const, disabled: false, label: tr("projects.conflictDismiss"), onClick: () => setConflict(null) },
  ] : [];

  const footer = open ? (
    <div className="flex w-full items-center justify-end gap-2">
      <Button variant="secondary" className="min-h-11" onClick={onClose}>
        {tr("common.cancel")}
      </Button>
      {conflict ? null : (
        <Button variant="default" className="min-h-11" disabled={!loaded || saving || offline} onClick={() => void save(draft, base)}>
          {saving ? tr("projects.summarySaving") : tr("common.save")}
        </Button>
      )}
    </div>
  ) : undefined;

  const body = !open ? null : (
    <div className="space-y-3">
      {loadFailed ? (
        <InlineAlert>
          <p>{tr("projects.summaryLoadFailed")}</p>
          <Button variant="secondary" className="mt-2 text-strong" onClick={() => projectId && load(projectId)}>
            {tr("common.retry")}
          </Button>
        </InlineAlert>
      ) : !loaded ? (
        <div className="space-y-3 py-2" aria-busy={loading}><SkeletonLine /><SkeletonLine /></div>
      ) : (
        <>
          <TextArea
            ref={fieldRef}
            label={tr("projects.summaryTitle")}
            value={draft}
            rows={3}
            maxLength={300}
            placeholder={tr("projects.summaryPlaceholder")}
            disabled={offline || saving}
            status={saveError ? { type: "error", message: saveError } : undefined}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={onKeyDown}
          />
          {offline ? <p className="text-caption text-kin-muted">{tr("projects.summaryOffline")}</p> : null}
          {conflict ? (
            <InlineAlert>
              <p className="font-medium">{tr("projects.conflictTitle")}</p>
              <p className="mt-1 whitespace-pre-wrap text-strong">
                {conflict.one_pager_summary?.focus || onePagerFocus(conflict.markdown) || tr("projects.summaryEmpty")}
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                {conflictActions.map((act) => (
                  <Button key={act.key} variant={act.variant} disabled={act.disabled} className="text-strong" onClick={act.onClick}>
                    {act.label}
                  </Button>
                ))}
              </div>
            </InlineAlert>
          ) : null}
        </>
      )}
    </div>
  );

  return coarse ? (
    <Sheet open={open} onClose={onClose} title={label} anyWidth footer={footer} bodyClassName="pb-2">{body}</Sheet>
  ) : (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()} label={label} purpose="form" footer={footer}>{body}</Dialog>
  );
}
