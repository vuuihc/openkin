
import { createWriteStream } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

/** The repo whose Releases are the update channel. Only github.com, ever. */
export const RELEASES_REPO = "vuuihc/openkin";

/** One GitHub Release, as far as the updater cares. */
export type ReleaseInfo = {
  tag: string;
  /** Direct download URLs of the release's assets. */
  assets: string[];
};

export type CheckResult =
  | { kind: "dev" }
  | {
      kind: "current";
      version: string;
    }
  | {
      kind: "available";
      version: string;
      /** The arm64 dmg download URL. */
      downloadUrl: string;
    }
  | { kind: "no-mac-asset"; version: string }
  | { kind: "error"; message: string };

/** fraction is 0..1; hasTotal is false when the server declared no length. */
export type ProgressFn = (fraction: number, hasTotal: boolean) => void;

export function normalizeVersion(tag: string): string {
  return tag.startsWith("v") ? tag.slice(1) : tag;
}

export function compareVersions(a: string, b: string): number {
  const parse = (v: string) =>
    v
      .split(".")
      .map((p) => Number(p))
      .map((n) => (Number.isFinite(n) ? n : 0));
  const as = parse(a);
  const bs = parse(b);
  const len = Math.max(as.length, bs.length);
  for (let i = 0; i < len; i++) {
    const d = (as[i] ?? 0) - (bs[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

/** True when this build should participate in update checks at all. */
export function updatableBuild(appVersion: string): boolean {
  return appVersion !== "0.0.0-dev" && appVersion !== "";
}

export function pickMacDmg(assets: string[]): string | null {
  const dmg = assets.filter((u) => u.toLowerCase().endsWith(".dmg"));
  if (dmg.length === 0) return null;
  const arm64 = dmg.find((u) => /arm64/i.test(u));
  return arm64 ?? dmg[0]!;
}

export function decideUpdate(
  appVersion: string,
  release: ReleaseInfo | null,
): CheckResult {
  if (!updatableBuild(appVersion)) return { kind: "dev" };
  if (!release || !release.tag) return { kind: "error", message: "no release found" };
  const remote = normalizeVersion(release.tag);
  if (compareVersions(remote, appVersion) <= 0) {
    return { kind: "current", version: appVersion };
  }
  const downloadUrl = pickMacDmg(release.assets);
  if (!downloadUrl) return { kind: "no-mac-asset", version: remote };
  return { kind: "available", version: remote, downloadUrl };
}

export async function fetchLatestRelease(
  fetchImpl: typeof fetch,
  repo: string = RELEASES_REPO,
  timeoutMs = 10_000,
): Promise<ReleaseInfo> {
  const res = await fetchImpl(
    `https://api.github.com/repos/${repo}/releases/latest`,
    {
      headers: {
        Accept: "application/vnd.github+json",
        // GitHub requires a UA from all API clients.
        "User-Agent": "kin-desktop-updater",
      },
      signal: AbortSignal.timeout(timeoutMs),
    },
  );
  if (!res.ok) {
    throw new Error(`GitHub API ${res.status}`);
  }
  const body = (await res.json()) as {
    tag_name?: string;
    assets?: Array<{ browser_download_url?: string }>;
  };
  return {
    tag: body.tag_name ?? "",
    assets: (body.assets ?? [])
      .map((a) => a.browser_download_url)
      .filter((u): u is string => typeof u === "string"),
  };
}

/** Where a download lands: the OS temp dir, cleaned by the OS eventually. */
export function dmgDownloadPath(version: string): string {
  return join(tmpdir(), `Kin-${version}-arm64.dmg`);
}

export async function downloadDmg(
  fetchImpl: typeof fetch,
  url: string,
  destPath: string,
  onProgress?: ProgressFn,
  timeoutMs = 15 * 60_000,
): Promise<string> {
  const res = await fetchImpl(url, {
    headers: { "User-Agent": "kin-desktop-updater" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok || !res.body) {
    throw new Error(`download failed: HTTP ${res.status}`);
  }
  await mkdir(join(destPath, ".."), { recursive: true });
  const partPath = `${destPath}.part`;
  const total = Number(res.headers.get("content-length") ?? 0);
  let seen = 0;
  const sink = createWriteStream(partPath);
  const bridge = new PassThrough();
  bridge.on("data", (chunk: Buffer) => {
    seen += chunk.length;
    if (onProgress) {
      onProgress(total > 0 ? Math.min(seen / total, 1) : 0, total > 0);
    }
  });
  bridge.pipe(sink);
  const done = new Promise<void>((resolve, reject) => {
    sink.on("finish", () => resolve());
    sink.on("error", reject);
  });
  try {
    for await (const chunk of res.body as unknown as AsyncIterable<Buffer>) {
      if (!bridge.write(chunk)) {
        await Promise.race([
          new Promise<void>((r) => bridge.once("drain", () => r())),
          done,
        ]);
      }
    }
  } catch (err) {
    sink.destroy();
    throw err;
  }
  bridge.end();
  await done;
  await rename(partPath, destPath);
  return destPath;
}

/** Drop a downloaded dmg. Missing file is not an error. */
export async function clearDownload(path: string): Promise<void> {
  await rm(path, { force: true });
  await rm(`${path}.part`, { force: true });
}
