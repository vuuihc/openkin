import { describe, expect, it } from "vitest";
import { ApiError, FileBytesTimeoutError } from "../api/client";
import {
  MEDIA_PREVIEW_LIMIT_BYTES,
  classifyMediaReadError,
  mediaFitsPreview,
  mediaKind,
  mediaMimeType,
} from "./mediaPreview";

/**
 * KIN-RESULT-004: the media branch is decided by a short extension whitelist,
 * never by sniffing bytes. Kind, MIME type, cap and failure shape are pure
 * decisions tested here, not buried in the player's JSX.
 */

describe("mediaKind", () => {
  it("KIN-RESULT-004: the eight media extensions split into video and audio", () => {
    expect(mediaKind("clip.mp4")).toBe("video");
    expect(mediaKind("clip.mov")).toBe("video");
    expect(mediaKind("clip.webm")).toBe("video");
    expect(mediaKind("track.mp3")).toBe("audio");
    expect(mediaKind("track.m4a")).toBe("audio");
    expect(mediaKind("track.wav")).toBe("audio");
    expect(mediaKind("track.ogg")).toBe("audio");
    expect(mediaKind("track.flac")).toBe("audio");
  });

  it("KIN-RESULT-004: extension matching is case-insensitive and path-aware", () => {
    expect(mediaKind("CLIP.MP4")).toBe("video");
    expect(mediaKind("Track.Mp3")).toBe("audio");
    expect(mediaKind("/Users/owner/project/v1.2/clip.webm")).toBe("video");
    expect(mediaKind("C:\\Users\\owner\\project\\track.FLAC")).toBe("audio");
    // A leading dot belongs to a hidden file's name, not to an extension.
    expect(mediaKind(".mp3")).toBeNull();
    expect(mediaKind("./.mp4")).toBeNull();
  });

  it("KIN-RESULT-004: unknown and non-media extensions never enter the media branch", () => {
    for (const name of [
      "report.pdf",
      "bundle.zip",
      "notes.txt",
      "main.go",
      "Makefile",
      "archive.tar.gz",
      "shot.png",
      "data.csv",
    ]) {
      expect([name, mediaKind(name)]).toEqual([name, null]);
    }
  });

  it("KIN-RESULT-004: MIME types come only from the whitelist", () => {
    expect(mediaMimeType("clip.mp4")).toBe("video/mp4");
    expect(mediaMimeType("clip.mov")).toBe("video/quicktime");
    expect(mediaMimeType("clip.webm")).toBe("video/webm");
    expect(mediaMimeType("track.mp3")).toBe("audio/mpeg");
    expect(mediaMimeType("track.m4a")).toBe("audio/mp4");
    expect(mediaMimeType("track.wav")).toBe("audio/wav");
    expect(mediaMimeType("track.ogg")).toBe("audio/ogg");
    expect(mediaMimeType("track.flac")).toBe("audio/flac");
    // No sniffing: a name outside the whitelist has no opinion, even if its
    // extension looks like a media container.
    expect(mediaMimeType("report.pdf")).toBeNull();
    expect(mediaMimeType("track.opus")).toBeNull();
    expect(mediaMimeType("track.aac")).toBeNull();
  });

  it("KIN-RESULT-004: the preview cap keeps exactly 4 MiB and refuses 4 MiB plus one", () => {
    expect(MEDIA_PREVIEW_LIMIT_BYTES).toBe(4 * 1024 * 1024);
    // An empty file is within the cap; it is the empty state, not a refusal.
    expect(mediaFitsPreview(0)).toBe(true);
    expect(mediaFitsPreview(MEDIA_PREVIEW_LIMIT_BYTES)).toBe(true);
    expect(mediaFitsPreview(MEDIA_PREVIEW_LIMIT_BYTES + 1)).toBe(false);
  });

  it("KIN-RESULT-004: the read failure mapping separates timeout too-large remote and local", () => {
    expect(classifyMediaReadError(new FileBytesTimeoutError())).toBe("timeout");
    expect(classifyMediaReadError(new ApiError(501, "remote workspace"))).toBe("remote");
    expect(classifyMediaReadError(new ApiError(400, "file exceeds 4194304 bytes"))).toBe(
      "too-large",
    );
    // A 400 with a different sentence is an ordinary refusal, not the cap.
    expect(classifyMediaReadError(new ApiError(400, "file is not valid UTF-8"))).toBe("failed");
    expect(classifyMediaReadError(new ApiError(500, "boom"))).toBe("failed");
    expect(classifyMediaReadError(new Error("network down"))).toBe("failed");
    expect(classifyMediaReadError("not an error")).toBe("failed");
  });
});
