import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "@jest/globals";

const REPO = path.resolve(__dirname, "../../..");
const LIB = path.join(REPO, "mobile-rn/scripts/lib/export-args.sh");
const RN_RELEASE_SCRIPT = path.join(REPO, "mobile-rn/scripts/release-ios.sh");
const KEY_ID = "ABC123DEFG";
const ISSUER_ID = "00000000-0000-0000-0000-000000000000";
const KEY_BODY = "-----BEGIN PRIVATE KEY-----\nnot-a-real-key\n-----END PRIVATE KEY-----\n";
const BASE_ARGS = ["-archivePath", "/tmp/Kin.xcarchive", "-exportPath", "/tmp/export", "-exportOptionsPlist", "/tmp/ExportOptions.plist", "-allowProvisioningUpdates"];
const BASE_ARGV = ["-exportArchive", ...BASE_ARGS];
const tempDirs: string[] = [];

afterEach(() => { for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kin-export-"));
  tempDirs.push(dir);
  return dir;
}
const shellQuote = (value: string): string => `'${value.replace(/'/g, "'\\''")}'`;
function writeKeyFile(): string {
  const keyPath = path.join(tempDir(), `AuthKey_${KEY_ID}.p8`);
  fs.writeFileSync(keyPath, KEY_BODY, { mode: 0o600 });
  return keyPath;
}

function runExport(env: Record<string, string> = {}) {
  const dir = tempDir();
  const argvOut = path.join(dir, "argv.txt");
  const driver = path.join(dir, "driver.sh");
  fs.writeFileSync(
    driver,
    ["set -euo pipefail", `source ${shellQuote(LIB)}`, 'xcodebuild() { printf "%s\\n" "$@" > "$KIN_TEST_ARGV_OUT"; }', `run_ios_export ${BASE_ARGS.map(shellQuote).join(" ")}`, ""].join("\n"),
  );
  const clean: NodeJS.ProcessEnv = { ...process.env };
  delete clean.KIN_ASC_KEY_PATH;
  delete clean.KIN_ASC_KEY_ID;
  delete clean.KIN_ASC_ISSUER_ID;
  const result = spawnSync("bash", [driver], { env: { ...clean, KIN_TEST_ARGV_OUT: argvOut, ...env }, encoding: "utf8" });
  const xcodebuildCalled = fs.existsSync(argvOut);
  return {
    status: result.status,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    argv: xcodebuildCalled ? fs.readFileSync(argvOut, "utf8").replace(/\n$/, "").split("\n") : [],
    xcodebuildCalled,
  };
}

const executableLines = (source: string): string[] => source.split("\n").filter((line) => !line.trimStart().startsWith("#"));
const rnExportLibSource = (source: string): string | null =>
  executableLines(source).join("\n").match(/^source\s+"([^"]*lib\/export-args\.sh)"/m)?.[1] ?? null;

function resolveFromScript(expression: string): string {
  expect(expression.startsWith("$SCRIPT_DIR/")).toBe(true);
  return path.resolve(path.dirname(RN_RELEASE_SCRIPT), expression.slice("$SCRIPT_DIR/".length));
}

function runIosExportInvocation(lines: string[]): string | null {
  const start = lines.findIndex((line) => /^run_ios_export\b/.test(line));
  if (start < 0) return null;
  const block: string[] = [];
  for (let i = start; i < lines.length; i += 1) {
    block.push(lines[i]);
    if (!lines[i].trimEnd().endsWith("\\")) break;
  }
  return block.join("\n");
}

describe("KIN-MOBILE-001 release: TestFlight export auth", () => {
  it("KIN-MOBILE-001 release: no ASC key env keeps the export argv unchanged", () => {
    const run = runExport();
    expect(run.status).toBe(0);
    expect(run.argv).toEqual(BASE_ARGV);
    expect(run.argv.join(" ")).not.toContain("authenticationKey");
    expect(run.stdout).toContain("Xcode account");
  });

  it("KIN-MOBILE-001 release: a complete ASC key trio adds the three flags verbatim without leaking key contents", () => {
    const keyPath = writeKeyFile();
    const run = runExport({ KIN_ASC_KEY_PATH: keyPath, KIN_ASC_KEY_ID: KEY_ID, KIN_ASC_ISSUER_ID: ISSUER_ID });
    expect(run.status).toBe(0);
    expect(run.argv.slice(0, BASE_ARGV.length)).toEqual(BASE_ARGV);
    const authStart = run.argv.indexOf("-authenticationKeyPath");
    expect(authStart).toBeGreaterThanOrEqual(0);
    expect(run.argv.slice(authStart)).toEqual(["-authenticationKeyPath", keyPath, "-authenticationKeyID", KEY_ID, "-authenticationKeyIssuerID", ISSUER_ID]);
    expect(run.stdout).toContain("API key");
    expect(run.stdout).toContain(keyPath);
    expect(run.stdout).not.toContain("BEGIN PRIVATE KEY");
    expect(run.stdout).not.toContain("not-a-real-key");
  });

  it.each([
    ["path only", { KIN_ASC_KEY_PATH: "KEY_PATH" }, "KIN_ASC_KEY_ID"],
    ["key id only", { KIN_ASC_KEY_ID: KEY_ID }, "KIN_ASC_KEY_PATH"],
    ["issuer only", { KIN_ASC_ISSUER_ID: ISSUER_ID }, "KIN_ASC_KEY_PATH"],
    ["path and key id", { KIN_ASC_KEY_PATH: "KEY_PATH", KIN_ASC_KEY_ID: KEY_ID }, "KIN_ASC_ISSUER_ID"],
    ["key id and issuer", { KIN_ASC_KEY_ID: KEY_ID, KIN_ASC_ISSUER_ID: ISSUER_ID }, "KIN_ASC_KEY_PATH"],
  ] as const)("KIN-MOBILE-001 release: partial ASC key trio (%s) is refused before xcodebuild", (_label, rawEnv, missingVar) => {
    const keyPath = writeKeyFile();
    const env = Object.fromEntries(Object.entries(rawEnv).map(([k, v]) => [k, v === "KEY_PATH" ? keyPath : v]));
    const run = runExport(env);
    expect({ refused: run.status !== 0, called: run.xcodebuildCalled, namesMissing: run.stderr.includes(missingVar) }).toEqual({ refused: true, called: false, namesMissing: true });
  });

  it.each(["missing", "directory"] as const)("KIN-MOBILE-001 release: non-file ASC key path (%s) is refused before xcodebuild", (kind) => {
    const keyPath = kind === "missing" ? path.join(tempDir(), "AuthKey_MISSING.p8") : tempDir();
    const run = runExport({ KIN_ASC_KEY_PATH: keyPath, KIN_ASC_KEY_ID: KEY_ID, KIN_ASC_ISSUER_ID: ISSUER_ID });
    expect({
      refused: run.status !== 0,
      called: run.xcodebuildCalled,
      namesPath: run.stderr.includes(keyPath),
      namesVariable: run.stderr.includes("KIN_ASC_KEY_PATH"),
    }).toEqual({ refused: true, called: false, namesPath: true, namesVariable: true });
  });

  it("KIN-MOBILE-001 release: the RN release script sources and uploads through the shared export runner", () => {
    const source = fs.readFileSync(RN_RELEASE_SCRIPT, "utf8");
    const executable = executableLines(source);
    const libExpr = rnExportLibSource(source);
    expect(libExpr).not.toBeNull();
    const resolved = resolveFromScript(libExpr as string);
    expect(fs.statSync(resolved).isFile()).toBe(true);
    expect(fs.realpathSync(resolved)).toBe(fs.realpathSync(LIB));

    const invocation = runIosExportInvocation(source.split("\n"));
    expect(invocation).not.toBeNull();
    for (const arg of ["-archivePath", "-exportPath", "-exportOptionsPlist", "-allowProvisioningUpdates"]) {
      expect({ arg, passed: (invocation as string).includes(arg) }).toEqual({ arg, passed: true });
    }
    const executed = executable.join("\n");
    expect(executed).not.toMatch(/xcodebuild\s+-exportArchive/);
    expect(executed).not.toMatch(/-authenticationKey(Path|ID|IssuerID)/);
  });

  it("KIN-MOBILE-001 release: the RN script still exits before export under --archive-only", () => {
    const lines = executableLines(fs.readFileSync(RN_RELEASE_SCRIPT, "utf8"));
    const archiveOnly = lines.findIndex((line) => line.includes('"$ARCHIVE_ONLY" == "1"'));
    const earlyExit = lines.findIndex((line, i) => i > archiveOnly && i <= archiveOnly + 3 && /^\s*exit 0\b/.test(line));
    const exportStep = lines.findIndex((line) => /^(?:run_ios_export|xcodebuild\s+-exportArchive)\b/.test(line));
    expect(archiveOnly).toBeGreaterThanOrEqual(0);
    expect(earlyExit).toBeGreaterThan(archiveOnly);
    expect(exportStep).toBeGreaterThan(earlyExit);
  });
});
