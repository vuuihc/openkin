import { useCallback, useEffect, useRef, useState } from "react";
import { fetchFileBytes, formatBytes } from "../../api/client";
import { useT } from "../../i18n/react";
import { useCoarsePointer } from "../../hooks/useMediaQuery";
import {
  MEDIA_READ_TIMEOUT_MS,
  classifyMediaReadError,
  fileExtension,
  mediaKind,
  mediaMimeType,
} from "../../lib/mediaPreview";
import Button from "../ui/Button";
import { DownloadButton, FilePaneNotice } from "./FilePreview";
import OpenInMenu from "./OpenInMenu";
import { fileBaseName, workspaceErrorMessage } from "./workspacePreview";

type MediaState =
  | { status: "loading" }
  | { status: "ready"; url: string; size: number }
  | { status: "empty" }
  | { status: "too-large" }
  | { status: "remote" }
  | { status: "timeout" }
  | { status: "failed"; message: string }
  | { status: "unsupported" };

type Props = {
  name: string;
  previewURL: string;
  downloadURL: string;
  openIn?: { root: string; relativePath: string | null };
  canRetry: boolean;
};

export default function MediaPreview({ name, previewURL, downloadURL, openIn, canRetry }: Props) {
  const t = useT();
  const coarse = useCoarsePointer();
  const [state, setState] = useState<MediaState>({ status: "loading" });
  const [retryNonce, setRetryNonce] = useState(0);
  const kind = mediaKind(name) ?? "video";
  // Kept after React detaches the ref, so unmount can still pause the player.
  const nodeRef = useRef<HTMLMediaElement | null>(null);
  const captureNode = useCallback((node: HTMLMediaElement | null) => {
    if (node) nodeRef.current = node;
  }, []);

  useEffect(() => {
    let live = true;
    let objectURL: string | null = null;
    setState({ status: "loading" });
    fetchFileBytes(previewURL, { timeoutMs: MEDIA_READ_TIMEOUT_MS })
      .then((blob) => {
        if (!live) return;
        if (blob.size === 0) {
          setState({ status: "empty" });
          return;
        }
        const mime = mediaMimeType(name);
        const typed = mime ? blob.slice(0, blob.size, mime) : blob;
        objectURL = URL.createObjectURL(typed);
        setState({ status: "ready", url: objectURL, size: blob.size });
      })
      .catch((err: unknown) => {
        if (!live) return;
        const failure = classifyMediaReadError(err);
        if (failure === "timeout") setState({ status: "timeout" });
        else if (failure === "too-large") setState({ status: "too-large" });
        else if (failure === "remote") setState({ status: "remote" });
        else
          setState({
            status: "failed",
            message: workspaceErrorMessage(err, t("workspace.viewer.mediaFailed")),
          });
      });
    return () => {
      live = false;
      const element = nodeRef.current;
      if (element) {
        element.pause();
        element.removeAttribute("src");
        element.load();
      }
      if (objectURL) URL.revokeObjectURL(objectURL);
    };
  }, [previewURL, retryNonce, name, t]);

  const retry = () => setRetryNonce((nonce) => nonce + 1);
  const markUnsupported = () =>
    setState((current) => (current.status === "ready" ? { status: "unsupported" } : current));
  const size = state.status === "ready" ? state.size : null;
  const displayName = fileBaseName(name);
  // The shared Button drops its floor above `sm`; the coarse box is explicit.
  const coarseFloor = coarse ? "min-h-11! min-w-11!" : "";
  const retryClass = coarse
    ? "flex-none min-h-11! min-w-11! px-3 text-caption"
    : "flex-none px-2 py-1 text-caption";
  const headerDownload = state.status === "loading" || state.status === "ready";

  const actions = (options: { retry?: boolean; download?: boolean; openIn?: boolean }) => (
    <div className="mt-2 flex flex-wrap items-start justify-center gap-2">
      {options.retry && (
        <Button variant="secondary" onClick={retry} className={retryClass}>
          {t("workspace.viewer.retry")}
        </Button>
      )}
      {options.download && (
        <DownloadButton name={name} downloadURL={downloadURL} className={coarseFloor} />
      )}
      {options.openIn && openIn && (
        <OpenInMenu root={openIn.root} relativePath={openIn.relativePath} alwaysShowLabel />
      )}
    </div>
  );

  const renderBody = () => {
    if (state.status === "ready") {
      const MediaTag = kind === "video" ? "video" : "audio";
      return (
        <div className="flex-1 min-h-0 overflow-auto flex items-center justify-center p-4 bg-[var(--kin-bg)]">
          <MediaTag
            ref={captureNode as never}
            src={state.url}
            controls
            preload="metadata"
            aria-label={displayName}
            onError={markUnsupported}
            className={kind === "video" ? "max-w-full max-h-full rounded-md shadow-e1" : "w-full"}
          />
        </div>
      );
    }
    const notices: Record<Exclude<MediaState["status"], "ready">, { kind: "loading" | "empty" | "error"; text: string; act?: Parameters<typeof actions>[0] }> = {
      loading: { kind: "loading", text: t("workspace.viewer.mediaReading") },
      empty: { kind: "empty", text: t("workspace.viewer.mediaEmpty"), act: { download: true } },
      "too-large": { kind: "error", text: t("workspace.viewer.mediaTooLarge"), act: { download: true } },
      remote: { kind: "error", text: t("workspace.viewer.mediaRemote") },
      timeout: { kind: "error", text: t("workspace.viewer.mediaTimeout"), act: { retry: true, download: true } },
      failed: { kind: "error", text: state.status === "failed" ? state.message : "", act: { retry: canRetry, download: true } },
      unsupported: {
        kind: "error",
        text: t("workspace.viewer.mediaUnsupported", { ext: fileExtension(name) }),
        act: { download: true, openIn: true },
      },
    };
    const notice = notices[state.status];
    return (
      <FilePaneNotice kind={notice.kind} action={notice.act ? actions(notice.act) : undefined}>
        {notice.text}
      </FilePaneNotice>
    );
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <div
        data-testid="media-preview-header"
        className="flex-none border-b border-[var(--kin-hairline)] px-3 py-2 text-caption text-kin-muted"
      >
        <div className="flex items-center gap-2 min-w-0">
          <span className="font-mono text-kin-secondary truncate min-w-0" title={name}>
            {displayName}
          </span>
          {size !== null && <span className="flex-none tabular-nums">{formatBytes(size)}</span>}
          <span className="flex-none">
            {t(kind === "video" ? "workspace.viewer.mediaVideo" : "workspace.viewer.mediaAudio")}
          </span>
          {headerDownload && (
            <div className="ml-auto flex-none">
              <DownloadButton name={name} downloadURL={downloadURL} className={coarseFloor} />
            </div>
          )}
        </div>
      </div>
      {renderBody()}
    </div>
  );
}
