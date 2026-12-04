import { ESLint, RuleTester } from "eslint";
import { fileURLToPath } from "node:url";
import tseslint from "typescript-eslint";
import { afterAll, describe, expect, it } from "vitest";
import kin from "./index.js";

RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;
RuleTester.afterAll = afterAll;

const tester = new RuleTester({
  languageOptions: {
    parser: tseslint.parser,
    parserOptions: { ecmaVersion: "latest", sourceType: "module", ecmaFeatures: { jsx: true } },
  },
});

const colours = [
  "bg", "blue", "blue-ink", "elevated", "fill", "focus-ring",
  "hairline", "hairline-strong", "muted", "on-brand", "text",
];

tester.run("no-undefined-token", kin.rules["no-undefined-token"], {
  valid: [
    'const a = "bg-kin-blue text-kin-muted";',
    "const a = `bg-kin-elevated/60 ${x}`;",
    'const a = "hover:bg-kin-blue/15 ring-kin-focus-ring";',
    'const a = "kin-btn kin-btn-primary";',
    'const a = "bg-[var(--kin-fill)] border-[var(--kin-hairline)]";',
    'const doc = "write bg-kin-* here";',
    'const C = () => <button className="bg-kin-blue text-kin-muted" />;',
    'const C = () => <button className={"bg-kin-blue"} />;',
    "const C = () => <button className={`bg-kin-elevated/60 ${x}`} />;",
    'const a = "border-t-kin-hairline-strong divide-x-kin-fill md:ring-kin-focus-ring";',
  ].map((code) => ({ code, options: [{ colours }] })),
  invalid: ([
    ['const a = "text-kin-primary";', "text-kin-primary"],
    ['const a = "bg-kin-purple text-kin-text";', "bg-kin-purple"],
    ["const a = `border-kin-hairline md:text-kin-tertiary`;", "text-kin-tertiary"],
    ['const a = "from-kin-nowhere";', "from-kin-nowhere"],
    ['const C = () => <button className="flex bg-kin-purple" />;', "bg-kin-purple"],
    ['const a = "text-kin-blue-foo";', "text-kin-blue-foo"],
    ['const a = "border-t-kin-nope";', "border-t-kin-nope"],
    ['const C = () => <button className={"bg-kin-purple"} />;', "bg-kin-purple"],
    ["const C = () => <button className={`bg-kin-nope`} />;", "bg-kin-nope"],
  ] as const).map(([code, name]) => ({
    code,
    options: [{ colours }],
    errors: [{ messageId: "undefined", data: { name } }],
  })),
});

const widths = [
  { axis: "max-w", name: "max-w-page", value: "920px" },
  { axis: "max-w", name: "max-w-menu", value: "240px" },
  { axis: "max-w", name: "max-w-sheet", value: "min(100%, 420px)" },
  { axis: "min-w", name: "min-w-menu", value: "168px" },
  { axis: "w", name: "w-rail", value: "300px" },
];

tester.run("no-arbitrary-literal", kin.rules["no-arbitrary-literal"], {
  valid: [
    'const a = "text-body text-hero";',
    'const a = "rounded-lg leading-prose tracking-label";',
    'const a = "max-w-[160px] min-h-[480px] gap-[3px] w-5 min-w-[44px]";',
    'const a = "max-w-[45%] sm:max-w-[18rem]";',
    'const a = "text-[var(--kin-text)]";',
    'const C = () => <div className="text-body leading-prose" />;',
  ].map((code) => ({ code, options: [{ widths }] })),
  invalid: [
    {
      code: 'const a = "text-[13px]";',
      errors: [{ message: "text-[13px] — a font size is one of the seven type roles in `design/type.ts` — `text-micro` through `text-hero`." }],
    },
    { code: 'const a = "rounded-[6px] px-3";', errors: [{ messageId: "offLadder" }] },
    { code: 'const a = "leading-[1.4] tracking-[0.02em]";', errors: [{ messageId: "offLadder" }, { messageId: "offLadder" }] },
    { code: 'const a = "rounded-t-[3px]";', errors: [{ messageId: "offLadder" }] },
    { code: 'const C = () => <div className="p-3 text-[13px]" />;', errors: [{ messageId: "offLadder" }] },
    { code: 'const C = () => <div className={"p-3 text-[13px]"} />;', errors: [{ messageId: "offLadder" }] },
    { code: "const C = () => <div className={`p-3 text-[13px]`} />;", errors: [{ messageId: "offLadder" }] },
    {
      code: 'const a = "mx-auto max-w-[920px] px-4";',
      errors: [{ message: "max-w-[920px] — this width already has a name: `max-w-page`. Use it, or add a step." }],
    },
    { code: 'const a = "max-w-[57.5rem]";', errors: [{ messageId: "named", data: { value: "max-w-[57.5rem]", name: "max-w-page" } }] },
    { code: 'const a = "sm:min-w-[168px]";', errors: [{ messageId: "named", data: { value: "min-w-[168px]", name: "min-w-menu" } }] },
    { code: 'const a = "max-w-[min(100%,420px)]";', errors: [{ messageId: "named", data: { value: "max-w-[min(100%,420px)]", name: "max-w-sheet" } }] },
    { code: 'const C = () => <div className={"w-[300px]"} />;', errors: [{ messageId: "named", data: { value: "w-[300px]", name: "w-rail" } }] },
    { code: "const C = () => <div className={`max-w-[240px] min-w-[168px]`} />;", errors: [{ messageId: "named" }, { messageId: "named" }] },
  ].map((c) => ({ ...c, options: [{ widths }] })),
});

tester.run("no-raw-button", kin.rules["no-raw-button"], {
  valid: [
    'const C = () => <Button type="button">Go</Button>;',
    'const doc = "a raw <button> is banned in added files";',
    "const C = () => <buttonish />;",
  ].map((code) => ({ code })),
  invalid: [
    'const C = () => <button type="button" />;',
    "const C = () => <div><button /></div>;",
  ].map((code) => ({ code, errors: [{ messageId: "raw" }] })),
});

tester.run("no-create-portal", kin.rules["no-create-portal"], {
  valid: [
    'import { createRoot } from "react-dom/client"; createRoot(el);',
    "overlay.createPortal(el, root);",
    "function C(createPortal) { return createPortal(el, root); }",
    'import ReactDOM from "react-dom"; function C(ReactDOM) { return ReactDOM.createPortal(el, root); }',
    'import { default as ReactDOM } from "react-dom"; function C(ReactDOM) { return ReactDOM.createPortal(el, root); }',
    'import { createPortal as portal } from "react-dom"; function C(portal) { return portal(el, root); }',
    'const doc = "createPortal(…) is the old overlay path";',
  ].map((code) => ({ code })),
  invalid: [
    'import { createPortal } from "react-dom"; createPortal(el, root);',
    'import { createPortal as portal } from "react-dom"; portal(el, root);',
    'import * as ReactDOM from "react-dom"; ReactDOM.createPortal(el, root);',
    'import { default as ReactDOM } from "react-dom"; ReactDOM.createPortal(el, root);',
    'import ReactDOM from "react-dom"; ReactDOM["createPortal"](el, root);',
    'const C = () => createPortal(el, root); import { createPortal } from "react-dom";',
    "createPortal(el, root);",
  ].map((code) => ({ code, errors: [{ messageId: "portal" }] })),
});

tester.run("no-arbitrary-z-index", kin.rules["no-arbitrary-z-index"], {
  valid: [
    'const a = "z-0 z-10 z-20 z-50 -z-10";',
    'const a = "w-[50] top-[10px] text-[13px] z-10";',
    'const a = "z-[var(--kin-layer)]";',
    "// z-[9999] in a comment is prose",
  ].map((code) => ({ code })),
  invalid: ([
    ['const a = "z-[50]";', 1],
    ['const a = "md:z-[9999]";', 1],
    ['const a = "-z-[10]";', 1],
    ['const a = "hover:-z-[10]";', 1],
    ['const a = "z-[+9999]";', 1],
    ['const a = "md:z-[+10]";', 1],
    ["const C = () => <div className={`-z-[3] ${x}`} />;", 1],
    ['const a = "z-[100] -z-[200]";', 2],
  ] as const).map(([code, count]) => ({
    code,
    errors: Array.from({ length: count }, () => ({ messageId: "arbitrary" })),
  })),
});

tester.run("no-legacy-class", kin.rules["no-legacy-class"], {
  valid: ([
    ["a colour class is not a component class", 'const c = "bg-kin-blue";'],
    ["kin-input is a different legacy vocabulary", 'const c = "kin-input";'],
    ["a longer word is not kin-btn", 'const c = "kin-btns";'],
    ["a prefixed word is not kin-btn", 'const c = "my-kin-btn";'],
    ["prose without the class", 'const c = "the shared button vocabulary";'],
  ] as const).map(([name, code]) => ({ name, code })),
  invalid: ([
    ["a variant class", 'const c = "kin-btn-primary";', "kin-btn-primary"],
    ["the base class", 'const c = "kin-btn";', "kin-btn"],
    ["the class inside a longer class list", 'const c = "inline-flex kin-btn-deny items-center";', "kin-btn-deny"],
    ["the class in a JSX attribute", 'const C = () => <button className="kin-btn-approve" />;', "kin-btn-approve"],
    ["the class in a template quasi", "const c = `kin-btn-secondary ${x}`;", "kin-btn-secondary"],
  ] as const).map(([name, code, cls]) => ({
    name,
    code,
    errors: [{ messageId: "legacy", data: { name: cls } }],
  })),
});

tester.run("no-raw-overlay-role", kin.rules["no-raw-overlay-role"], {
  valid: ([
    ["status is not an overlay role", 'const C = () => <div role="status" />;'],
    ["alert is not an overlay role", 'const C = () => <div role="alert" />;'],
    ["button is a control role", 'const C = () => <div role="button" />;'],
    ["radiogroup is a grouped control role", 'const C = () => <div role="radiogroup" />;'],
    ["alertdialog is deliberately not in scope", 'const C = () => <div role="alertdialog" />;'],
    ["aria-haspopup names the popup, not the role", 'const C = () => <div aria-haspopup="dialog" />;'],
    ["a computed role is out of scope", "const C = () => <div role={role} />;"],
  ] as const).map(([name, code]) => ({ name, code })),
  invalid: ([
    ["dialog", 'const C = () => <div role="dialog" />;', "dialog"],
    ["menu", 'const C = () => <div role="menu" />;', "menu"],
    ["tab", 'const C = () => <div role="tab" />;', "tab"],
    ["listbox", 'const C = () => <div role="listbox" />;', "listbox"],
    ["a literal in an expression container is still a literal", 'const C = () => <div role={"dialog"} />;', "dialog"],
  ] as const).map(([name, code, role]) => ({
    name,
    code,
    errors: [{ messageId: "raw", data: { role } }],
  })),
});

const uiRoot = fileURLToPath(new URL("../", import.meta.url));
const makeEslint = (guard = false) => new ESLint({
  cwd: uiRoot,
  ...(guard ? { overrideConfigFile: fileURLToPath(new URL("../eslint.guard.config.js", import.meta.url)) } : {}),
});

async function expectNoFindings(eslint: ESLint, source: string, paths: string[]) {
  for (const filePath of paths) {
    const [result] = await eslint.lintText(source, { filePath: `${uiRoot}${filePath}` });
    expect({
      filePath,
      findings: result.messages.filter((m) => m.ruleId !== null).map((m) => m.ruleId),
    }).toEqual({ filePath, findings: [] });
  }
}

describe("eslint.config.js", () => {
  const source = 'export const Fixture = () => <div className="kin-btn-primary" role="dialog" />;';

  it("bans a kin-btn class and a raw overlay role in an ordinary component", async () => {
    const [result] = await makeEslint().lintText(source, { filePath: `${uiRoot}src/components/Fixture.tsx` });
    expect(result.messages.map((m) => m.ruleId).sort()).toEqual(["kin/no-legacy-class", "kin/no-raw-overlay-role"]);
  });

  it("exempts the facade and test sources from the new bans", async () => {
    await expectNoFindings(makeEslint(), source, ["src/components/ui/Fixture.tsx", "src/Fixture.test.tsx"]);
  });
});

describe("eslint.guard.config.js", () => {
  it("accepts a react-hooks disable directive and still reports the bans", async () => {
    const [result] = await makeEslint(true).lintText(
      [
        'import { useEffect } from "react";',
        "export function C() {",
        "  // eslint-disable-next-line react-hooks/exhaustive-deps",
        "  const value = 1;",
        "  useEffect(() => {}, [value]);",
        '  return <button type="button">go</button>;',
        "}",
      ].join("\n"),
      { filePath: `${uiRoot}src/components/Fixture.tsx` },
    );
    expect(result.messages.map((m) => m.ruleId)).toEqual(["kin/no-raw-button"]);
  });

  it("applies facade, test, and generated source exemptions globally", async () => {
    await expectNoFindings(
      makeEslint(true),
      'export const C = () => <button type="button">go</button>;',
      ["src/components/ui/Fixture.tsx", "src/Fixture.test.tsx", "src/api/generated/Fixture.tsx"],
    );
  });
});
