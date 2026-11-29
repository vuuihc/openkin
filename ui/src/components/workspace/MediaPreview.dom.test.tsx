// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ApiError, FileBytesTimeoutError } from "../../api/client";
import { t } from "../../i18n";
import MediaPreview from "./MediaPreview";

// KIN-RESULT-004: each media state has its own sentence and next action.

const fetchFileBytes = vi.fn();

vi.mock("../../api/client", async () => {
  const actual = await vi.importActual<typeof import("../../api/client")>("../../api/client");
  return {
    ...actual,
    fetchFileBytes: (...args: unknown[]) => fetchFileBytes(...args),
  };
});

const PREVIEW = "/api/tasks/task-1/source/file?path=clip.mp4&raw=1";
const DOWNLOAD = "/api/tasks/task-1/source/file?path=clip.mp4&download=1";

const createObjectURL = vi.fn();
const revokeObjectURL = vi.fn();
const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
const loadSpy = vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});

function bytes(size = 4): Blob {
  return new Blob([new Uint8Array(size)]);
}

function renderPreview(name = "clip.mp4", canRetry = true) {
  return render(
    <MediaPreview name={name} previewURL={PREVIEW} downloadURL={DOWNLOAD} canRetry={canRetry} />,
  );
}

async function findVideo(container: HTMLElement): Promise<HTMLVideoElement> {
  return waitFor(() => {
    const el = container.querySelector("video");
    expect(el).toBeTruthy();
    return el as HTMLVideoElement;
  });
}

beforeEach(() => {
  fetchFileBytes.mockReset();
  createObjectURL
    .mockReset()
    .mockImplementation(() => `blob:media-${createObjectURL.mock.calls.length}`);
  revokeObjectURL.mockReset();
  Object.assign(URL, { createObjectURL, revokeObjectURL });
  pauseSpy.mockClear();
  loadSpy.mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a media file the browser can play", () => {
  it("KIN-RESULT-004: a video is paused at zero and never autoplays", async () => {
    fetchFileBytes.mockResolvedValue(bytes());
    const { container } = renderPreview();

    const video = await findVideo(container);
    expect(video.autoplay).toBe(false);
    expect(video.paused).toBe(true);
    expect(video.currentTime).toBe(0);
    expect(video.controls).toBe(true);
    expect(video.getAttribute("preload")).toBe("metadata");
    // The read has a deadline separate from the 4 MiB byte cap.
    expect(fetchFileBytes).toHaveBeenCalledWith(PREVIEW, { timeoutMs: 15000 });
    // The daemon answers with octet-stream, so the player gets the MIME type
    // the whitelist knows instead of the transport's guess.
    const typed = createObjectURL.mock.calls[0]![0] as Blob;
    expect(typed.type).toBe("video/mp4");
    expect(typed.size).toBe(4);
    expect(screen.getByText("clip.mp4")).toBeTruthy();
  });

  it("KIN-RESULT-004: an audio file draws one native control strip", async () => {
    fetchFileBytes.mockResolvedValue(bytes(8));
    const { container } = renderPreview("track.mp3");

    const audio = await waitFor(() => {
      const el = container.querySelector("audio");
      expect(el).toBeTruthy();
      return el as HTMLAudioElement;
    });
    expect(container.querySelectorAll("audio")).toHaveLength(1);
    expect(container.querySelector("video")).toBeNull();
    expect(audio.controls).toBe(true);
    expect(audio.paused).toBe(true);
    expect(createObjectURL.mock.calls[0]![0]!.type).toBe("audio/mpeg");
  });

  it("KIN-RESULT-004: the player releases its object URL when it unmounts", async () => {
    fetchFileBytes.mockResolvedValue(bytes());
    const { container, unmount } = renderPreview();
    const video = await findVideo(container);
    const url = video.getAttribute("src");
    expect(url).toBe("blob:media-1");

    unmount();

    expect(pauseSpy).toHaveBeenCalled();
    expect(loadSpy).toHaveBeenCalled();
    expect(revokeObjectURL).toHaveBeenCalledWith(url);
  });
});

describe("a media file this workspace cannot play", () => {
  it("KIN-RESULT-004: an empty file says it is empty and offers the download", async () => {
    fetchFileBytes.mockResolvedValue(bytes(0));
    const { container } = renderPreview();

    await waitFor(() => expect(screen.getByText(t("workspace.viewer.mediaEmpty"))).toBeTruthy());
    expect(screen.getByRole("button", { name: t("workspace.viewer.download") })).toBeTruthy();
    // A second read would find the same zero bytes; there is nothing to retry.
    expect(screen.queryByRole("button", { name: t("workspace.viewer.retry") })).toBeNull();
    expect(container.querySelector("video")).toBeNull();
    expect(container.querySelector("audio")).toBeNull();
    expect(createObjectURL).not.toHaveBeenCalled();
  });

  it("KIN-RESULT-004: a file over the preview cap says so and offers only the download", async () => {
    fetchFileBytes.mockRejectedValue(new ApiError(400, "file exceeds 4194304 bytes"));
    const { container } = renderPreview();

    await waitFor(() => expect(screen.getByText(t("workspace.viewer.mediaTooLarge"))).toBeTruthy());
    expect(screen.getByRole("button", { name: t("workspace.viewer.download") })).toBeTruthy();
    expect(screen.queryByRole("button", { name: t("workspace.viewer.retry") })).toBeNull();
    expect(container.querySelector("video")).toBeNull();
  });

  it("KIN-RESULT-004: a decode failure is named and offers no retry", async () => {
    fetchFileBytes.mockResolvedValue(bytes());
    const { container } = renderPreview("clip.webm");
    const video = await findVideo(container);

    fireEvent.error(video);

    await waitFor(() =>
      expect(
        screen.getByText(t("workspace.viewer.mediaUnsupported", { ext: "webm" })),
      ).toBeTruthy(),
    );
    expect(screen.getByRole("button", { name: t("workspace.viewer.download") })).toBeTruthy();
    // Decoders do not change because the bytes were read again.
    expect(screen.queryByRole("button", { name: t("workspace.viewer.retry") })).toBeNull();
    expect(container.querySelector("video")).toBeNull();
  });

  it("KIN-RESULT-004: a remote workspace gets return only with no retry or download", async () => {
    fetchFileBytes.mockRejectedValue(
      new ApiError(501, "raw preview and download are not available for a remote workspace"),
    );
    const { container } = renderPreview();

    await waitFor(() => expect(screen.getByText(t("workspace.viewer.mediaRemote"))).toBeTruthy());
    expect(screen.queryByRole("button", { name: t("workspace.viewer.retry") })).toBeNull();
    // The daemon refuses the download on the same machine-ownership check, so
    // a download button here could only fail.
    expect(screen.queryByRole("button", { name: t("workspace.viewer.download") })).toBeNull();
    expect(container.querySelector("video")).toBeNull();
  });
});

describe("a read that failed on this machine", () => {
  it("KIN-RESULT-004: a local read failure shows the reason with retry and download", async () => {
    fetchFileBytes
      .mockRejectedValueOnce(new ApiError(500, "workspace is unreachable"))
      .mockResolvedValueOnce(bytes());
    renderPreview();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("workspace is unreachable");
    expect(screen.getByRole("button", { name: t("workspace.viewer.download") })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: t("workspace.viewer.retry") }));

    await waitFor(() => expect(fetchFileBytes).toHaveBeenCalledTimes(2));
    expect(fetchFileBytes).toHaveBeenLastCalledWith(PREVIEW, { timeoutMs: 15000 });
  });

  it("KIN-RESULT-004: a read that misses 15 seconds says the workspace did not answer", async () => {
    fetchFileBytes.mockRejectedValue(new FileBytesTimeoutError());
    renderPreview();

    await waitFor(() => expect(screen.getByText(t("workspace.viewer.mediaTimeout"))).toBeTruthy());
    expect(screen.getByRole("button", { name: t("workspace.viewer.retry") })).toBeTruthy();
    expect(screen.getByRole("button", { name: t("workspace.viewer.download") })).toBeTruthy();
  });
});
