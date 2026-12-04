import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { ApiError, patchProject, type Project } from "../../api/client";
import { useCoarsePointer } from "../../hooks/useMediaQuery";
import { useSlowHint } from "../../hooks/useSlowHint";
import { useT } from "../../i18n/react";
import type { Machine } from "../../lib/devices";
import {
  appendProjectRoot,
  makeProjectRootDefault,
  middleEllipsis,
  normalizeProjectRoots,
  removeProjectRoot,
} from "../../lib/projectRoots";
import MachinePicker from "../chat/MachinePicker";
import CwdPicker from "../chat/CwdPicker";
import Sheet, { useSheetLayer } from "../mobile/Sheet";
import Button from "../ui/Button";

type Props = {
  open: boolean;
  /** The local project record behind the row, or null when it has none. */
  project: Project | null;
  offline: boolean;
  machines: Machine[];
  machinesLoading: boolean;
  /** The list installs the daemon's answer, so the row redraws immediately. */
  onProjectChange: (project: Project) => void;
  onClose: () => void;
};

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

export default function ProjectRootsEditor({ open, project, offline, machines, machinesLoading, onProjectChange, onClose }: Props) {
  const tr = useT();
  const coarse = useCoarsePointer();
  const projectId = project?.id ?? null;
  const savedRoots = normalizeProjectRoots(project?.roots);

  const [draft, setDraft] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const slow = useSlowHint(saving);
  const [error, setError] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [gone, setGone] = useState(false);
  const [pendingRemove, setPendingRemove] = useState<string | null>(null);
  const [duplicate, setDuplicate] = useState(false);
  const [adding, setAdding] = useState(false);
  const [addDevice, setAddDevice] = useState("");

  const saveRef = useRef<HTMLButtonElement | null>(null);
  const addRef = useRef<HTMLButtonElement | null>(null);
  const cancelRemoveRef = useRef<HTMLButtonElement | null>(null);
  const removeRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  /** The project this editor was opened for; a save answers only for it. */
  const openFor = useRef<string | null>(null);
  /** Newer save or a close wins over an older answer. */
  const saveGen = useRef(0);
  const savedRef = useRef(savedRoots);
  useEffect(() => {
    savedRef.current = normalizeProjectRoots(project?.roots);
  }, [project]);

  useSheetLayer(pendingRemove !== null, () => setPendingRemove(null));

  const dirty = open && !sameList(draft, savedRoots);
  const lastFolder = draft.length === 1;
  const locked = offline || forbidden || gone;

  const focusLater = useCallback((target: () => HTMLElement | null) => {
    const run = () => target()?.focus();
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
    else run();
  }, []);
  const focusSave = useCallback(() => focusLater(() => saveRef.current), [focusLater]);

  useEffect(() => {
    saveGen.current += 1;
    openFor.current = null;
    setSaving(false);
    setError(null);
    setForbidden(false);
    setGone(false);
    setPendingRemove(null);
    setDuplicate(false);
    setAdding(false);
    if (!open || !projectId) {
      setDraft([]);
      return;
    }
    openFor.current = projectId;
    setDraft(savedRef.current);
    setAddDevice("");
  }, [open, projectId]);

  useEffect(() => {
    if (pendingRemove !== null) focusLater(() => cancelRemoveRef.current);
  }, [pendingRemove, focusLater]);

  const requestClose = useCallback(() => {
    if (saving) return;
    if (
      dirty &&
      !(typeof window.confirm === "function" ? window.confirm(tr("projects.rootsUnsaved")) : true)
    ) {
      focusSave();
      return;
    }
    onClose();
  }, [dirty, focusSave, onClose, saving, tr]);

  const save = useCallback(async () => {
    const projectId = openFor.current;
    if (!open || !project || saving || locked) return;
    if (!projectId || projectId !== project.id) return;
    const gen = ++saveGen.current;
    const roots = [...draft];
    setSaving(true);
    setError(null);
    try {
      const updated = await patchProject(projectId, { roots });
      if (gen !== saveGen.current || openFor.current !== projectId || updated.id !== projectId) return;
      onProjectChange(updated);
      openFor.current = null;
      onClose();
    } catch (e) {
      if (gen !== saveGen.current) return;
      if (e instanceof ApiError && (e.status === 403 || e.status === 404)) {
        if (e.status === 403) setForbidden(true);
        else setGone(true);
        setError(tr(e.status === 403 ? "projects.rootsForbidden" : "projects.notFound"));
      } else {
        setError(e instanceof Error && e.message ? e.message : tr("projects.rootsSaveFailed"));
      }
      focusSave();
    } finally {
      if (gen === saveGen.current) setSaving(false);
    }
  }, [draft, focusSave, locked, onClose, onProjectChange, open, project, saving, tr]);

  const finishRemove = (root: string, commit: boolean) => {
    if (commit) setDraft((current) => removeProjectRoot(current, root));
    setPendingRemove(null);
    setDuplicate(false);
    focusLater(() => (commit ? addRef.current : (removeRefs.current[root] ?? null)));
  };

  const addPath = (candidate: string) => {
    const result = appendProjectRoot(draft, candidate);
    if (result.duplicate) return setDuplicate(true);
    if (sameList(result.roots, draft)) return;
    setDraft(result.roots);
    setDuplicate(false);
    setAdding(false);
    focusLater(() => addRef.current);
  };

  const onEditorKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!((event.metaKey || event.ctrlKey) && event.key === "Enter")) return;
    event.preventDefault();
    event.stopPropagation();
    if (!saving && !locked) void save();
  };

  const suggestions =
    machines.find((candidate) => (candidate.isSelf ? "" : candidate.id) === addDevice)?.roots ?? [];
  const saveLabel = saving
    ? tr(slow ? "projects.rootsStillSaving" : "projects.rootsSaving")
    : tr("projects.rootsSave");

  const footer = (
    <div className="flex items-center justify-end gap-2" onKeyDown={onEditorKeyDown}>
      <Button variant="quiet" onClick={requestClose} disabled={saving}>{tr("common.cancel")}</Button>
      <Button ref={saveRef} variant="default" disabled={saving || locked} aria-keyshortcuts="Meta+Enter Control+Enter" onClick={() => void save()} className="min-w-24">
        {saveLabel}
      </Button>
    </div>
  );

  const editorBody = (
    <div onKeyDown={onEditorKeyDown}>
      <p className="px-1 pt-1 text-caption leading-prose text-kin-muted">{tr("projects.rootsEditorHelp")}</p>
      {offline && <output className="block px-1 pt-1 text-caption text-kin-orange-ink">{tr("projects.rootsOffline")}</output>}

      {/* Always mounted, so the reason is announced when it changes rather
          than appearing in a region the reader never had. */}
      <div
        aria-live="assertive"
        aria-atomic="true"
        className={error ? "mx-1 mt-2 rounded-md border-l-2 border-kin-red/40 bg-kin-red/10 px-3 py-2 text-body text-kin-red-ink" : ""}
      >
        {error && (
          <>
            <p>{error}</p>
            {!forbidden && !gone && (
              <Button variant="secondary" className="mt-2 text-strong" disabled={saving || offline} onClick={() => void save()}>
                {tr("common.retry")}
              </Button>
            )}
          </>
        )}
      </div>

      {draft.length === 0 ? (
        <p className="px-1 pt-2 text-body text-kin-secondary">{tr("projects.rootsEmpty")}</p>
      ) : (
        <ul className="mt-1 divide-y divide-[var(--kin-hairline)]">
          {draft.map((root, index) => (
            <li key={root} className="py-1.5">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="min-w-0 flex-initial truncate font-mono text-body leading-ui text-kin-text" title={root}>
                  {middleEllipsis(root)}
                </span>
                {index === 0 && (
                  <span className="flex-none rounded-full border border-kin-hairline px-2 py-0.5 text-caption text-kin-secondary">
                    {tr("projects.rootsDefault")}
                  </span>
                )}
                <div className="flex flex-none items-center gap-1">
                  {index !== 0 && (
                    <Button
                      variant="quiet"
                      disabled={saving || locked}
                      onClick={() => {
                        setDraft((current) => makeProjectRootDefault(current, root));
                        setDuplicate(false);
                      }}
                      className="text-caption"
                    >
                      {tr("projects.rootsSetDefault")}
                    </Button>
                  )}
                  <Button
                    ref={(element) => { removeRefs.current[root] = element; }}
                    variant="quiet-danger"
                    disabled={saving || locked}
                    onClick={() => setPendingRemove(root)}
                    className="text-caption"
                  >
                    {tr("projects.rootsRemove")}
                  </Button>
                </div>
              </div>

              {pendingRemove === root && (
                <div
                  role="group"
                  aria-label={tr("projects.rootsRemoveTitle", { path: root })}
                  data-sheet-layer=""
                  onKeyDown={(event) => {
                    if (event.key !== "Escape") return;
                    event.preventDefault();
                    event.stopPropagation();
                    finishRemove(root, false);
                  }}
                  className="mt-1 rounded-md border-l-2 border-kin-red/40 bg-kin-red/10 px-3 py-2"
                >
                  <p className="text-body leading-prose text-kin-red-ink">{tr("projects.rootsRemoveConfirm")}</p>
                  {lastFolder && <p className="mt-1 text-caption leading-prose text-kin-red-ink">{tr("projects.rootsRemoveLast")}</p>}
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <Button ref={cancelRemoveRef} variant="secondary" className="text-strong" onClick={() => finishRemove(root, false)}>
                      {tr("common.cancel")}
                    </Button>
                    <Button variant="quiet-danger" disabled={saving || locked || lastFolder} onClick={() => finishRemove(root, true)} className="text-strong">
                      {tr("projects.rootsRemove")}
                    </Button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {!adding ? (
        <div className="px-1 pt-2">
          <Button ref={addRef} variant="secondary" disabled={saving || locked} onClick={() => { setAdding(true); setDuplicate(false); setAddDevice(""); }}>
            ＋ {tr("projects.rootsAdd")}
          </Button>
        </div>
      ) : (
        <div className="mt-2 rounded-lg bg-[var(--kin-fill)] px-2 py-2">
          <div className="flex flex-wrap items-center gap-2">
            <MachinePicker machines={machines} value={addDevice === "" ? null : addDevice} loading={machinesLoading} disabled={saving} onChange={(id) => setAddDevice(id ?? "")} />
            <CwdPicker cwd="" compact device={addDevice || undefined} suggestions={suggestions} onChange={addPath} />
          </div>
          <div className="mt-1 flex items-center justify-between gap-2">
            <output className="text-caption text-kin-orange-ink">{duplicate ? tr("projects.rootsAddDuplicate") : ""}</output>
            <Button variant="quiet" onClick={() => { setAdding(false); setDuplicate(false); focusLater(() => addRef.current); }} className="text-caption">
              {tr("common.close")}
            </Button>
          </div>
        </div>
      )}
    </div>
  );

  const isOpen = open && project !== null;
  return (
    <Sheet open={isOpen} onClose={requestClose} title={tr("projects.rootsTitle")} anyWidth={coarse} dialog={!coarse} footer={isOpen ? footer : undefined} bodyClassName="pb-2">
      {isOpen ? editorBody : null}
    </Sheet>
  );
}
