import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "@jest/globals";
import * as ts from "typescript";
import metroConfig from "../../metro.config.js";

const MOBILE_ROOT = path.resolve(__dirname, "../..");
const REPO_ROOT = path.resolve(MOBILE_ROOT, "..");
const TSCONFIG_PATH = path.join(MOBILE_ROOT, "tsconfig.json");
const ADR_PATH = path.join(
  REPO_ROOT,
  "docs/adr/0036-rn-client-layout-shared-ts-and-light-gate.md",
);

const SOURCE_FILE = /\.(ts|tsx|js|jsx)$/;
const TEST_FILE = /\.(test|spec)\.[cm]?[jt]sx?$/;
const DOM_IDENTIFIERS = new Set(["window", "document", "localStorage", "sessionStorage"]);

type ImportRef = { specifier: string; typeOnly: boolean };
type Closure = {
  files: Set<string>;
  aliased: Set<string>;
  /** Every `ui/` module reached before any adapter substitution. */
  rawShared: Set<string>;
};

/** The slice of Metro's resolver result this contract asserts on. */
type MetroResolution = { type: string; filePath: string };
/** The slice of Metro's resolution context `metro.config.js` reads. */
type MetroResolutionContext = {
  resolveRequest: (
    context: MetroResolutionContext,
    moduleName: string,
    platform: string,
  ) => MetroResolution;
};

function repoPath(file: string): string {
  return path.relative(REPO_ROOT, file).split(path.sep).join("/");
}

function listSources(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const found: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === ".expo") continue;
      found.push(...listSources(abs));
    } else if (entry.isFile() && SOURCE_FILE.test(entry.name)) {
      found.push(abs);
    }
  }
  return found;
}

function scriptKind(file: string): ts.ScriptKind {
  if (file.endsWith(".tsx")) return ts.ScriptKind.TSX;
  if (file.endsWith(".jsx")) return ts.ScriptKind.JSX;
  if (file.endsWith(".js")) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

function parse(file: string): ts.SourceFile {
  return ts.createSourceFile(
    file,
    fs.readFileSync(file, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    scriptKind(file),
  );
}

function importsOf(file: string): ImportRef[] {
  const refs: ImportRef[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      const clause = node.importClause;
      const bindings = clause?.namedBindings;
      const allNamedTypeOnly =
        clause !== undefined &&
        clause.name === undefined &&
        bindings !== undefined &&
        ts.isNamedImports(bindings) &&
        bindings.elements.length > 0 &&
        bindings.elements.every((element) => element.isTypeOnly);
      refs.push({
        specifier: node.moduleSpecifier.text,
        typeOnly: clause?.isTypeOnly === true || allNamedTypeOnly,
      });
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      refs.push({ specifier: node.moduleSpecifier.text, typeOnly: node.isTypeOnly });
    } else if (ts.isCallExpression(node) && node.arguments.length === 1) {
      const argument = node.arguments[0];
      if (ts.isStringLiteral(argument)) {
        const callee = node.expression;
        const isDynamicImport = callee.kind === ts.SyntaxKind.ImportKeyword;
        const isRequire = ts.isIdentifier(callee) && callee.text === "require";
        if (isDynamicImport || isRequire) {
          refs.push({ specifier: argument.text, typeOnly: false });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(parse(file));
  return refs;
}

const tsconfig = JSON.parse(fs.readFileSync(TSCONFIG_PATH, "utf8")) as {
  compilerOptions?: { paths?: Record<string, string[]> };
};
const aliasPaths = tsconfig.compilerOptions?.paths ?? {};

/** The `*` pattern in the tsconfig paths map that matches this specifier. */
function aliasPatternFor(specifier: string): {
  pattern: string;
  targets: string[];
  star: string;
} | null {
  for (const [pattern, targets] of Object.entries(aliasPaths)) {
    const starIndex = pattern.indexOf("*");
    if (starIndex === -1) {
      if (specifier === pattern) return { pattern, targets, star: "" };
      continue;
    }
    const prefix = pattern.slice(0, starIndex);
    const suffix = pattern.slice(starIndex + 1);
    if (!specifier.startsWith(prefix) || !specifier.endsWith(suffix)) continue;
    return {
      pattern,
      targets,
      star: specifier.slice(prefix.length, specifier.length - suffix.length),
    };
  }
  return null;
}

function fileAt(candidate: string): string | null {
  const probes = [
    candidate,
    `${candidate}.ts`,
    `${candidate}.tsx`,
    `${candidate}.js`,
    `${candidate}.jsx`,
    `${candidate}.json`,
  ];
  for (const probe of probes) {
    if (fs.existsSync(probe) && fs.statSync(probe).isFile()) return probe;
  }
  for (const ext of [".ts", ".tsx", ".js", ".jsx"]) {
    const index = path.join(candidate, `index${ext}`);
    if (fs.existsSync(index) && fs.statSync(index).isFile()) return index;
  }
  return null;
}

function resolveAlias(specifier: string): string | null {
  const match = aliasPatternFor(specifier);
  if (!match) return null;
  for (const target of match.targets) {
    const resolved = fileAt(path.resolve(MOBILE_ROOT, target.replace("*", match.star)));
    if (resolved) return resolved;
  }
  return null;
}

function resolveRelative(fromFile: string, specifier: string): string | null {
  return fileAt(path.resolve(path.dirname(fromFile), specifier));
}

function buildClosure(): Closure {
  const files = new Set<string>();
  const aliased = new Set<string>();
  const rawShared = new Set<string>();
  const queue = [
    ...listSources(path.join(MOBILE_ROOT, "app")),
    ...listSources(path.join(MOBILE_ROOT, "src")),
  ].filter((file) => !TEST_FILE.test(file));

  while (queue.length > 0) {
    const file = queue.pop();
    if (file === undefined || files.has(file)) continue;
    files.add(file);

    for (const ref of importsOf(file)) {
      if (ref.typeOnly) continue;
      let target: string | null = null;
      if (ref.specifier.startsWith(".")) {
        target = resolveRelative(file, ref.specifier);
        if (!target) {
          throw new Error(
            `KIN-MOBILE-001: ${repoPath(file)} imports ${ref.specifier}, which does not resolve`,
          );
        }
      } else if (aliasPatternFor(ref.specifier)) {
        target = resolveAlias(ref.specifier);
        if (!target) {
          throw new Error(
            `KIN-MOBILE-001: ${repoPath(file)} imports ${ref.specifier}; no tsconfig alias target`,
          );
        }
        aliased.add(target);
      } else {
        // A bare package import is resolved by Metro from node_modules, not here.
        continue;
      }
      if (target.endsWith(".json")) continue;
      const relTarget = repoPath(target);
      if (relTarget.startsWith("ui/")) rawShared.add(target);
      const adapterRel = SHARED_ADAPTERS[relTarget];
      if (adapterRel) {
        const adapter = path.join(REPO_ROOT, adapterRel);
        if (fs.existsSync(adapter)) {
          queue.push(adapter);
          continue;
        }
      }
      queue.push(target);
    }
  }

  return { files, aliased, rawShared };
}

const domCache = new Map<string, string[]>();

/** The names a binding pattern declares: `x`, `{ a, b: c }`, `[d]`. */
function boundNames(name: ts.BindingName): string[] {
  if (ts.isIdentifier(name)) return [name.text];
  const names: string[] = [];
  for (const element of name.elements) {
    if (ts.isBindingElement(element)) names.push(...boundNames(element.name));
  }
  return names;
}

/** The names a function-like node binds for its body (its parameters, name, type parameters). */
function functionScope(node: ts.SignatureDeclarationBase): Set<string> {
  const names = new Set<string>();
  if (
    (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node)) &&
    node.name !== undefined
  ) {
    names.add(node.name.text);
  }
  for (const typeParameter of node.typeParameters ?? []) names.add(typeParameter.name.text);
  for (const parameter of node.parameters) {
    for (const name of boundNames(parameter.name)) names.add(name);
  }
  return names;
}

/** The names a block declares for itself (hoisted enough for a lexical guard). */
function blockScope(node: ts.SourceFile | ts.Block | ts.ModuleBlock): Set<string> {
  const names = new Set<string>();
  for (const statement of node.statements) {
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        for (const name of boundNames(declaration.name)) names.add(name);
      }
    } else if (
      (ts.isFunctionDeclaration(statement) ||
        ts.isClassDeclaration(statement) ||
        ts.isEnumDeclaration(statement)) &&
      statement.name !== undefined
    ) {
      names.add(statement.name.text);
    }
  }
  return names;
}

function isDeclaredOrLabel(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (parent === undefined) return false;

  if (
    ((ts.isPropertyAssignment(parent) ||
      ts.isPropertySignature(parent) ||
      ts.isPropertyDeclaration(parent) ||
      ts.isMethodDeclaration(parent) ||
      ts.isMethodSignature(parent) ||
      ts.isEnumMember(parent)) &&
      parent.name === node) ||
    (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
    (ts.isQualifiedName(parent) && parent.right === node)
  ) {
    return true;
  }

  if (
    (ts.isParameter(parent) ||
      ts.isVariableDeclaration(parent) ||
      ts.isBindingElement(parent) ||
      ts.isFunctionDeclaration(parent) ||
      ts.isFunctionExpression(parent) ||
      ts.isClassDeclaration(parent) ||
      ts.isTypeAliasDeclaration(parent) ||
      ts.isInterfaceDeclaration(parent) ||
      ts.isEnumDeclaration(parent) ||
      ts.isTypeParameterDeclaration(parent) ||
      ts.isImportSpecifier(parent) ||
      ts.isImportClause(parent)) &&
    parent.name === node
  ) {
    return true;
  }
  return ts.isBindingElement(parent) && parent.propertyName === node;
}

export function domReferencesIn(source: string, file: string): string[] {
  const hits = new Set<string>();
  const visit = (node: ts.Node, scopes: readonly Set<string>[]): void => {
    if (ts.isIdentifier(node) && DOM_IDENTIFIERS.has(node.text)) {
      const locallyBound = scopes.some((scope) => scope.has(node.text));
      if (!locallyBound && !isDeclaredOrLabel(node)) hits.add(node.text);
    }
    if (
      ts.isStringLiteral(node) &&
      (node.text === "react-dom" || node.text.startsWith("react-dom/"))
    ) {
      hits.add("react-dom");
    }
    let inner = scopes;
    if (ts.isFunctionLike(node)) {
      inner = [...scopes, functionScope(node)];
    } else if (ts.isBlock(node) || ts.isSourceFile(node) || ts.isModuleBlock(node)) {
      inner = [...scopes, blockScope(node)];
    }
    ts.forEachChild(node, (child) => visit(child, inner));
  };
  visit(
    ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, scriptKind(file)),
    [],
  );
  return [...hits];
}

function domReferences(file: string): string[] {
  const cached = domCache.get(file);
  if (cached) return cached;

  const result = domReferencesIn(fs.readFileSync(file, "utf8"), file);
  domCache.set(file, result);
  return result;
}

export function moduleSpecifiersIn(source: string, file: string): string[] {
  const specifiers: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      specifiers.push(node.moduleSpecifier.text);
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      specifiers.push(node.moduleSpecifier.text);
    } else if (
      ts.isImportTypeNode(node) &&
      ts.isLiteralTypeNode(node.argument) &&
      ts.isStringLiteral(node.argument.literal)
    ) {
      specifiers.push(node.argument.literal.text);
    } else if (
      ts.isCallExpression(node) &&
      node.arguments.length === 1 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      const callee = node.expression;
      const isDynamicImport = callee.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(callee) && callee.text === "require";
      if (isDynamicImport || isRequire) specifiers.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(
    ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, scriptKind(file)),
  );
  return specifiers;
}

/** The shared modules ADR 0036 §2 names as importable in place. */
function isAdrNamedSharedModule(rel: string): boolean {
  return (
    rel === "ui/src/api/contract.ts" ||
    rel === "ui/src/api/generated/openapi.ts" ||
    rel === "ui/src/i18n/locales/en.ts" ||
    rel === "ui/src/i18n/locales/zh.ts" ||
    rel === "ui/src/i18n/index.ts" ||
    rel === "ui/src/components/chat/transcriptProjection.ts" ||
    rel === "ui/src/components/chat/eventMeta.ts" ||
    rel.startsWith("ui/src/lib/")
  );
}

/** Literal paths the ADR must keep naming, so this list cannot drift from it. */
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

const SHARED_ADAPTERS: Record<string, string> = {
  "ui/src/i18n/index.ts": "mobile-rn/src/i18n.ts",
  "ui/src/lib/taskOrder.ts": "mobile-rn/src/list/taskOrder.ts",
};

const closure = buildClosure();
const closureByRepoPath = new Map(
  [...closure.files].map((file) => [repoPath(file), file] as const),
);

describe("KIN-MOBILE-001 R1 shared-import contract", () => {
  it("KIN-MOBILE-001: walks a closure that reaches a real shared module", () => {
    expect(closure.files.size).toBeGreaterThan(0);
    expect(closureByRepoPath.has("ui/src/i18n/locales/en.ts")).toBe(true);
  });

  it("KIN-MOBILE-001: no module in the RN closure references a browser global", () => {
    const violations = [...closure.files].flatMap((file) =>
      domReferences(file).map((ref) => `${repoPath(file)} -> ${ref}`),
    );
    expect(violations).toEqual([]);
  });

  it("KIN-MOBILE-001: a name that declares or labels is not a browser global", () => {
    expect(
      domReferencesIn("function f(window: number) { return window + 1; }", "declared.ts"),
    ).toEqual([]);
    // An object key and a type property are labels.
    expect(
      domReferencesIn("const s = { window: 3 }; type C = { window: number };", "labels.ts"),
    ).toEqual([]);
    expect(
      domReferencesIn("const o = { window() { return window; } };", "method.ts"),
    ).toEqual(["window"]);

    const used = domReferencesIn(
      'const el = window; window.localStorage.getItem("a"); document.title = "x";',
      "globals.ts",
    );
    expect([...used].sort()).toEqual(["document", "window"]);
  });

  it("KIN-MOBILE-001: the shared usage formatter imports nothing, so the RN typecheck stays light", () => {
    const file = path.join(REPO_ROOT, "ui/src/lib/usage.ts");
    const source = fs.readFileSync(file, "utf8");
    expect(moduleSpecifiersIn(source, file)).toEqual([]);
    expect(domReferences(file)).toEqual([]);
  });

  it("KIN-MOBILE-001: every aliased shared module is named in ADR 0036", () => {
    const adr = fs.readFileSync(ADR_PATH, "utf8");
    for (const named of ADR_NAMED_PATHS) {
      expect(adr).toContain(named);
    }

    const unnamed = [...closure.aliased]
      .map(repoPath)
      .filter((rel) => rel.startsWith("ui/") && !isAdrNamedSharedModule(rel));
    expect(unnamed).toEqual([]);
  });

  it("KIN-MOBILE-001: adapter aliases equal the DOM-carrying shared modules", () => {
    const adr = fs.readFileSync(ADR_PATH, "utf8");
    const domShared = [...closure.rawShared]
      .filter((file) => domReferences(file).length > 0)
      .map(repoPath)
      .sort();
    const adapters = Object.keys(SHARED_ADAPTERS).sort();

    expect(adapters).toEqual(domShared);

    for (const [shared, adapter] of Object.entries(SHARED_ADAPTERS)) {
      expect(fs.existsSync(path.join(REPO_ROOT, adapter))).toBe(true);
      expect(adr).toContain(shared);
      expect(adr).toContain(adapter);
    }
  });

  it("KIN-MOBILE-001: metro's resolver carries every adapter alias", () => {
    expect(typeof metroConfig.resolver.resolveRequest).toBe("function");
    const resolveRequest = metroConfig.resolver.resolveRequest as unknown as (
      context: MetroResolutionContext,
      moduleName: string,
      platform: string,
    ) => MetroResolution | null;

    for (const [shared, adapter] of Object.entries(SHARED_ADAPTERS)) {
      const upstream: MetroResolution = {
        type: "sourceFile",
        filePath: path.join(REPO_ROOT, shared),
      };
      const context: MetroResolutionContext = {
        resolveRequest: () => upstream,
      };
      expect(resolveRequest(context, shared, "ios")).toEqual({
        type: "sourceFile",
        filePath: path.join(REPO_ROOT, adapter),
      });
    }

    // A shared module that is not an adapter seam is passed through unchanged.
    const untouched: MetroResolution = {
      type: "sourceFile",
      filePath: path.join(REPO_ROOT, "ui/src/lib/phoneSessionBuckets.ts"),
    };
    const context: MetroResolutionContext = {
      resolveRequest: () => untouched,
    };
    expect(resolveRequest(context, "phoneSessionBuckets", "ios")).toEqual(
      untouched,
    );
  });

  it("KIN-MOBILE-001: metro never offers a test file to the route context", () => {
    const blockList = metroConfig.resolver.blockList;
    const patterns = (Array.isArray(blockList) ? blockList : [blockList]).filter(
      (entry): entry is RegExp => entry instanceof RegExp,
    );
    const blocked = (file: string): boolean =>
      patterns.some((pattern) => pattern.test(file));

    const routeTests = listSources(path.join(MOBILE_ROOT, "app")).filter((file) =>
      TEST_FILE.test(file),
    );
    expect(routeTests.length).toBeGreaterThan(0);
    for (const file of routeTests) {
      expect({ file: repoPath(file), blocked: blocked(file) }).toEqual({
        file: repoPath(file),
        blocked: true,
      });
    }

    expect(blocked(path.join(MOBILE_ROOT, "app/list.tsx"))).toBe(false);
    expect(blocked(path.join(MOBILE_ROOT, "app/thread/[id].tsx"))).toBe(false);
  });
});
