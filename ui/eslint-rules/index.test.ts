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
  "bg",
  "blue",
  "blue-ink",
  "elevated",
  "fill",
  "focus-ring",
  "hairline",
  "hairline-strong",
  "muted",
  "on-brand",
  "text",
];

tester.run("no-undefined-token", kin.rules["no-undefined-token"], {
  valid: [
    { code: 'const a = "bg-kin-blue text-kin-muted";', options: [{ colours }] },
    { code: "const a = `bg-kin-elevated/60 ${x}`;", options: [{ colours }] },
    { code: 'const a = "hover:bg-kin-blue/15 ring-kin-focus-ring";', options: [{ colours }] },
    { code: 'const a = "kin-btn kin-btn-primary";', options: [{ colours }] },
    {
      code: 'const a = "bg-[var(--kin-fill)] border-[var(--kin-hairline)]";',
      options: [{ colours }],
    },
    // A dead name in prose is not a call site.
    { code: 'const doc = "write bg-kin-* here";', options: [{ colours }] },
    {
      code: 'const C = () => <button className="bg-kin-blue text-kin-muted" />;',
      options: [{ colours }],
    },
    { code: 'const C = () => <button className={"bg-kin-blue"} />;', options: [{ colours }] },
    {
      code: "const C = () => <button className={`bg-kin-elevated/60 ${x}`} />;",
      options: [{ colours }],
    },
    {
      code: 'const a = "border-t-kin-hairline-strong divide-x-kin-fill md:ring-kin-focus-ring";',
      options: [{ colours }],
    },
  ],
  invalid: [
    {
      code: 'const a = "text-kin-primary";',
      options: [{ colours }],
      errors: [{ messageId: "undefined", data: { name: "text-kin-primary" } }],
    },
    {
      // The shape the guard caught in S4: `purple` was never a colour.
      code: 'const a = "bg-kin-purple text-kin-text";',
      options: [{ colours }],
      errors: [{ messageId: "undefined", data: { name: "bg-kin-purple" } }],
    },
    {
      code: "const a = `border-kin-hairline md:text-kin-tertiary`;",
      options: [{ colours }],
      errors: [{ messageId: "undefined", data: { name: "text-kin-tertiary" } }],
    },
    {
      code: 'const a = "from-kin-nowhere";',
      options: [{ colours }],
      errors: [{ messageId: "undefined", data: { name: "from-kin-nowhere" } }],
    },
    {
      // The spelling the rule used to be blind to.
      code: 'const C = () => <button className="flex bg-kin-purple" />;',
      options: [{ colours }],
      errors: [{ messageId: "undefined", data: { name: "bg-kin-purple" } }],
    },
    {
      code: 'const a = "text-kin-blue-foo";',
      options: [{ colours }],
      errors: [{ messageId: "undefined", data: { name: "text-kin-blue-foo" } }],
    },
    {
      code: 'const a = "border-t-kin-nope";',
      options: [{ colours }],
      errors: [{ messageId: "undefined", data: { name: "border-t-kin-nope" } }],
    },
    {
      code: 'const C = () => <button className={"bg-kin-purple"} />;',
      options: [{ colours }],
      errors: [{ messageId: "undefined", data: { name: "bg-kin-purple" } }],
    },
    {
      code: "const C = () => <button className={`bg-kin-nope`} />;",
      options: [{ colours }],
      errors: [{ messageId: "undefined", data: { name: "bg-kin-nope" } }],
    },
  ],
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
    { code: 'const a = "text-body text-hero";', options: [{ widths }] },
    { code: 'const a = "rounded-lg leading-prose tracking-label";', options: [{ widths }] },
    {
      code: 'const a = "max-w-[160px] min-h-[480px] gap-[3px] w-5 min-w-[44px]";',
      options: [{ widths }],
    },
    { code: 'const a = "max-w-[45%] sm:max-w-[18rem]";', options: [{ widths }] },
    // A `var()` is a token, and the axes that take one are read by name.
    { code: 'const a = "text-[var(--kin-text)]";', options: [{ widths }] },
    { code: 'const C = () => <div className="text-body leading-prose" />;', options: [{ widths }] },
  ],
  invalid: [
    {
      code: 'const a = "text-[13px]";',
      options: [{ widths }],
      errors: [
        {
          message:
            "text-[13px] — a font size is one of the seven type roles in `design/type.ts` — `text-micro` through `text-hero`.",
        },
      ],
    },
    {
      code: 'const a = "rounded-[6px] px-3";',
      options: [{ widths }],
      errors: [{ messageId: "offLadder" }],
    },
    {
      code: 'const a = "leading-[1.4] tracking-[0.02em]";',
      options: [{ widths }],
      errors: [{ messageId: "offLadder" }, { messageId: "offLadder" }],
    },
    {
      // The side-lettered form is the same axis.
      code: 'const a = "rounded-t-[3px]";',
      options: [{ widths }],
      errors: [{ messageId: "offLadder" }],
    },
    {
      code: 'const C = () => <div className="p-3 text-[13px]" />;',
      options: [{ widths }],
      errors: [{ messageId: "offLadder" }],
    },
    // Both other spellings, failing — see the note in the rule above.
    {
      code: 'const C = () => <div className={"p-3 text-[13px]"} />;',
      options: [{ widths }],
      errors: [{ messageId: "offLadder" }],
    },
    {
      code: "const C = () => <div className={`p-3 text-[13px]`} />;",
      options: [{ widths }],
      errors: [{ messageId: "offLadder" }],
    },
    {
      code: 'const a = "mx-auto max-w-[920px] px-4";',
      options: [{ widths }],
      errors: [
        {
          message:
            "max-w-[920px] — this width already has a name: `max-w-page`. Use it, or add a step.",
        },
      ],
    },
    {
      code: 'const a = "max-w-[57.5rem]";',
      options: [{ widths }],
      errors: [{ messageId: "named", data: { value: "max-w-[57.5rem]", name: "max-w-page" } }],
    },
    // A variant prefix is not a different value.
    {
      code: 'const a = "sm:min-w-[168px]";',
      options: [{ widths }],
      errors: [{ messageId: "named", data: { value: "min-w-[168px]", name: "min-w-menu" } }],
    },
    // A config value with a space in it, written the way a class has to be.
    {
      code: 'const a = "max-w-[min(100%,420px)]";',
      options: [{ widths }],
      errors: [
        { messageId: "named", data: { value: "max-w-[min(100%,420px)]", name: "max-w-sheet" } },
      ],
    },
    {
      code: 'const C = () => <div className={"w-[300px]"} />;',
      options: [{ widths }],
      errors: [{ messageId: "named", data: { value: "w-[300px]", name: "w-rail" } }],
    },
    {
      code: "const C = () => <div className={`max-w-[240px] min-w-[168px]`} />;",
      options: [{ widths }],
      errors: [{ messageId: "named" }, { messageId: "named" }],
    },
  ],
});

tester.run("no-raw-button", kin.rules["no-raw-button"], {
  valid: [
    { code: 'const C = () => <Button type="button">Go</Button>;' },
    { code: 'const doc = "a raw <button> is banned in added files";' },
    { code: "const C = () => <buttonish />;" },
  ],
  invalid: [
    { code: 'const C = () => <button type="button" />;', errors: [{ messageId: "raw" }] },
    { code: "const C = () => <div><button /></div>;", errors: [{ messageId: "raw" }] },
  ],
});

tester.run("no-create-portal", kin.rules["no-create-portal"], {
  valid: [
    { code: 'import { createRoot } from "react-dom/client"; createRoot(el);' },
    // A member on an unresolved object is somebody else's method.
    { code: "overlay.createPortal(el, root);" },
    { code: "function C(createPortal) { return createPortal(el, root); }" },
    {
      code: 'import ReactDOM from "react-dom"; function C(ReactDOM) { return ReactDOM.createPortal(el, root); }',
    },
    // The same shadowing, with the default export imported by name.
    {
      code: 'import { default as ReactDOM } from "react-dom"; function C(ReactDOM) { return ReactDOM.createPortal(el, root); }',
    },
    {
      code: 'import { createPortal as portal } from "react-dom"; function C(portal) { return portal(el, root); }',
    },
    { code: 'const doc = "createPortal(…) is the old overlay path";' },
  ],
  invalid: [
    {
      code: 'import { createPortal } from "react-dom"; createPortal(el, root);',
      errors: [{ messageId: "portal" }],
    },
    {
      code: 'import { createPortal as portal } from "react-dom"; portal(el, root);',
      errors: [{ messageId: "portal" }],
    },
    {
      code: 'import * as ReactDOM from "react-dom"; ReactDOM.createPortal(el, root);',
      errors: [{ messageId: "portal" }],
    },
    // `{ default as ReactDOM }` is the default import written the long way.
    {
      code: 'import { default as ReactDOM } from "react-dom"; ReactDOM.createPortal(el, root);',
      errors: [{ messageId: "portal" }],
    },
    {
      code: 'import ReactDOM from "react-dom"; ReactDOM["createPortal"](el, root);',
      errors: [{ messageId: "portal" }],
    },
    // The import may be written after the call; scope resolution still sees it.
    {
      code: 'const C = () => createPortal(el, root); import { createPortal } from "react-dom";',
      errors: [{ messageId: "portal" }],
    },
    // No visible import: in this ESM tree the only sensible source is react-dom.
    { code: "createPortal(el, root);", errors: [{ messageId: "portal" }] },
  ],
});

tester.run("no-arbitrary-z-index", kin.rules["no-arbitrary-z-index"], {
  valid: [
    { code: 'const a = "z-0 z-10 z-20 z-50 -z-10";' },
    { code: 'const a = "w-[50] top-[10px] text-[13px] z-10";' },
    { code: 'const a = "z-[var(--kin-layer)]";' },
    { code: "// z-[9999] in a comment is prose" },
  ],
  invalid: [
    { code: 'const a = "z-[50]";', errors: [{ messageId: "arbitrary" }] },
    { code: 'const a = "md:z-[9999]";', errors: [{ messageId: "arbitrary" }] },
    // Tailwind's negative spelling, plain and behind a variant.
    { code: 'const a = "-z-[10]";', errors: [{ messageId: "arbitrary" }] },
    { code: 'const a = "hover:-z-[10]";', errors: [{ messageId: "arbitrary" }] },
    // A signed value is the same invented step, whichever sign it carries.
    { code: 'const a = "z-[+9999]";', errors: [{ messageId: "arbitrary" }] },
    { code: 'const a = "md:z-[+10]";', errors: [{ messageId: "arbitrary" }] },
    {
      code: "const C = () => <div className={`-z-[3] ${x}`} />;",
      errors: [{ messageId: "arbitrary" }],
    },
    {
      code: 'const a = "z-[100] -z-[200]";',
      errors: [{ messageId: "arbitrary" }, { messageId: "arbitrary" }],
    },
  ],
});

tester.run("no-legacy-class", kin.rules["no-legacy-class"], {
  valid: [
    { name: "a colour class is not a component class", code: 'const c = "bg-kin-blue";' },
    { name: "kin-input is a different legacy vocabulary", code: 'const c = "kin-input";' },
    { name: "a longer word is not kin-btn", code: 'const c = "kin-btns";' },
    { name: "a prefixed word is not kin-btn", code: 'const c = "my-kin-btn";' },
    { name: "prose without the class", code: 'const c = "the shared button vocabulary";' },
  ],
  invalid: [
    {
      name: "a variant class",
      code: 'const c = "kin-btn-primary";',
      errors: [{ messageId: "legacy", data: { name: "kin-btn-primary" } }],
    },
    {
      name: "the base class",
      code: 'const c = "kin-btn";',
      errors: [{ messageId: "legacy", data: { name: "kin-btn" } }],
    },
    {
      name: "the class inside a longer class list",
      code: 'const c = "inline-flex kin-btn-deny items-center";',
      errors: [{ messageId: "legacy", data: { name: "kin-btn-deny" } }],
    },
    {
      name: "the class in a JSX attribute",
      code: 'const C = () => <button className="kin-btn-approve" />;',
      errors: [{ messageId: "legacy", data: { name: "kin-btn-approve" } }],
    },
    {
      name: "the class in a template quasi",
      code: "const c = `kin-btn-secondary ${x}`;",
      errors: [{ messageId: "legacy", data: { name: "kin-btn-secondary" } }],
    },
  ],
});

tester.run("no-raw-overlay-role", kin.rules["no-raw-overlay-role"], {
  valid: [
    { name: "status is not an overlay role", code: 'const C = () => <div role="status" />;' },
    { name: "alert is not an overlay role", code: 'const C = () => <div role="alert" />;' },
    { name: "button is a control role", code: 'const C = () => <div role="button" />;' },
    {
      name: "radiogroup is a grouped control role",
      code: 'const C = () => <div role="radiogroup" />;',
    },
    {
      name: "alertdialog is deliberately not in scope",
      code: 'const C = () => <div role="alertdialog" />;',
    },
    {
      name: "aria-haspopup names the popup, not the role",
      code: 'const C = () => <div aria-haspopup="dialog" />;',
    },
    { name: "a computed role is out of scope", code: "const C = () => <div role={role} />;" },
  ],
  invalid: [
    {
      name: "dialog",
      code: 'const C = () => <div role="dialog" />;',
      errors: [{ messageId: "raw", data: { role: "dialog" } }],
    },
    {
      name: "menu",
      code: 'const C = () => <div role="menu" />;',
      errors: [{ messageId: "raw", data: { role: "menu" } }],
    },
    {
      name: "tab",
      code: 'const C = () => <div role="tab" />;',
      errors: [{ messageId: "raw", data: { role: "tab" } }],
    },
    {
      name: "listbox",
      code: 'const C = () => <div role="listbox" />;',
      errors: [{ messageId: "raw", data: { role: "listbox" } }],
    },
    {
      name: "a literal in an expression container is still a literal",
      code: 'const C = () => <div role={"dialog"} />;',
      errors: [{ messageId: "raw", data: { role: "dialog" } }],
    },
  ],
});

describe("eslint.config.js", () => {
  const source = 'export const Fixture = () => <div className="kin-btn-primary" role="dialog" />;';

  it("bans a kin-btn class and a raw overlay role in an ordinary component", async () => {
    const ui = fileURLToPath(new URL("../", import.meta.url));
    const eslint = new ESLint({ cwd: ui });
    const [result] = await eslint.lintText(source, {
      filePath: `${ui}src/components/Fixture.tsx`,
    });
    expect(result.messages.map((m) => m.ruleId).sort()).toEqual([
      "kin/no-legacy-class",
      "kin/no-raw-overlay-role",
    ]);
  });

  it("exempts the facade and test sources from the new bans", async () => {
    const ui = fileURLToPath(new URL("../", import.meta.url));
    const eslint = new ESLint({ cwd: ui });
    for (const filePath of ["src/components/ui/Fixture.tsx", "src/Fixture.test.tsx"]) {
      const [result] = await eslint.lintText(source, { filePath: `${ui}${filePath}` });
      expect({
        filePath,
        findings: result.messages.filter((m) => m.ruleId !== null).map((m) => m.ruleId),
      }).toEqual({ filePath, findings: [] });
    }
  });
});

describe("eslint.guard.config.js", () => {
  it("accepts a react-hooks disable directive and still reports the bans", async () => {
    const ui = fileURLToPath(new URL("../", import.meta.url));
    const eslint = new ESLint({
      cwd: ui,
      overrideConfigFile: fileURLToPath(new URL("../eslint.guard.config.js", import.meta.url)),
    });
    const [result] = await eslint.lintText(
      [
        'import { useEffect } from "react";',
        "export function C() {",
        "  // eslint-disable-next-line react-hooks/exhaustive-deps",
        "  const value = 1;",
        "  useEffect(() => {}, [value]);",
        '  return <button type="button">go</button>;',
        "}",
      ].join("\n"),
      { filePath: `${ui}src/components/Fixture.tsx` },
    );
    expect(result.messages.map((m) => m.ruleId)).toEqual(["kin/no-raw-button"]);
  });

  it("applies facade, test, and generated source exemptions globally", async () => {
    const ui = fileURLToPath(new URL("../", import.meta.url));
    const eslint = new ESLint({
      cwd: ui,
      overrideConfigFile: fileURLToPath(new URL("../eslint.guard.config.js", import.meta.url)),
    });
    const source = 'export const C = () => <button type="button">go</button>;';
    const paths = [
      "src/components/ui/Fixture.tsx",
      "src/Fixture.test.tsx",
      "src/api/generated/Fixture.tsx",
    ];
    for (const filePath of paths) {
      const [result] = await eslint.lintText(source, { filePath: `${ui}${filePath}` });
      // A ruleId-null "file ignored" warning is the config working, not a finding.
      expect({
        filePath,
        findings: result.messages.filter((m) => m.ruleId !== null).map((m) => m.ruleId),
      }).toEqual({ filePath, findings: [] });
    }
  });
});
