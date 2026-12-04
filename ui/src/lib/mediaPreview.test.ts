import { describe, expect, it } from "vitest";
import { ApiError, FileBytesTimeoutError } from "../api/client";
import {
  classifyMediaReadError,
  MEDIA_PREVIEW_LIMIT_BYTES,
  mediaFitsPreview,
  mediaKind,
  mediaMimeType,
} from "./mediaPreview";

describe("mediaPreview", () => {
  it.each([
    ["clip.mp4", "video", "video/mp4"],
    ["CLIP.MP4", "video", "video/mp4"],
    ["clip.mov", "video", "video/quicktime"],
    ["/Users/owner/project/v1.2/clip.webm", "video", "video/webm"],
    ["Track.Mp3", "audio", "audio/mpeg"],
    ["track.m4a", "audio", "audio/mp4"],
    ["track.wav", "audio", "audio/wav"],
    ["track.ogg", "audio", "audio/ogg"],
    ["C:\\Users\\owner\\project\\track.FLAC", "audio", "audio/flac"],
    [".mp3", null, null],
    ["./.mp4", null, null],
    ["report.pdf", null, null],
    ["archive.tar.gz", null, null],
    ["shot.png", null, null],
    ["track.opus", null, null],
  ] as const)("mediaKind & mediaMimeType(%s)", (name, kind, mime) => {
    expect(mediaKind(name)).toBe(kind);
    expect(mediaMimeType(name)).toBe(mime);
  });

  it("enforces 4 MiB preview cap and classifies read errors", () => {
    expect(MEDIA_PREVIEW_LIMIT_BYTES).toBe(4 * 1024 * 1024);
    expect(mediaFitsPreview(0)).toBe(true);
    expect(mediaFitsPreview(MEDIA_PREVIEW_LIMIT_BYTES)).toBe(true);
    expect(mediaFitsPreview(MEDIA_PREVIEW_LIMIT_BYTES + 1)).toBe(false);

    expect(classifyMediaReadError(new FileBytesTimeoutError())).toBe("timeout");
    expect(classifyMediaReadError(new ApiError(501, "remote workspace"))).toBe("remote");
    expect(classifyMediaReadError(new ApiError(400, "file exceeds 4194304 bytes"))).toBe("too-large");
    expect(classifyMediaReadError(new ApiError(400, "file is not valid UTF-8"))).toBe("failed");
    expect(classifyMediaReadError(new ApiError(500, "boom"))).toBe("failed");
    expect(classifyMediaReadError("not an error")).toBe("failed");
  });
});
