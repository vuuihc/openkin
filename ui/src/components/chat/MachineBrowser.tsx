import { useCallback, useEffect, useState, type RefObject } from "react";
import {
  ApiError,
  machineDirs,
  machineRepoBranches,
  prepareMachineRepo,
  type MachineRepoBranches,
} from "../../api/client";
import { useMinWidth } from "../../hooks/useMinWidth";
import { useT } from "../../i18n/react";
import {
  emptyFolderNotice,
  folderPickable,
  repoAnswerFor,
  rootRowsVisible,
} from "../../lib/devices";
import { shortPath } from "../../lib/paths";
import Sheet from "../mobile/Sheet";
import Button from "../ui/Button";
import Popover from "../ui/Popover";
import SearchSelect from "../ui/SearchSelect";

type Tab = "folders" | "repo";

type Props = {
  /** Controlled by the row that owns the browser, so focus can return to it. */
  open: boolean;
  device?: string;
  /** Where to start, when the form already has a directory. */
  initialPath?: string;
  anchorRef: RefObject<HTMLElement | null>;
  /** Called with a directory that is known to exist on that machine. */
  onPick: (path: string) => void;
  onClose: () => void;
  /** Offered as the way out for someone who already knows the path. */
  onTypePath?: () => void;
};

export default function MachineBrowser({ open, device, initialPath, anchorRef, onPick, onClose, onTypePath }: Props) {
  const tr = useT();
  const wide = useMinWidth(768);
  const body = open ? <BrowserBody device={device} initialPath={initialPath} onPick={onPick} onTypePath={onTypePath} /> : null;
  return wide ? (
    <Popover
      open={open}
      onOpenChange={(next) => !next && onClose()}
      triggerRef={anchorRef}
      label={tr("browse.title")}
      placement="above"
      align="left"
      width={420}
      maxHeight={440}
      padded={false}
      className="flex h-[min(70vh,440px)] flex-col"
    >
      {body}
    </Popover>
  ) : (
    <Sheet open={open} onClose={onClose} title={tr("browse.title")}>{body}</Sheet>
  );
}

function BrowserBody({ device, initialPath, onPick, onTypePath }: {
  device?: string; initialPath?: string; onPick: (path: string) => void; onTypePath?: () => void;
}) {
  const tr = useT();
  const [tab, setTab] = useState<Tab>("folders");
  return (
    <div className="flex min-h-0 flex-1 flex-col sm:max-h-[70vh]">
      <div className="flex-none flex items-center gap-1 border-b border-[var(--kin-hairline)] px-2 pt-2">
        {(["folders", "repo"] as const).map((id) => (
          <Button
            key={id}
            variant="quiet"
            onClick={() => setTab(id)}
            aria-current={tab === id}
            className={`rounded-t-lg px-3 py-1.5 text-body font-medium transition-colors border-b-2 ${
              tab === id ? "text-kin-blue-ink! border-kin-blue" : "text-kin-muted! border-transparent hover:text-kin-secondary!"
            }`}
          >
            {tr(id === "folders" ? "browse.folders" : "browse.repo")}
          </Button>
        ))}
      </div>
      {tab === "folders" ? <FolderTab device={device} initialPath={initialPath} onPick={onPick} /> : <RepoTab device={device} onPick={onPick} />}
      {onTypePath && (
        <div className="flex-none border-t border-[var(--kin-hairline)] px-3 py-2">
          <Button variant="quiet" onClick={onTypePath} className="px-1 text-caption font-medium text-kin-blue-ink!">
            {tr("browse.typePath")}
          </Button>
        </div>
      )}
    </div>
  );
}

/** Where the browser is, and what is inside it. */
function FolderTab({ device, initialPath, onPick }: { device?: string; initialPath?: string; onPick: (path: string) => void }) {
  const tr = useT();
  const [path, setPath] = useState(initialPath ?? "");
  const [roots, setRoots] = useState<string[]>([]);
  const [parent, setParent] = useState("");
  const [entries, setEntries] = useState<string[]>([]);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async (next: string) => {
    setLoading(true);
    setError("");
    try {
      const answer = await machineDirs(device, next);
      setPath(answer.path ?? next);
      setRoots(answer.roots ?? []);
      setParent(answer.parent ?? "");
      setEntries(answer.entries ?? []);
      setTruncated(Boolean(answer.truncated));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : tr("browse.loadFailed"));
      setEntries([]);
      setParent("");
    } finally {
      setLoading(false);
    }
  }, [device, tr]);

  useEffect(() => {
    let live = true;
    void machineDirs(device, "").then((answer) => live && setRoots(answer.roots ?? []), () => {});
    return () => { live = false; };
  }, [device]);

  useEffect(() => { void load(initialPath ?? ""); }, [load, initialPath]);

  return (
    <>
      <div className="flex-none border-b border-[var(--kin-hairline)] px-3 py-2">
        <div className="truncate font-mono text-caption text-kin-secondary" title={path || undefined}>
          {path ? shortPath(path, 64) : tr("browse.roots")}
        </div>
      </div>
      <ul className="flex-1 min-h-0 overflow-y-auto py-1">
        {loading ? <li className="px-3 py-2 text-body text-kin-muted">{tr("browse.loading")}</li> : (
          <>
            {error && (
              <li className="px-3 py-2 text-body text-kin-orange-ink">
                <div>{tr("browse.loadFailed")}</div>
                <div className="mt-0.5 text-caption text-kin-muted">{error}</div>
              </li>
            )}
            {rootRowsVisible({ path, roots, failed: Boolean(error) }) && roots.map((root) => (
              <li key={`root:${root}`}><Row label={shortPath(root, 40)} hint={tr("browse.roots")} current={!error && root === path} onClick={() => void load(root)} /></li>
            ))}
            {!error && parent && <li><Row label={tr("browse.parent")} hint={tr("browse.up")} onClick={() => void load(parent)} /></li>}
            {!error && entries.map((name) => <li key={name}><Row label={name} folder onClick={() => void load(path ? `${path}/${name}` : name)} /></li>)}
            {emptyFolderNotice({ path, roots, entries, failed: Boolean(error) }) && <li className="px-3 py-2 text-body text-kin-muted">{tr("browse.empty")}</li>}
            {!error && truncated && <li className="px-3 py-2 text-caption text-kin-muted">{tr("browse.truncated", { count: String(entries.length) })}</li>}
          </>
        )}
      </ul>
      <div className="flex-none border-t border-[var(--kin-hairline)] px-3 py-2">
        <Button disabled={!folderPickable({ path, loading, failed: Boolean(error) })} onClick={() => onPick(path)} className="w-full">
          {tr("browse.use")}
        </Button>
      </div>
    </>
  );
}

/** Name a repository, and let the machine fetch it. */
function RepoTab({ device, onPick }: { device?: string; onPick: (path: string) => void }) {
  const tr = useT();
  const [repo, setRepo] = useState("");
  const [looked, setLooked] = useState<{ named: string; found: MachineRepoBranches } | null>(null);
  const [branch, setBranch] = useState("");
  const [finding, setFinding] = useState(false);
  const [fetching, setFetching] = useState(false);
  const [error, setError] = useState("");

  const named = repo.trim();
  const busy = finding || fetching;
  const found = repoAnswerFor(looked, named);
  const errMessage = (e: unknown) => (e instanceof ApiError ? e.message : tr("browse.fetchFailed"));

  async function find() {
    if (!named || busy) return;
    setFinding(true);
    setError("");
    setLooked(null);
    setBranch("");
    try {
      const answer = await machineRepoBranches(device, named);
      setLooked({ named, found: answer });
      setBranch(answer.default_branch ?? answer.branches?.[0] ?? "");
    } catch (e) {
      setError(errMessage(e));
    } finally {
      setFinding(false);
    }
  }

  async function fetchIt() {
    if (busy || !named) return;
    setFetching(true);
    setError("");
    try {
      const prepared = await prepareMachineRepo(device, found?.clone_url ?? named, found ? branch : undefined);
      onPick(prepared.path);
    } catch (e) {
      setError(errMessage(e));
    } finally {
      setFetching(false);
    }
  }

  return (
    <>
      <div className="flex-1 min-h-0 overflow-y-auto px-3 py-3 flex flex-col gap-3">
        <div className="flex flex-col gap-1.5">
          <label className="text-caption text-kin-muted" htmlFor="kin-repo-name">{tr("browse.repoHint")}</label>
          <div className="flex items-center gap-2">
            <input
              id="kin-repo-name"
              value={repo}
              onChange={(e) => setRepo(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void find(); } }}
              placeholder={tr("browse.repoPlaceholder")}
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              className="flex-1 min-w-0 rounded-md border border-[var(--kin-hairline-strong)] bg-[var(--kin-fill)] px-2 py-1.5 text-body font-mono text-kin-text outline-none focus:border-kin-blue/50"
            />
            <Button variant="quiet" disabled={!named} onClick={() => void find()} className="flex-none px-2 text-body font-medium text-kin-blue-ink!">
              {tr(finding ? "browse.finding" : "browse.findBranches")}
            </Button>
          </div>
        </div>

        {found && (
          <div className="flex flex-col gap-1.5">
            <span className="text-caption text-kin-muted">{tr("browse.branch")}</span>
            {(found.branches ?? []).length === 0 ? (
              <span className="text-body text-kin-muted">{tr("browse.noBranches")}</span>
            ) : (
              <SearchSelect
                variant="field"
                searchable
                label={tr("browse.branch")}
                value={branch}
                options={(found.branches ?? []).map((name) => ({
                  id: name,
                  label: name === found.default_branch ? tr("browse.defaultBranch", { name }) : name,
                }))}
                onChange={setBranch}
              />
            )}
            {found.truncated && <span className="text-caption text-kin-muted">{tr("browse.truncated", { count: String((found.branches ?? []).length) })}</span>}
          </div>
        )}
        {error && <div className="text-body text-kin-orange-ink">{error}</div>}
      </div>

      <div className="flex-none border-t border-[var(--kin-hairline)] px-3 py-2">
        <Button disabled={!named} onClick={() => void fetchIt()} className="w-full">{tr(fetching ? "browse.fetching" : "browse.fetch")}</Button>
      </div>
    </>
  );
}

function Row({ label, hint, folder, current, onClick }: {
  label: string; hint?: string; folder?: boolean; current?: boolean; onClick: () => void;
}) {
  return (
    <Button
      variant="quiet"
      onClick={onClick}
      aria-label={hint ? `${label}, ${hint}` : label}
      aria-current={current ? "true" : undefined}
      className={`w-full justify-start rounded-sm px-3 py-2 text-left font-normal transition-colors [&>span]:w-full [&>span>span]:w-full ${current ? "bg-kin-blue/15! hover:bg-kin-blue/15! text-kin-blue-ink!" : "hover:bg-[var(--kin-fill)]"}`}
    >
      <span className="flex w-full min-w-0 items-center gap-2">
        {folder && <FolderIcon />}
        <span className={`min-w-0 flex-1 truncate font-mono text-body ${current ? "text-kin-blue-ink" : "text-kin-secondary"}`}>{label}</span>
        {hint && <span className="flex-none text-caption text-kin-muted">{hint}</span>}
      </span>
    </Button>
  );
}

function FolderIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" className="flex-none opacity-60" aria-hidden>
      <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" />
    </svg>
  );
}
