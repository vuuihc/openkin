import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "@jest/globals";
import * as ts from "typescript";
import metroConfig from "../../metro.config.js";

const MOBILE_ROOT = path.resolve(__dirname, "../..");
const REPO_ROOT = path.resolve(MOBILE_ROOT, "..");
const ADR_PATH = path.join(REPO_ROOT, "docs/adr/0036-rn-client-layout-shared-ts-and-light-gate.md");
const SOURCE_FILE = /\.(ts|tsx|js|jsx)$/;
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;
const DOM_IDENTIFIERS = new Set(["window", "document", "localStorage", "sessionStorage"]);

type ImportRef = { specifier: string; typeOnly: boolean };
type MetroResolution = { type: string; filePath: string };
type MetroContext = { resolveRequest: (ctx: MetroContext, moduleName: string, platform: string) => MetroResolution };

const repoPath = (file: string): string => path.relative(REPO_ROOT, file).split(path.sep).join("/");

function listSources(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" || entry.name === ".expo" ? [] : listSources(abs);
    return entry.isFile() && SOURCE_FILE.test(entry.name) ? [abs] : [];
  });
}

const scriptKind = (file: string): ts.ScriptKind =>
  file.endsWith(".tsx") ? ts.ScriptKind.TSX : file.endsWith(".jsx") ? ts.ScriptKind.JSX : file.endsWith(".js") ? ts.ScriptKind.JS : ts.ScriptKind.TS;

const parse = (file: string, source = fs.readFileSync(file, "utf8")): ts.SourceFile =>
  ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, scriptKind(file));

function importsFromSource(source: string, file: string): ImportRef[] {
  const refs: ImportRef[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const c = node.importClause;
      const b = c?.namedBindings;
      const namedTypeOnly = Boolean(c && !c.name && b && ts.isNamedImports(b) && b.elements.length > 0 && b.elements.every((e) => e.isTypeOnly));
      refs.push({ specifier: node.moduleSpecifier.text, typeOnly: c?.isTypeOnly === true || namedTypeOnly });
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      refs.push({ specifier: node.moduleSpecifier.text, typeOnly: node.isTypeOnly });
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      refs.push({ specifier: node.argument.literal.text, typeOnly: true });
    } else if (ts.isCallExpression(node) && node.arguments.length === 1 && ts.isStringLiteral(node.arguments[0])) {
      const callee = node.expression;
      if (callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === "require")) {
        refs.push({ specifier: node.arguments[0].text, typeOnly: false });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(file, source));
  return refs;
}

export const moduleSpecifiersIn = (source: string, file: string): string[] =>
  importsFromSource(source, file).map((ref) => ref.specifier);

const aliasPaths =
  (JSON.parse(fs.readFileSync(path.join(MOBILE_ROOT, "tsconfig.json"), "utf8")) as { compilerOptions?: { paths?: Record<string, string[]> } })
    .compilerOptions?.paths ?? {};

function aliasPatternFor(specifier: string): { targets: string[]; star: string } | null {
  for (const [pattern, targets] of Object.entries(aliasPaths)) {
    const idx = pattern.indexOf("*");
    if (idx === -1) { if (specifier === pattern) return { targets, star: "" }; continue; }
    const [prefix, suffix] = [pattern.slice(0, idx), pattern.slice(idx + 1)];
    if (specifier.startsWith(prefix) && specifier.endsWith(suffix)) {
      return { targets, star: specifier.slice(prefix.length, specifier.length - suffix.length) };
    }
  }
  return null;
}

function fileAt(candidate: string): string | null {
  const probes = [
    candidate,
    ...[".ts", ".tsx", ".js", ".jsx", ".json"].map((ext) => `${candidate}${ext}`),
    ...[".ts", ".tsx", ".js", ".jsx"].map((ext) => path.join(candidate, `index${ext}`)),
  ];
  return probes.find((probe) => fs.existsSync(probe) && fs.statSync(probe).isFile()) ?? null;
}

const SHARED_ADAPTERS: Record<string, string> = {
  "ui/src/i18n/index.ts": "mobile-rn/src/i18n.ts",
  "ui/src/lib/taskOrder.ts": "mobile-rn/src/list/taskOrder.ts",
};

function buildClosure() {
  const files = new Set<string>();
  const aliased = new Set<string>();
  const rawShared = new Set<string>();
  const queue = [...listSources(path.join(MOBILE_ROOT, "app")), ...listSources(path.join(MOBILE_ROOT, "src"))].filter((f) => !TEST_FILE.test(f));
  while (queue.length > 0) {
    const file = queue.pop();
    if (!file || files.has(file)) continue;
    files.add(file);
    for (const ref of importsFromSource(fs.readFileSync(file, "utf8"), file)) {
      if (ref.typeOnly) continue;
      const alias = ref.specifier.startsWith(".") ? null : aliasPatternFor(ref.specifier);
      if (!ref.specifier.startsWith(".") && !alias) continue;
      const target = ref.specifier.startsWith(".")
        ? fileAt(path.resolve(path.dirname(file), ref.specifier))
        : alias!.targets.map((t) => fileAt(path.resolve(MOBILE_ROOT, t.replace("*", alias!.star)))).find(Boolean) ?? null;
      if (!target) throw new Error(`KIN-MOBILE-001: ${repoPath(file)} imports ${ref.specifier}, which does not resolve`);
      if (alias) aliased.add(target);
      if (target.endsWith(".json")) continue;
      const rel = repoPath(target);
      if (rel.startsWith("ui/")) rawShared.add(target);
      const adapterRel = SHARED_ADAPTERS[rel];
      const adapter = adapterRel ? path.join(REPO_ROOT, adapterRel) : null;
      queue.push(adapter && fs.existsSync(adapter) ? adapter : target);
    }
  }
  return { files, aliased, rawShared };
}

const boundNames = (name: ts.BindingName): string[] =>
  ts.isIdentifier(name) ? [name.text] : name.elements.flatMap((el) => (ts.isBindingElement(el) ? boundNames(el.name) : []));

function functionScope(node: ts.SignatureDeclarationBase): Set<string> {
  const names = new Set<string>();
  if ((ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node)) && node.name) names.add(node.name.text);
  for (const tp of node.typeParameters ?? []) names.add(tp.name.text);
  for (const param of node.parameters) boundNames(param.name).forEach((n) => names.add(n));
  return names;
}

function blockScope(node: ts.SourceFile | ts.Block | ts.ModuleBlock): Set<string> {
  const names = new Set<string>();
  for (const stmt of node.statements) {
    if (ts.isVariableStatement(stmt)) stmt.declarationList.declarations.forEach((d) => boundNames(d.name).forEach((n) => names.add(n)));
    else if ((ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt) || ts.isEnumDeclaration(stmt)) && stmt.name) names.add(stmt.name.text);
  }
  return names;
}

const NAME_BINDING_PARENTS = [
  ts.isPropertyAssignment, ts.isPropertySignature, ts.isPropertyDeclaration,
  ts.isMethodDeclaration, ts.isMethodSignature, ts.isEnumMember,
  ts.isParameter, ts.isVariableDeclaration, ts.isBindingElement,
  ts.isFunctionDeclaration, ts.isFunctionExpression, ts.isClassDeclaration,
  ts.isTypeAliasDeclaration, ts.isInterfaceDeclaration, ts.isEnumDeclaration,
  ts.isTypeParameterDeclaration, ts.isImportSpecifier, ts.isImportClause,
] as const;

function isDeclaredOrLabel(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (!parent) return false;
  if ((ts.isPropertyAccessExpression(parent) && parent.name === node) || (ts.isQualifiedName(parent) && parent.right === node)) return true;
  if (ts.isBindingElement(parent) && parent.propertyName === node) return true;
  return NAME_BINDING_PARENTS.some((pred) => pred(parent) && parent.name === node);
}

export function domReferencesIn(source: string, file: string): string[] {
  const hits = new Set<string>();
  const visit = (node: ts.Node, scopes: readonly Set<string>[]): void => {
    if (ts.isIdentifier(node) && DOM_IDENTIFIERS.has(node.text) && !scopes.some((s) => s.has(node.text)) && !isDeclaredOrLabel(node)) hits.add(node.text);
    if (ts.isStringLiteral(node) && (node.text === "react-dom" || node.text.startsWith("react-dom/"))) hits.add("react-dom");
    const inner = ts.isFunctionLike(node)
      ? [...scopes, functionScope(node)]
      : ts.isBlock(node) || ts.isSourceFile(node) || ts.isModuleBlock(node)
        ? [...scopes, blockScope(node)]
        : scopes;
    ts.forEachChild(node, (child) => visit(child, inner));
  };
  visit(parse(file, source), []);
  return [...hits];
}

const domCache = new Map<string, string[]>();
const domReferences = (file: string): string[] => {
  const cached = domCache.get(file);
  if (cached) return cached;
  const result = domReferencesIn(fs.readFileSync(file, "utf8"), file);
  domCache.set(file, result);
  return result;
};

const ADR_NAMED_PATHS = [
  "ui/src/api/contract.ts",
  "ui/src/api/generated/openapi.ts",
  "ui/src/i18n/locales/en.ts",
  "ui/src/i18n/locales/zh.ts",
  "ui/src/i18n/index.ts",
  "ui/src/components/chat/transcriptProjection.ts",
  "ui/src/components/chat/eventMeta.ts",
  "ui/src/lib/",
];
const isAdrNamedSharedModule = (rel: string) => ADR_NAMED_PATHS.some((named) => (named.endsWith("/") ? rel.startsWith(named) : rel === named));
const closure = buildClosure();
const closureByRepoPath = new Map([...closure.files].map((file) => [repoPath(file), file] as const));

describe("KIN-MOBILE-001 R1 shared-import contract", () => {
  it("KIN-MOBILE-001: walks a closure that reaches a real shared module and carries no browser globals", () => {
    expect(closure.files.size).toBeGreaterThan(0);
    expect(closureByRepoPath.has("ui/src/i18n/locales/en.ts")).toBe(true);
    expect([...closure.files].flatMap((file) => domReferences(file).map((ref) => `${repoPath(file)} -> ${ref}`))).toEqual([]);
  });

  it.each([
    ["declared param", "function f(window: number) { return window + 1; }", "declared.ts", []],
    ["object/type labels", "const s = { window: 3 }; type C = { window: number };", "labels.ts", []],
    ["method body global", "const o = { window() { return window; } };", "method.ts", ["window"]],
    ["browser globals", 'const el = window; window.localStorage.getItem("a"); document.title = "x";', "globals.ts", ["document", "window"]],
  ] as const)("KIN-MOBILE-001: domReferencesIn handles %s", (_label, src, file, expected) => {
    expect(domReferencesIn(src, file).sort()).toEqual([...expected]);
  });

  it("KIN-MOBILE-001: the shared usage formatter imports nothing, so the RN typecheck stays light", () => {
    const file = path.join(REPO_ROOT, "ui/src/lib/usage.ts");
    expect(moduleSpecifiersIn(fs.readFileSync(file, "utf8"), file)).toEqual([]);
    expect(domReferences(file)).toEqual([]);
  });

  it("KIN-MOBILE-001: every aliased shared module and adapter is named in ADR 0036 and matches DOM shared modules", () => {
    const adr = fs.readFileSync(ADR_PATH, "utf8");
    for (const named of ADR_NAMED_PATHS) expect(adr).toContain(named);
    expect([...closure.aliased].map(repoPath).filter((rel) => rel.startsWith("ui/") && !isAdrNamedSharedModule(rel))).toEqual([]);
    const domShared = [...closure.rawShared].filter((file) => domReferences(file).length > 0).map(repoPath).sort();
    expect(Object.keys(SHARED_ADAPTERS).sort()).toEqual(domShared);
    for (const [shared, adapter] of Object.entries(SHARED_ADAPTERS)) {
      expect(fs.existsSync(path.join(REPO_ROOT, adapter))).toBe(true);
      expect(adr).toContain(shared);
      expect(adr).toContain(adapter);
    }
  });

  it("KIN-MOBILE-001: metro's resolver carries every adapter alias and passes through other modules", () => {
    expect(typeof metroConfig.resolver.resolveRequest).toBe("function");
    const resolveRequest = metroConfig.resolver.resolveRequest as unknown as (ctx: MetroContext, moduleName: string, platform: string) => MetroResolution | null;
    for (const [shared, adapter] of Object.entries(SHARED_ADAPTERS)) {
      const upstream: MetroResolution = { type: "sourceFile", filePath: path.join(REPO_ROOT, shared) };
      expect(resolveRequest({ resolveRequest: () => upstream }, shared, "ios")).toEqual({ type: "sourceFile", filePath: path.join(REPO_ROOT, adapter) });
    }
    const untouched: MetroResolution = { type: "sourceFile", filePath: path.join(REPO_ROOT, "ui/src/lib/phoneSessionBuckets.ts") };
    expect(resolveRequest({ resolveRequest: () => untouched }, "phoneSessionBuckets", "ios")).toEqual(untouched);
  });

  it("KIN-MOBILE-001: metro never offers a test file to the route context", () => {
    const blockList = metroConfig.resolver.blockList;
    const patterns = (Array.isArray(blockList) ? blockList : [blockList]).filter((e): e is RegExp => e instanceof RegExp);
    const blocked = (file: string): boolean => patterns.some((p) => p.test(file));
    const routeTests = listSources(path.join(MOBILE_ROOT, "app")).filter((file) => TEST_FILE.test(file));
    expect(routeTests.length).toBeGreaterThan(0);
    for (const file of routeTests) expect({ file: repoPath(file), blocked: blocked(file) }).toEqual({ file: repoPath(file), blocked: true });
    expect(blocked(path.join(MOBILE_ROOT, "app/list.tsx"))).toBe(false);
    expect(blocked(path.join(MOBILE_ROOT, "app/thread/[id].tsx"))).toBe(false);
  });
});
