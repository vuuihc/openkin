import { createWriteStream } from "node:fs";
import { mkdir, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";

export const RELEASES_REPO = "vuuihc/openkin";
export type ReleaseInfo = { tag: string; assets: string[] };
export type CheckResult =
  | { kind: "dev" }
  | { kind: "current"; version: string }
  | { kind: "available"; version: string; downloadUrl: string }
  | { kind: "no-mac-asset"; version: string }
  | { kind: "error"; message: string };
export type ProgressFn = (fraction: number, hasTotal: boolean) => void;

export const normalizeVersion = (tag: string): string => (tag.startsWith("v") ? tag.slice(1) : tag);

export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => v.split(".").map((p) => (Number.isFinite(Number(p)) ? Number(p) : 0));
  const as = parse(a);
  const bs = parse(b);
  for (let i = 0; i < Math.max(as.length, bs.length); i++) {
    const d = (as[i] ?? 0) - (bs[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

export const updatableBuild = (appVersion: string): boolean =>
  appVersion !== "0.0.0-dev" && appVersion !== "";

export function pickMacDmg(assets: string[]): string | null {
  const dmg = assets.filter((u) => u.toLowerCase().endsWith(".dmg"));
  if (dmg.length === 0) return null;
  return dmg.find((u) => /arm64/i.test(u)) ?? dmg[0]!;
}

export function decideUpdate(appVersion: string, release: ReleaseInfo | null): CheckResult {
  if (!updatableBuild(appVersion)) return { kind: "dev" };
  if (!release || !release.tag) return { kind: "error", message: "no release found" };
  const remote = normalizeVersion(release.tag);
  if (compareVersions(remote, appVersion) <= 0) return { kind: "current", version: appVersion };
  const downloadUrl = pickMacDmg(release.assets);
  return downloadUrl ? { kind: "available", version: remote, downloadUrl } : { kind: "no-mac-asset", version: remote };
}

export async function fetchLatestRelease(
  fetchImpl: typeof fetch,
  repo: string = RELEASES_REPO,
  timeoutMs = 10_000,
): Promise<ReleaseInfo> {
  const res = await fetchImpl(`https://api.github.com/repos/${repo}/releases/latest`, {
    headers: { Accept: "application/vnd.github+json", "User-Agent": "kin-desktop-updater" },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`GitHub API ${res.status}`);
  const body = (await res.json()) as { tag_name?: string; assets?: Array<{ browser_download_url?: string }> };
  return {
    tag: body.tag_name ?? "",
    assets: (body.assets ?? []).map((a) => a.browser_download_url).filter((u): u is string => typeof u === "string"),
  };
}

export const dmgDownloadPath = (version: string): string => join(tmpdir(), `Kin-${version}-arm64.dmg`);

export async function downloadDmg(
  fetchImpl: typeof fetch,
  url: string,
  destPath: string,
  onProgress?: ProgressFn,
  timeoutMs = 15 * 60_000,
): Promise<string> {
  const res = await fetchImpl(url, { headers: { "User-Agent": "kin-desktop-updater" }, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok || !res.body) throw new Error(`download failed: HTTP ${res.status}`);
  await mkdir(join(destPath, ".."), { recursive: true });
  const partPath = `${destPath}.part`;
  const total = Number(res.headers.get("content-length") ?? 0);
  let seen = 0;
  const sink = createWriteStream(partPath);
  const bridge = new PassThrough();
  bridge.on("data", (chunk: Buffer) => {
    seen += chunk.length;
    onProgress?.(total > 0 ? Math.min(seen / total, 1) : 0, total > 0);
  });
  bridge.pipe(sink);
  const done = new Promise<void>((resolve, reject) => {
    sink.on("finish", () => resolve());
    sink.on("error", reject);
  });
  try {
    for await (const chunk of res.body as unknown as AsyncIterable<Buffer>) {
      if (!bridge.write(chunk)) {
        await Promise.race([new Promise<void>((r) => bridge.once("drain", () => r())), done]);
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

export async function clearDownload(path: string): Promise<void> {
  await rm(path, { force: true });
  await rm(`${path}.part`, { force: true });
}
