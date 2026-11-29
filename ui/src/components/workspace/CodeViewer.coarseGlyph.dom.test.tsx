// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DEFAULT_LOCALE, setLocale, t } from "../../i18n";

type MouseEvent = { target: { type: number; position?: { lineNumber: number } } };
const editorState = vi.hoisted(() => ({
  options: {} as { lineHeight?: number; glyphMargin?: boolean },
  className: undefined as string | undefined,
  mouseDownHandler: null as ((event: MouseEvent) => void) | null,
  keyboardHandler: null as (() => void) | null,
  lineChanges: [
    {
      originalStartLineNumber: 1,
      originalEndLineNumber: 2,
      modifiedStartLineNumber: 1,
      modifiedEndLineNumber: 2,
    },
  ],
  cursorLine: 1,
}));
vi.mock("./monacoSetup", () => ({}));
vi.mock("@monaco-editor/react", async () => {
  const React = await vi.importActual<typeof import("react")>("react");
  return {
    default: () => null,
    DiffEditor: ({
      options,
      className,
      onMount,
    }: {
      options: typeof editorState.options;
      className?: string;
      onMount: (editor: unknown, monaco: unknown) => void;
    }) => {
      editorState.options = options;
      editorState.className = className;
      React.useEffect(() => {
        const disposable = { dispose() {} };
        const model = { dispose() {}, isDisposed: () => false };
        const timer = window.setTimeout(
          () =>
            onMount(
              {
                getModel: () => ({ original: model, modified: model }),
                setModel() {},
                getModifiedEditor: () => ({
                  createDecorationsCollection: () => ({ clear() {} }),
                  getPosition: () => ({ lineNumber: editorState.cursorLine }),
                  getModel: () => ({
                    getLineCount: () => 2,
                    getLineContent: (line: number) => ["first change", "second change"][line - 1],
                    getLinesContent: () => ["first change", "second change"],
                  }),
                  onDidChangeCursorPosition: () => disposable,
                  onMouseDown: (handler: typeof editorState.mouseDownHandler) => {
                    editorState.mouseDownHandler = handler;
                    return disposable;
                  },
                  addCommand: (_key: number, handler: () => void) => {
                    editorState.keyboardHandler = handler;
                  },
                }),
                getLineChanges: () => editorState.lineChanges,
                onDidUpdateDiff: () => disposable,
                onDidDispose: () => disposable,
              },
              {
                Range: class {},
                editor: { MouseTargetType: { GUTTER_GLYPH_MARGIN: 6 } },
                KeyMod: { Alt: 1 },
                KeyCode: { KeyC: 1 },
              },
            ),
          0,
        );
        return () => window.clearTimeout(timer);
        // Monaco mounts once; options update without remounting its listeners.
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);
      return <div data-testid="diff-editor" />;
    },
  };
});
import CodeViewer from "./CodeViewer";

function stubPointer(coarse: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: coarse && query === "(pointer: coarse)",
      media: query,
      addEventListener() {},
      removeEventListener() {},
    })),
  );
}
function openDiff(onCommentLine = vi.fn()) {
  return render(
    <CodeViewer
      path="notes.md"
      file={null}
      loading={false}
      error={null}
      diff={{
        path: "notes.md",
        original: "before\nbefore",
        modified: "first change\nsecond change",
        source: "write",
      }}
      onCommentLine={onCommentLine}
    />,
  );
}
beforeEach(() => {
  setLocale("en");
  stubPointer(true);
  editorState.options = {};
  editorState.className = undefined;
  editorState.mouseDownHandler = null;
  editorState.keyboardHandler = null;
  editorState.cursorLine = 1;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setLocale(DEFAULT_LOCALE);
});

it("R-gap-coarse-comment-glyph: coarse gives the commented diff 44-high rows and a 44-wide entry", async () => {
  openDiff();
  await waitFor(() => expect(editorState.mouseDownHandler).not.toBeNull());
  expect(editorState.options.lineHeight).toBe(44);
  expect(editorState.options.glyphMargin).toBe(true);
  expect(editorState.className).toBe("kin-diff-coarse-comments");
});

it("R-gap-coarse-comment-glyph: fine pointer keeps today's 20px shape", () => {
  stubPointer(false);
  openDiff();
  expect(editorState.options.lineHeight ?? 20).toBe(20);
  expect(editorState.options.glyphMargin).toBe(true);
  expect(editorState.className).toBeUndefined();
});

it("R-gap-coarse-comment-glyph: each adjacent changed line opens its own anchor", async () => {
  const onCommentLine = vi.fn();
  openDiff(onCommentLine);
  await waitFor(() => expect(editorState.mouseDownHandler).not.toBeNull());
  for (const lineNumber of [1, 2]) {
    act(() => editorState.mouseDownHandler?.({ target: { type: 6, position: { lineNumber } } }));
  }
  expect(onCommentLine.mock.calls.map(([anchor]) => anchor)).toEqual([
    { path: "notes.md", line: 1, quote: "first change", hunkHeader: "@@ -1,2 +1,2 @@" },
    { path: "notes.md", line: 2, quote: "second change", hunkHeader: "@@ -1,2 +1,2 @@" },
  ]);
});

it("R-gap-coarse-comment-glyph: body selection stays separate from toolbar and Alt C comments", async () => {
  const onCommentLine = vi.fn();
  openDiff(onCommentLine);
  await waitFor(() => expect(editorState.mouseDownHandler).not.toBeNull());
  act(() => editorState.mouseDownHandler?.({ target: { type: 7, position: { lineNumber: 1 } } }));
  expect(onCommentLine).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: t("workspace.comments.action") }));
  expect(onCommentLine).toHaveBeenLastCalledWith(
    expect.objectContaining({ line: 1, quote: "first change" }),
  );
  editorState.cursorLine = 2;
  act(() => editorState.keyboardHandler?.());
  expect(onCommentLine).toHaveBeenLastCalledWith(
    expect.objectContaining({ line: 2, quote: "second change" }),
  );
});

it("R-gap-coarse-comment-glyph: a diff without a comment destination keeps its compact rows", () => {
  render(
    <CodeViewer
      path="notes.md"
      file={null}
      loading={false}
      error={null}
      diff={{ path: "notes.md", original: "before", modified: "after", source: "write" }}
    />,
  );
  expect(editorState.options.lineHeight ?? 20).toBe(20);
  expect(editorState.options.glyphMargin).toBe(false);
});

// Browser code imports the real component through Vite, outside Vitest's Monaco
// mock. Every measured box and touch below belongs to the production editor.
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";

type Box = { x: number; y: number; width: number; height: number };
type Page = {
  on(event: "pageerror", callback: (error: Error) => void): void;
  setDefaultTimeout(timeout: number): void;
  goto(url: string): Promise<unknown>;
  waitForFunction(expression: string): Promise<unknown>;
  evaluate<T>(expression: string): Promise<T>;
  locator(selector: string): { nth(index: number): { boundingBox(): Promise<Box | null> } };
  touchscreen: { tap(x: number, y: number): Promise<void> };
  mouse: { click(x: number, y: number): Promise<void> };
  close(): Promise<void>;
};
type Browser = {
  newPage(options: {
    viewport: { width: number; height: number };
    hasTouch: boolean;
  }): Promise<Page>;
  close(): Promise<void>;
};
function loadChromium(): {
  launch(options: { channel: string; headless: boolean }): Promise<Browser>;
} | null {
  const require = createRequire(import.meta.url);
  for (const path of [
    process.env.PW_CORE,
    join(homedir(), ".kin/ux-proto-tools/node_modules/playwright-core"),
  ]) {
    if (!path) continue;
    try {
      return require(path).chromium;
    } catch {
      /* Machine-local browser tooling is optional in CI. */
    }
  }
  return null;
}
const harnessHtml = String.raw`<!doctype html><html><head>
  <link rel="stylesheet" href="/src/index.css"></head>
  <body style="margin:0"><div id="root" style="height:90vh"></div><output id="anchor"></output>
  <script type="module">
    import React from '/node_modules/.vite/deps/react.js';
    import ReactDOM from '/node_modules/.vite/deps/react-dom_client.js';
    import CodeViewer from '/src/components/workspace/CodeViewer.tsx';
    ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(CodeViewer, {
      path:'notes.md', file:null, loading:false, error:null,
      diff:{path:'notes.md',original:'old first\nold second',modified:'first change\nsecond change',source:'write'},
      onCommentLine: a => document.getElementById('anchor').textContent = JSON.stringify(a)
    }));
  </script></body></html>`;
const harnessServer = `
  import { createServer } from 'vite';
  const html = ${JSON.stringify(harnessHtml)};
  const server = await createServer({
    logLevel: 'error',
    server: { host: '127.0.0.1', port: 0, hmr: false },
    plugins: [{
      name: 'coarse-glyph-browser-contract',
      configureServer(server) {
        server.middlewares.use('/__glyph', (_req, res, next) => {
          server.transformIndexHtml('/__glyph', html).then(html => {
            res.setHeader('Content-Type', 'text/html');
            res.end(html);
          }, next);
        });
      }
    }]
  });
  const deadline = setTimeout(() => process.exit(124), 90000);
  await server.listen();
  console.log('GLYPH_URL=http://127.0.0.1:' + server.httpServer.address().port);
  process.on('SIGTERM', () => {
    clearTimeout(deadline);
    server.close().then(() => process.exit(0));
  });
`;
const chromium = loadChromium();
const browserIt = chromium ? it : it.skip;

browserIt(
  "R-gap-coarse-comment-glyph: real Monaco entries measure 44 coarse and 20 fine and touch the adjacent anchors",
  async () => {
    if (!chromium) return;
    const child = spawn("node", ["--input-type=module", "-e", harnessServer], {
      cwd: existsSync(join(process.cwd(), "src/index.css"))
        ? process.cwd()
        : join(process.cwd(), "ui"),
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const ready = new Promise<string>((resolve, reject) => {
      let output = "";
      const timer = setTimeout(() => reject(new Error(`Vite startup timed out: ${output}`)), 20000);
      child.stdout.on("data", (data: Buffer) => {
        output += data.toString();
        const url = /GLYPH_URL=(http:\/\/127\.0\.0\.1:\d+)/.exec(output)?.[1];
        if (url) {
          clearTimeout(timer);
          resolve(url);
        }
      });
      child.stderr.on("data", (data: Buffer) => {
        output += data.toString();
      });
      child.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`Vite exited ${code}: ${output}`));
      });
    });
    let browser: Browser | undefined;
    try {
      const base = await ready;
      browser = await chromium.launch({ channel: "chrome", headless: true });
      for (const [width, height, coarse] of [
        [390, 844, true],
        [820, 1180, true],
        [1100, 760, false],
      ] as const) {
        const page = await browser.newPage({ viewport: { width, height }, hasTouch: coarse });
        const pageErrors: string[] = [];
        page.setDefaultTimeout(20000);
        page.on("pageerror", (error) => pageErrors.push(error.message));
        await page.goto(`${base}/__glyph`);
        try {
          await page.waitForFunction(
            "document.querySelectorAll('.modified .kin-diff-comment-glyph').length === 2",
          );
        } catch (error) {
          throw new Error(
            `${String(error)}: ${pageErrors.join(" | ")}; body=${await page.evaluate<string>("document.body.innerText")}`,
          );
        }
        expect(await page.evaluate<boolean>("matchMedia('(pointer: coarse)').matches")).toBe(
          coarse,
        );
        expect(
          await page.evaluate<boolean>(
            "Boolean(document.querySelector('.kin-diff-coarse-comments .kin-diff-comment-glyph'))",
          ),
        ).toBe(coarse);
        const boxes: Box[] = [];
        for (const index of [0, 1]) {
          const box = await page
            .locator(".modified .kin-diff-comment-glyph")
            .nth(index)
            .boundingBox();
          expect(box).not.toBeNull();
          if (!box) throw new Error("Missing glyph box");
          expect(box.width).toBe(coarse ? 44 : 20);
          expect(box.height).toBe(coarse ? 44 : 20);
          boxes.push(box);
          if (coarse) await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
          else await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
          await page.waitForFunction(
            `JSON.parse(document.getElementById('anchor').textContent || '{}').line === ${index + 1}`,
          );
          expect(
            await page.evaluate("JSON.parse(document.getElementById('anchor').textContent)"),
          ).toEqual({
            path: "notes.md",
            line: index + 1,
            quote: ["first change", "second change"][index],
            hunkHeader: "@@ -1,2 +1,2 @@",
          });
        }
        expect(boxes[0].y + boxes[0].height).toBeLessThanOrEqual(boxes[1].y);
        expect(
          await page.evaluate<string>(
            "getComputedStyle(document.querySelector('.modified .kin-diff-comment-glyph'), '::after').content",
          ),
        ).toContain("💬");
        await page.close();
      }
    } finally {
      await browser?.close();
      if (child.pid) {
        try {
          process.kill(-child.pid, "SIGTERM");
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
        }
        if (child.exitCode === null && child.signalCode === null) {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(() => {
              try {
                process.kill(-child.pid!, "SIGKILL");
              } catch (error) {
                if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
              }
              resolve();
            }, 2000);
            child.once("exit", () => {
              clearTimeout(timer);
              resolve();
            });
          });
        }
      }
    }
  },
  120000,
);
