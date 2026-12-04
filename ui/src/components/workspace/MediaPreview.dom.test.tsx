// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ApiError, FileBytesTimeoutError } from "../../api/client";
import { DEFAULT_LOCALE, setLocale, t } from "../../i18n";
import MediaPreview from "./MediaPreview";

const fetchFileBytes = vi.fn();

vi.mock("../../api/client", async () => {
  const actual = await vi.importActual<typeof import("../../api/client")>("../../api/client");
  return { ...actual, fetchFileBytes: (...args: unknown[]) => fetchFileBytes(...args) };
});

const PREVIEW = "/api/tasks/task-1/source/file?path=clip.mp4&raw=1";
const DOWNLOAD = "/api/tasks/task-1/source/file?path=clip.mp4&download=1";
const createObjectURL = vi.fn();
const revokeObjectURL = vi.fn();
const pauseSpy = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
const loadSpy = vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
const bytes = (size = 4) => new Blob([new Uint8Array(size)]);
const renderPreview = (name = "clip.mp4", canRetry = true) =>
  render(<MediaPreview name={name} previewURL={PREVIEW} downloadURL={DOWNLOAD} canRetry={canRetry} />);

beforeEach(() => {
  setLocale("en");
  fetchFileBytes.mockReset();
  createObjectURL.mockReset().mockImplementation(() => `blob:media-${createObjectURL.mock.calls.length}`);
  revokeObjectURL.mockReset();
  Object.assign(URL, { createObjectURL, revokeObjectURL });
  pauseSpy.mockClear();
  loadSpy.mockClear();
});
afterEach(() => {
  setLocale(DEFAULT_LOCALE);
  vi.unstubAllGlobals();
});

describe("MediaPreview", () => {
  it("loads paused video/audio without autoplay and revokes object URL on unmount", async () => {
    fetchFileBytes.mockResolvedValueOnce(bytes()).mockResolvedValueOnce(bytes(8));
    const v1 = renderPreview();
    const video = await waitFor(() => {
      const el = v1.container.querySelector("video");
      expect(el).toBeTruthy();
      return el!;
    });
    expect(video.autoplay).toBe(false);
    expect(video.paused).toBe(true);
    expect(video.currentTime).toBe(0);
    expect(video.controls).toBe(true);
    expect(video.getAttribute("preload")).toBe("metadata");
    expect(fetchFileBytes).toHaveBeenCalledWith(PREVIEW, { timeoutMs: 15000 });
    expect((createObjectURL.mock.calls[0]![0] as Blob).type).toBe("video/mp4");
    const url = video.getAttribute("src");
    v1.unmount();
    expect(pauseSpy).toHaveBeenCalled();
    expect(loadSpy).toHaveBeenCalled();
    expect(revokeObjectURL).toHaveBeenCalledWith(url);

    const v2 = renderPreview("track.mp3");
    const audio = await waitFor(() => {
      const el = v2.container.querySelector("audio");
      expect(el).toBeTruthy();
      return el!;
    });
    expect(v2.container.querySelectorAll("audio")).toHaveLength(1);
    expect(v2.container.querySelector("video")).toBeNull();
    expect(audio.paused).toBe(true);
    expect((createObjectURL.mock.calls[1]![0] as Blob).type).toBe("audio/mpeg");
  });

  it("handles decode failure cleanly without offering retry", async () => {
    fetchFileBytes.mockResolvedValue(bytes());
    const { container } = renderPreview("clip.webm");
    const video = await waitFor(() => {
      const el = container.querySelector("video");
      expect(el).toBeTruthy();
      return el!;
    });
    fireEvent.error(video);
    await waitFor(() => expect(screen.getByText(t("workspace.viewer.mediaUnsupported", { ext: "webm" }))).toBeTruthy());
    expect(screen.getByRole("button", { name: t("workspace.viewer.download") })).toBeTruthy();
    expect(screen.queryByRole("button", { name: t("workspace.viewer.retry") })).toBeNull();
  });

  it.each([
    ["empty file", () => fetchFileBytes.mockResolvedValue(bytes(0)), "workspace.viewer.mediaEmpty", true, false],
    ["over 4MiB cap", () => fetchFileBytes.mockRejectedValue(new ApiError(400, "file exceeds 4194304 bytes")), "workspace.viewer.mediaTooLarge", true, false],
    ["remote workspace", () => fetchFileBytes.mockRejectedValue(new ApiError(501, "raw preview and download are not available for a remote workspace")), "workspace.viewer.mediaRemote", false, false],
    ["timeout", () => fetchFileBytes.mockRejectedValue(new FileBytesTimeoutError()), "workspace.viewer.mediaTimeout", true, true],
  ] as const)("renders %s message and expected actions", async (_label, setup, key, hasDownload, hasRetry) => {
    setup();
    const { container } = renderPreview();
    await waitFor(() => expect(screen.getByText(t(key))).toBeTruthy());
    expect(container.querySelector("video")).toBeNull();
    expect(Boolean(screen.queryByRole("button", { name: t("workspace.viewer.download") }))).toBe(hasDownload);
    expect(Boolean(screen.queryByRole("button", { name: t("workspace.viewer.retry") }))).toBe(hasRetry);
  });

  it("shows failure reason and retries local fetch", async () => {
    fetchFileBytes.mockRejectedValueOnce(new ApiError(500, "workspace is unreachable")).mockResolvedValueOnce(bytes());
    renderPreview();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("workspace is unreachable");
    fireEvent.click(screen.getByRole("button", { name: t("workspace.viewer.retry") }));
    await waitFor(() => expect(fetchFileBytes).toHaveBeenCalledTimes(2));
  });
});
