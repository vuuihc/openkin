import { useEffect, useMemo, useState, type ReactNode } from "react";
import { fetchFileBytes, formatBytes } from "../../api/client";
import { useT } from "../../i18n/react";
import Button from "../ui/Button";
import OpenInMenu from "./OpenInMenu";
import { buildPreviewDocument, previewDocumentIsEmpty } from "./htmlPreview";
import {
  TABLE_MAX_COLUMNS,
  TABLE_MAX_ROWS,
  parseDelimited,
  fileBaseName,
  tableDelimiter,
  workspaceErrorMessage,
  type ParsedTable,
} from "./workspacePreview";

/** Saves bytes the viewer already fetched, under the file's own name. */
function saveBytes(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = fileBaseName(name);
  // Firefox only follows a click on an anchor that is in the document.
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export function DownloadButton({
  name,
  downloadURL,
  className = "",
}: {
  name: string;
  downloadURL: string;
  /** Extra classes for a caller that owns a touch floor (the media pane). */
  className?: string;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const download = async () => {
    setBusy(true);
    setError(null);
    try {
      saveBytes(await fetchFileBytes(downloadURL), name);
    } catch (err) {
      setError(workspaceErrorMessage(err, t("workspace.viewer.downloadFailed")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col items-start gap-1">
      <Button
        variant="secondary"
        onClick={() => void download()}
        disabled={busy}
        className={`flex-none px-2 py-1 text-caption ${className}`.trim()}
      >
        {busy ? t("workspace.viewer.downloading") : t("workspace.viewer.download")}
      </Button>
      {error && (
        <div role="alert" className="text-caption text-kin-muted max-w-md">
          {error}
        </div>
      )}
    </div>
  );
}

type ImageState =
  { status: "loading" } | { status: "ready"; url: string } | { status: "failed"; message: string };

export function ImagePreview({
  name,
  previewURL,
  downloadURL,
}: {
  name: string;
  previewURL: string;
  downloadURL: string;
}) {
  const t = useT();
  const [state, setState] = useState<ImageState>({ status: "loading" });

  useEffect(() => {
    let live = true;
    let objectURL: string | null = null;
    setState({ status: "loading" });
    fetchFileBytes(previewURL)
      .then((blob) => {
        if (!live) return;
        objectURL = URL.createObjectURL(blob);
        setState({ status: "ready", url: objectURL });
      })
      .catch((err: unknown) => {
        if (live) {
          setState({
            status: "failed",
            message: workspaceErrorMessage(err, t("workspace.viewer.imageFailed")),
          });
        }
      });
    return () => {
      live = false;
      if (objectURL) URL.revokeObjectURL(objectURL);
    };
  }, [previewURL, t]);

  if (state.status === "loading") {
    return (
      <div
        role="status"
        className="flex-1 flex items-center justify-center text-strong text-kin-muted"
      >
        {t("workspace.viewer.loading")}
      </div>
    );
  }
  if (state.status === "failed") {
    return (
      <DownloadPreview name={name} downloadURL={downloadURL} message={state.message} announce />
    );
  }
  return (
    <div className="flex-1 min-h-0 overflow-auto flex items-center justify-center p-4 bg-[var(--kin-bg)]">
      <img
        src={state.url}
        alt={name}
        // The bytes arrived, but they are not an image this browser can decode.
        onError={() => setState({ status: "failed", message: t("workspace.viewer.imageFailed") })}
        className="max-w-full max-h-full object-contain rounded-md shadow-e1"
      />
    </div>
  );
}

export function DownloadPreview({
  name,
  downloadURL,
  message,
  announce = false,
  openIn,
}: {
  name: string;
  downloadURL: string;
  message: string;
  /** The message is the answer to something that just failed, so say it. */
  announce?: boolean;
  openIn?: { root: string; relativePath: string | null };
}) {
  return (
    <div className="flex-1 min-h-0 flex flex-col items-center justify-center gap-2 px-6 text-center">
      <div className="text-strong font-medium text-kin-text break-all">{name}</div>
      <div role={announce ? "alert" : undefined} className="text-caption text-kin-muted max-w-md">
        {message}
      </div>
      {/*
        Top-aligned, not centred: the download column grows downward when its
        alert appears, and centring would move "Open in…" up with it. The menu
        keeps its word here — this pane has room, and the compact viewers that
        hide it below `sm` are not this one.
      */}
      <div className="mt-2 flex flex-wrap items-start justify-center gap-2">
        <DownloadButton name={name} downloadURL={downloadURL} />
        {openIn && (
          <OpenInMenu root={openIn.root} relativePath={openIn.relativePath} alwaysShowLabel />
        )}
      </div>
    </div>
  );
}

export type FilePaneNoticeKind = "loading" | "error" | "empty" | "truncated";

const NOTICE_ROLE: Record<FilePaneNoticeKind, "status" | "alert" | undefined> = {
  loading: "status",
  truncated: "status",
  error: "alert",
  empty: undefined,
};

function loadErrorNotice(
  loading: boolean,
  error: string | null,
  loadingText: string,
): ReactNode {
  if (loading) return <FilePaneNotice kind="loading">{loadingText}</FilePaneNotice>;
  if (error) return <FilePaneNotice kind="error">{error}</FilePaneNotice>;
  return null;
}

export function FilePaneNotice({
  kind,
  children,
  action,
}: {
  kind: FilePaneNoticeKind;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div
      role={NOTICE_ROLE[kind]}
      className="flex-1 flex flex-col items-center justify-center gap-3 px-6 text-center text-strong text-kin-muted"
    >
      <div className="min-w-0">{children}</div>
      {action}
    </div>
  );
}

export function DelimitedTablePane({
  path,
  content,
  loading,
  error,
  truncated,
  onShowCode,
}: {
  path: string;
  content: string | null;
  loading: boolean;
  error: string | null;
  /** The read stopped early, so even a short table may be missing rows. */
  truncated: boolean;
  /** Shows the file in the editor instead, which is where it can be edited. */
  onShowCode: () => void;
}) {
  const t = useT();
  const delimiter = tableDelimiter(path);
  const parsed = useMemo<ParsedTable | null>(
    () => (content === null ? null : parseDelimited(content, delimiter)),
    [content, delimiter],
  );

  const pendingNotice = loadErrorNotice(loading, error, t("workspace.viewer.loading"));
  if (pendingNotice) return pendingNotice;
  if (!parsed || parsed.rows.length === 0) {
    return <FilePaneNotice kind="empty">{t("workspace.viewer.tableEmpty")}</FilePaneNotice>;
  }

  const [header, ...body] = parsed.rows;
  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[var(--kin-bg)]">
      <div className="flex-none flex items-center justify-end border-b border-[var(--kin-hairline)] px-2 py-1">
        {/*
          The table is a reading view. The source is where the bytes are, and
          for a writable generation it is the only place this file can be
          edited — so it stays one click away.
        */}
        <button
          type="button"
          onClick={onShowCode}
          className="rounded-md px-2 py-1 text-caption text-kin-muted hover:text-kin-text hover:bg-[var(--kin-fill-strong)] transition-colors"
        >
          {t("workspace.viewer.code")}
        </button>
      </div>
      <div className="flex-1 min-h-0 overflow-auto">
        <table className="min-w-full border-collapse text-caption font-mono">
          <thead className="sticky top-0 bg-[var(--kin-fill)] shadow-e1">
            <tr>
              {header.map((cell, column) => (
                <th
                  key={column}
                  scope="col"
                  className="border-b border-[var(--kin-hairline-strong)] px-2 py-1 text-left font-semibold text-kin-text whitespace-nowrap"
                >
                  {cell}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {body.map((row, r) => (
              <tr key={r} className="hover:bg-[var(--kin-fill)]">
                {row.map((cell, c) => (
                  <td
                    key={c}
                    className="border-b border-[var(--kin-hairline)] px-2 py-1 text-kin-secondary align-top whitespace-pre"
                  >
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {truncated && (
          <div
            role="status"
            className="px-3 py-2 text-caption text-kin-muted border-t border-[var(--kin-hairline)]"
          >
            {t("workspace.viewer.tableIncomplete")}
          </div>
        )}
        {parsed.truncated && (
          <div className="px-3 py-2 text-caption text-kin-muted border-t border-[var(--kin-hairline)]">
            {t("workspace.viewer.tableTruncated", {
              rows: TABLE_MAX_ROWS,
              columns: TABLE_MAX_COLUMNS,
            })}
          </div>
        )}
      </div>
    </div>
  );
}

export function SegmentedToggle<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  optionClassName = "h-auto! px-1.5 py-0.5 rounded text-caption",
  className = "",
}: {
  value: T;
  options: readonly { value: T; label: string; title?: string }[];
  onChange: (value: T) => void;
  ariaLabel: string;
  optionClassName?: string;
  className?: string;
}) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className={`flex flex-none items-center gap-0.5 rounded-md border border-[var(--kin-hairline)] bg-[var(--kin-fill)] p-0.5 ${className}`}
    >
      {options.map((option) => (
        <Button
          key={option.value}
          variant="quiet"
          aria-pressed={value === option.value}
          title={option.title}
          onClick={() => onChange(option.value)}
          className={[
            optionClassName,
            value === option.value
              ? "bg-kin-blue/15! text-kin-blue-ink!"
              : "text-kin-muted! hover:text-kin-text! hover:bg-[var(--kin-fill-strong)]!",
          ].join(" ")}
        >
          {option.label}
        </Button>
      ))}
    </div>
  );
}

export function HtmlViewToggle({
  view,
  onChange,
}: {
  view: "preview" | "code";
  onChange: (view: "preview" | "code") => void;
}) {
  const t = useT();
  return (
    <SegmentedToggle
      value={view}
      onChange={onChange}
      ariaLabel={t("workspace.viewer.htmlView")}
      optionClassName="min-h-11! px-2 text-caption md:h-auto! md:min-h-0! md:px-1.5 md:py-0.5"
      options={[
        { value: "preview", label: t("workspace.viewer.preview") },
        { value: "code", label: t("workspace.viewer.code") },
      ]}
    />
  );
}

export function HtmlPreviewPane({
  path,
  content,
  size,
  openRoot,
  loading,
  error,
  truncated,
  onShowCode,
}: {
  path: string;
  content: string | null;
  size: number | null;
  /** Task workspace root, for the source view's "Open in…" menu. */
  openRoot: string;
  loading: boolean;
  error: string | null;
  /** The read stopped early, so the page would be a half-drawn one. */
  truncated: boolean;
  /** Shows the file in the editor instead, which is where it can be edited. */
  onShowCode: () => void;
}) {
  const t = useT();
  const documentText = useMemo(
    () => (content === null ? "" : buildPreviewDocument(content)),
    [content],
  );

  const pendingNotice = loadErrorNotice(loading, error, t("workspace.viewer.loading"));
  if (pendingNotice) return pendingNotice;
  if (content === null || previewDocumentIsEmpty(documentText)) {
    return <FilePaneNotice kind="empty">{t("workspace.viewer.htmlEmpty")}</FilePaneNotice>;
  }

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[var(--kin-bg)]">
      {/*
        The same two-row file header the source view draws: what the file is,
        then the controls that change how it is read. The page and its source
        are two views of one file, so the switch must not look like a bar of
        its own laid over the editor.
      */}
      <div
        data-testid="html-preview-header"
        className="flex-none border-b border-[var(--kin-hairline)] px-3 py-2 text-caption text-kin-muted"
      >
        <div className="flex items-center gap-2">
          <span className="font-mono text-kin-secondary truncate min-w-0" title={path}>
            {path}
          </span>
          {size != null && <span className="flex-none tabular-nums">{formatBytes(size)}</span>}
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <HtmlViewToggle view="preview" onChange={(view) => view === "code" && onShowCode()} />
          <OpenInMenu root={openRoot} relativePath={path} />
        </div>
      </div>
      {truncated ? (
        <FilePaneNotice kind="truncated">{t("workspace.viewer.htmlIncomplete")}</FilePaneNotice>
      ) : (
        <iframe
          sandbox=""
          srcDoc={documentText}
          title={path}
          style={{ colorScheme: "light" }}
          className="flex-1 w-full min-h-0 border-0 bg-white"
        />
      )}
    </div>
  );
}
