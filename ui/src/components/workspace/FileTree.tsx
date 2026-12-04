import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import { type TaskWorkspaceEntry } from "../../api/client";
import { t } from "../../i18n";
import { useT } from "../../i18n/react";
import { isImeKeyEvent } from "../../lib/ime";
import { normalizeRelativePath } from "../../lib/paths";
import { IconChevron, IconFile, IconFolder } from "../icons";
import { workspaceErrorMessage } from "./workspacePreview";
import { listWorkspaceViewTree, workspaceTreeEntries, type WorkspaceView } from "./workspaceView";

type Props = {
  taskId: string;
  selectedPath: string | null;
  openPath?: string | null;
  /** Bumps each time the user re-opens a path, forcing re-expansion. */
  openNonce?: number;
  onSelect: (path: string) => void;
  view: WorkspaceView;
};

type DirState = {
  entries: TaskWorkspaceEntry[];
  loading: boolean;
  loaded: boolean;
  error: string | null;
  truncated: boolean;
};

const ROOT = ".";

export default function FileTree({
  taskId,
  selectedPath,
  openPath,
  openNonce,
  onSelect,
  view,
}: Props) {
  useT();
  const [dirs, setDirs] = useState<Record<string, DirState>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({ [ROOT]: true });
  const loadingRef = useRef<Set<string>>(new Set());
  const genRef = useRef(0);
  const treeRef = useRef<HTMLDivElement | null>(null);
  const [tabStop, setTabStop] = useState<string | null>(null);

  const setDirState = (dirPath: string, next: DirState | ((prev?: DirState) => DirState)) =>
    setDirs((prev) => ({
      ...prev,
      [dirPath]: typeof next === "function" ? next(prev[dirPath]) : next,
    }));

  const loadDir = useCallback(
    async (dirPath: string) => {
      if (loadingRef.current.has(dirPath)) return;
      loadingRef.current.add(dirPath);
      const gen = genRef.current;
      setDirState(dirPath, (prev) => ({
        entries: prev?.entries ?? [],
        loading: true,
        loaded: prev?.loaded ?? false,
        error: null,
        truncated: prev?.truncated ?? false,
      }));
      try {
        const res = await listWorkspaceViewTree(view, taskId, dirPath === ROOT ? undefined : dirPath);
        if (genRef.current !== gen) return;
        setDirState(dirPath, {
          entries: workspaceTreeEntries(res),
          loading: false,
          loaded: true,
          error: null,
          truncated: Boolean(res.truncated),
        });
      } catch (error) {
        if (genRef.current !== gen) return;
        setDirState(dirPath, (prev) => ({
          entries: prev?.entries ?? [],
          loading: false,
          loaded: false,
          error: workspaceErrorMessage(error, t("workspace.tree.loadFailed")),
          truncated: false,
        }));
      } finally {
        loadingRef.current.delete(dirPath);
      }
    },
    [taskId, view],
  );

  useEffect(() => {
    genRef.current += 1;
    loadingRef.current.clear();
    setDirs({});
    setExpanded({ [ROOT]: true });
    void loadDir(ROOT);
  }, [loadDir, taskId]);

  const expandToPath = useCallback(
    async (targetPath: string) => {
      const clean = normalizeRelativePath(targetPath);
      if (!clean || clean === ROOT) return;
      const segments = clean.split("/");
      let dir = ROOT;
      for (const segment of segments.slice(0, -1)) {
        dir = dir === ROOT ? segment : `${dir}/${segment}`;
        setExpanded((prev) => ({ ...prev, [dir]: true }));
        await loadDir(dir);
      }
    },
    [loadDir],
  );

  useEffect(() => {
    if (!openPath) return;
    void expandToPath(openPath);
  }, [expandToPath, openPath, openNonce]);

  const rowElements = useCallback(
    () =>
      Array.from(
        treeRef.current?.querySelectorAll<HTMLButtonElement>("[data-workspace-row]") ?? [],
      ),
    [],
  );

  useEffect(() => {
    const rows = rowElements();
    if (rows.length === 0) return;
    const paths = rows.map((row) => row.dataset.workspaceRow ?? "");
    if (tabStop && paths.includes(tabStop)) return;
    setTabStop(selectedPath && paths.includes(selectedPath) ? selectedPath : paths[0]);
  }, [dirs, expanded, selectedPath, tabStop, rowElements]);

  const onTreeKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || isImeKeyEvent(event.nativeEvent)) return;
    const rows = rowElements();
    const at = rows.indexOf(document.activeElement as HTMLButtonElement);
    if (at === -1) return;
    const targets: Record<string, number> = {
      ArrowDown: Math.min(at + 1, rows.length - 1),
      ArrowUp: Math.max(at - 1, 0),
      Home: 0,
      End: rows.length - 1,
    };
    const next = targets[event.key];
    if (next === undefined) return;
    // The tree scrolls in its own pane; the arrow keys move focus, not the page.
    event.preventDefault();
    rows[next]?.focus();
  };

  const rootState = dirs[ROOT];
  const rootEntries = useMemo(() => rootState?.entries ?? [], [rootState?.entries]);

  return (
    <div
      ref={treeRef}
      className="h-full min-h-0 overflow-auto kin-scroll px-2 py-2"
      onKeyDown={onTreeKeyDown}
    >
      {rootState?.loading && rootEntries.length === 0 && (
        <div className="px-2 py-1.5 text-body text-kin-muted">{t("workspace.tree.loading")}</div>
      )}
      {rootState?.error && (
        <div className="mx-2 my-1 rounded-lg border border-kin-red/25 bg-kin-red/10 px-2.5 py-2 text-body text-kin-red-ink">
          {rootState.error}
        </div>
      )}
      {renderEntries({
        entries: rootEntries,
        depth: 0,
        dirs,
        expanded,
        selectedPath,
        tabStop,
        onFocusRow: setTabStop,
        onSelect,
        onToggle: async (entry) => {
          const next = !expanded[entry.path];
          setExpanded((prev) => ({ ...prev, [entry.path]: next }));
          if (next && !dirs[entry.path]?.loaded) {
            await loadDir(entry.path);
          }
        },
      })}
      {rootState?.truncated && (
        <div className="px-2 py-2 text-caption text-kin-muted">
          {t("workspace.tree.truncatedRoot")}
        </div>
      )}
    </div>
  );
}

function renderEntries({
  entries,
  depth,
  dirs,
  expanded,
  selectedPath,
  tabStop,
  onFocusRow,
  onSelect,
  onToggle,
}: {
  entries: TaskWorkspaceEntry[];
  depth: number;
  dirs: Record<string, DirState>;
  expanded: Record<string, boolean>;
  selectedPath: string | null;
  tabStop: string | null;
  onFocusRow: (path: string) => void;
  onSelect: (path: string) => void;
  onToggle: (entry: TaskWorkspaceEntry) => Promise<void>;
}) {
  return entries.map((entry) => {
    const isDir = entry.type === "dir";
    const isExpanded = Boolean(expanded[entry.path]);
    const dirState = dirs[entry.path];
    const isSelected = selectedPath === entry.path;

    return (
      <div key={entry.path}>
        <button
          type="button"
          data-selected={isSelected || undefined}
          data-workspace-row={entry.path}
          tabIndex={tabStop === entry.path ? 0 : -1}
          onFocus={() => onFocusRow(entry.path)}
          onClick={() => {
            if (isDir) {
              void onToggle(entry);
            } else {
              onSelect(entry.path);
            }
          }}
          className={[
            "w-full flex items-center gap-1.5 rounded-md px-2 py-1.5 text-left text-body transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-kin-focus-ring",
            isSelected
              ? "bg-kin-blue/15 text-kin-text"
              : "text-kin-secondary hover:bg-[var(--kin-fill)] hover:text-kin-text",
          ].join(" ")}
          style={{ paddingLeft: 8 + depth * 14 }}
          title={entry.path}
        >
          {isDir ? (
            <IconChevron
              size={13}
              className={[
                "flex-none text-kin-muted transition-transform",
                isExpanded ? "rotate-90" : "",
              ].join(" ")}
            />
          ) : (
            <span className="w-[13px] flex-none" />
          )}
          {isDir ? (
            <IconFolder size={14} className="flex-none text-kin-secondary" />
          ) : (
            <IconFile size={13} className="flex-none text-kin-muted" />
          )}
          <span className="truncate">{entry.name}</span>
        </button>

        {isDir && isExpanded && (
          <div>
            {dirState?.loading && (
              <DirNote depth={depth}>{t("workspace.tree.loadingMore")}</DirNote>
            )}
            {dirState?.error && (
              <DirNote depth={depth} tone="error">
                {dirState.error}
              </DirNote>
            )}
            {dirState?.entries &&
              renderEntries({
                entries: dirState.entries,
                depth: depth + 1,
                dirs,
                expanded,
                selectedPath,
                tabStop,
                onFocusRow,
                onSelect,
                onToggle,
              })}
            {dirState?.truncated && (
              <DirNote depth={depth}>{t("workspace.tree.truncated")}</DirNote>
            )}
          </div>
        )}
      </div>
    );
  });
}

function DirNote({
  depth,
  tone = "muted",
  children,
}: {
  depth: number;
  tone?: "muted" | "error";
  children: string;
}) {
  return (
    <div
      className={`px-2 py-1 text-caption ${tone === "error" ? "text-kin-red-ink" : "text-kin-muted"}`}
      style={{ paddingLeft: 36 + depth * 14 }}
    >
      {children}
    </div>
  );
}
