const COLOUR_UTILITIES = [
  "bg", "text", "border", "ring", "outline", "fill", "stroke", "from", "via",
  "to", "divide", "decoration", "placeholder", "caret", "accent", "ring-offset",
  ...["t", "r", "b", "l", "s", "e", "x", "y"].flatMap((s) => [`border-${s}`, `divide-${s}`]),
];

const OFF_LADDER = [
  {
    pattern: /(?<![\w-])text-\[[0-9.]+(?:px|rem|em|pt)\](?![\w-])/g,
    message: "a font size is one of the seven type roles in `design/type.ts` — `text-micro` through `text-hero`",
  },
  {
    pattern: /(?<![\w-])(?:leading|tracking|rounded(?:-(?:t|r|b|l|tl|tr|br|bl|s|e))?)-\[[^\]]+\]/g,
    message: "this axis is a vocabulary, not a ruler: every value in the tree has a name in `tailwind.config.ts`",
  },
];

// Normalize whitespace and px/rem equivalents so width literals match Tailwind's scan.
export function widthLiterals(axis, value) {
  const literal = (v) => `${axis}-[${v.replace(/\s+/g, "")}]`;
  const spellings = new Set([literal(value)]);
  const m = /^([\d.]+)(px|rem)$/.exec(value);
  if (m) {
    const converted = m[2] === "px" ? Number(m[1]) / 16 : Number(m[1]) * 16;
    const unit = m[2] === "px" ? "rem" : "px";
    if (Number.isFinite(converted)) spellings.add(literal(`${Number(converted.toFixed(4))}${unit}`));
  }
  return [...spellings];
}

// Walk AST nodes (not tokens): plain `className="..."` is a JSXText token, not a String token.
function classSegments(context) {
  const sourceCode = context.sourceCode ?? context.getSourceCode();
  const segments = [];
  const visit = (node) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const child of node) visit(child);
      return;
    }
    if (node.type === "Literal" && typeof node.value === "string") {
      segments.push({ node, value: node.value });
    } else if (node.type === "TemplateElement") {
      segments.push({ node, value: node.value.cooked ?? node.value.raw });
    }
    for (const key of Object.keys(node)) {
      if (key === "parent" || key === "loc" || key === "range") continue;
      visit(node[key]);
    }
  };
  visit(sourceCode.ast);
  return segments;
}

function scanClasses(context, onSegment) {
  return {
    Program() {
      for (const segment of classSegments(context)) onSegment(segment);
    },
  };
}

function regexClassRule({ description, messageId, message, pattern, toData }) {
  return {
    meta: { type: "problem", docs: { description }, schema: [], messages: { [messageId]: message } },
    create: (context) => scanClasses(context, ({ node, value }) => {
      pattern.lastIndex = 0;
      for (const match of value.matchAll(pattern)) {
        context.report({ node, messageId, data: toData(match) });
      }
    }),
  };
}

const noUndefinedToken = {
  meta: {
    type: "problem",
    docs: {
      description: "every kin-* colour class names a colour the Tailwind config declares, because a name the config does not declare emits no CSS at all",
    },
    schema: [{
      type: "object",
      properties: { colours: { type: "array", items: { type: "string" } } },
      required: ["colours"],
      additionalProperties: false,
    }],
    messages: {
      undefined: "`{{name}}` is not a colour this console declares, so this class emits no CSS and the element keeps whatever it inherited. Declared names: see `theme.colors.kin` in `tailwind.config.ts`.",
    },
  },
  create(context) {
    const colours = context.options[0]?.colours ?? [];
    if (colours.length === 0) throw new Error("kin/no-undefined-token needs `colours` — see eslint.config.js");
    const known = new Set(colours);
    const pattern = new RegExp(`(?<![\\w-])(?:${COLOUR_UTILITIES.join("|")})-kin-([a-z0-9-]+)`, "g");
    return scanClasses(context, ({ node, value }) => {
      for (const [match, name] of value.matchAll(pattern)) {
        if (!known.has(name)) context.report({ node, messageId: "undefined", data: { name: match } });
      }
    });
  },
};

const noArbitraryLiteral = {
  meta: {
    type: "problem",
    docs: { description: "no arbitrary value on a ladder that has a word for every value in the tree" },
    schema: [{
      type: "object",
      properties: {
        widths: {
          type: "array",
          items: {
            type: "object",
            properties: { axis: { type: "string" }, name: { type: "string" }, value: { type: "string" } },
            required: ["axis", "name", "value"],
            additionalProperties: false,
          },
        },
      },
      required: ["widths"],
      additionalProperties: false,
    }],
    messages: {
      offLadder: "{{value}} — {{reason}}.",
      named: "{{value}} — this width already has a name: `{{name}}`. Use it, or add a step.",
    },
  },
  create(context) {
    const widths = context.options[0]?.widths ?? [];
    if (widths.length === 0) throw new Error("kin/no-arbitrary-literal needs `widths` — see eslint.config.js");
    const matchers = [
      ...OFF_LADDER.map(({ pattern, message }) => ({
        pattern,
        messageId: "offLadder",
        toData: (value) => ({ value, reason: message }),
      })),
      ...widths.map(({ axis, name, value }) => ({
        pattern: new RegExp(
          `(?<![\\w-])${widthLiterals(axis, value).map((l) => l.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")}(?![\\w-])`,
          "g",
        ),
        messageId: "named",
        toData: (v) => ({ value: v, name: `${name}` }),
      })),
    ];
    return scanClasses(context, ({ node, value }) => {
      for (const { pattern, messageId, toData } of matchers) {
        pattern.lastIndex = 0;
        for (const [match] of value.matchAll(pattern)) {
          context.report({ node, messageId, data: toData(match) });
        }
      }
    });
  },
};

const noLegacyClass = regexClassRule({
  description: "a hand-written `.kin-btn-*` class bypasses the shared Button, which owns the variant → class mapping",
  messageId: "legacy",
  message: "`{{name}}` is a hand-written `.kin-btn-*` class — use the shared `Button` from `src/components/ui/`, which owns the variant → class mapping, so the two cannot drift",
  pattern: /(?<![\w-])kin-btn(?:-[a-z0-9-]+)?(?![\w-])/g,
  toData: ([name]) => ({ name }),
});

const noArbitraryZIndex = regexClassRule({
  description: "an arbitrary numeric z-index class invents a stacking level at the call site instead of using a named step",
  messageId: "arbitrary",
  message: "`{{value}}` invents a stacking level — use a named `z-*` step (`z-0`–`z-50`), so overlay order stays reviewable",
  pattern: /(?<![\w-])-?z-\[[+-]?\d+\](?![\w-])/g,
  toData: ([value]) => ({ value }),
});

const OVERLAY_ROLES = new Set(["dialog", "listbox", "menu", "tab"]);

const noRawOverlayRole = {
  meta: {
    type: "problem",
    docs: { description: 'a raw `role="dialog" | "menu" | "tab" | "listbox"` starts a second overlay implementation instead of using the shared primitive' },
    schema: [],
    messages: {
      raw: '`role="{{role}}"` starts a second overlay implementation — use the shared `Menu` / `Dialog` / `Tabs` / `Popover` primitive, which owns the role, focus and Escape behaviour',
    },
  },
  create: (context) => ({
    JSXAttribute(node) {
      if (node.name.type !== "JSXIdentifier" || node.name.name !== "role" || !node.value) return;
      const lit = node.value.type === "Literal"
        ? node.value
        : node.value.type === "JSXExpressionContainer" && node.value.expression.type === "Literal"
          ? node.value.expression
          : null;
      if (lit && typeof lit.value === "string" && OVERLAY_ROLES.has(lit.value)) {
        context.report({ node, messageId: "raw", data: { role: lit.value } });
      }
    },
  }),
};

const noRawButton = {
  meta: {
    type: "problem",
    docs: { description: "a new raw `<button>` bypasses the shared Button primitive, so focus, disabled and pressed states get a second implementation" },
    schema: [],
    messages: {
      raw: "a raw `<button>` is a hand-written control — use the shared `Button` from `src/components/ui/`, so focus, disabled and pressed states stay in one place",
    },
  },
  create: (context) => ({
    JSXOpeningElement(node) {
      if (node.name.type === "JSXIdentifier" && node.name.name === "button") {
        context.report({ node: node.name, messageId: "raw" });
      }
    },
  }),
};

function findVariable(scope, name) {
  for (let s = scope; s; s = s.upper) {
    const variable = s.set.get(name);
    if (variable) return variable;
  }
  return null;
}

function reactDomImport(variable) {
  const def = variable?.defs[0];
  return def?.type === "ImportBinding" && def.parent.source.value === "react-dom" ? def : null;
}

const isReactDomModule = (def) =>
  def.node.type !== "ImportSpecifier" || (def.node.imported.name ?? def.node.imported.value) === "default";

const noCreatePortal = {
  meta: {
    type: "problem",
    docs: { description: "a new `createPortal` call starts an independent overlay implementation instead of using a shared sheet/popover primitive" },
    schema: [],
    messages: {
      portal: "`createPortal(…)` starts a new overlay stack — use the shared sheet/popover primitive in `src/components/ui/`, so focus, Escape and stacking stay in one place",
    },
  },
  create: (context) => ({
    CallExpression(node) {
      const { callee } = node;
      const scope = context.sourceCode.getScope(node);
      if (callee.type === "Identifier") {
        const variable = findVariable(scope, callee.name);
        if (variable) {
          const def = reactDomImport(variable);
          const imported = def?.node.type === "ImportSpecifier" && def.node.imported;
          if (!imported || (imported.name ?? imported.value) !== "createPortal") return;
        } else if (callee.name !== "createPortal") {
          return;
        }
        context.report({ node: callee, messageId: "portal" });
        return;
      }
      if (callee.type !== "MemberExpression" || callee.object.type !== "Identifier") return;
      const prop = callee.computed
        ? (callee.property.type === "Literal" ? callee.property.value : null)
        : (callee.property.type === "Identifier" ? callee.property.name : null);
      if (prop !== "createPortal") return;
      const def = reactDomImport(findVariable(scope, callee.object.name));
      if (def && isReactDomModule(def)) context.report({ node: callee, messageId: "portal" });
    },
  }),
};

export default {
  rules: {
    "no-arbitrary-literal": noArbitraryLiteral,
    "no-arbitrary-z-index": noArbitraryZIndex,
    "no-create-portal": noCreatePortal,
    "no-legacy-class": noLegacyClass,
    "no-raw-button": noRawButton,
    "no-raw-overlay-role": noRawOverlayRole,
    "no-undefined-token": noUndefinedToken,
  },
};
