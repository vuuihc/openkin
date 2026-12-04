// @vitest-environment jsdom
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DEFAULT_LOCALE, setLocale, t } from "../../i18n";
import type { TaskWorkspaceFileResponse } from "../../api/client";

type FakeModel = {
  disposeCalls: number;
  disposed: boolean;
  dispose: () => void;
  isDisposed: () => boolean;
  getLineCount: () => number;
  getLineContent: (line: number) => string;
  getLinesContent: () => string[];
};

type DiffRecord = {
  original: FakeModel;
  modified: FakeModel;
  model: { original: FakeModel; modified: FakeModel } | null;
  editorDisposeCalls: number;
  aliveAtDetach: boolean | null;
  guardTripped: boolean;
};

const mocks = vi.hoisted(() => ({
  writeTaskWorkspaceFile: vi.fn(),
  writeWorkspaceFile: vi.fn(),
  goToDiff: vi.fn(),
}));

const state = vi.hoisted(() => ({
  lineChanges: [] as Array<{
    originalStartLineNumber: number;
    originalEndLineNumber: number;
    modifiedStartLineNumber: number;
    modifiedEndLineNumber: number;
  }>,
  lineText: {} as Record<number, string>,
  lines: [] as string[],
  cursorLine: 1,
  cursorHandler: null as ((event: { position: { lineNumber: number } }) => void) | null,
  mouseDownHandler: null as
    | ((event: { target: { type: number; position?: { lineNumber: number } } }) => void)
    | null,
  diffHandler: null as (() => void) | null,
  commandHandler: null as (() => void) | null,
  decorations: [] as unknown[][],
  options: {} as { lineHeight?: number; glyphMargin?: boolean; renderSideBySide?: boolean },
  className: undefined as string | undefined,
  records: [] as DiffRecord[],
}));

vi.mock("../../api/client", async () => {
  const actual = await vi.importActual<typeof import("../../api/client")>("../../api/client");
  return { ...actual, writeTaskWorkspaceFile: mocks.writeTaskWorkspaceFile, writeWorkspaceFile: mocks.writeWorkspaceFile };
});
vi.mock("./monacoSetup", () => ({}));

vi.mock("@monaco-editor/react", async () => {
  const React = await vi.importActual<typeof import("react")>("react");
  const makeModel = (content: string): FakeModel => {
    const lines = content.split("\n");
    return {
      disposeCalls: 0,
      disposed: false,
      dispose() {
        this.disposeCalls += 1;
        this.disposed = true;
      },
      isDisposed() {
        return this.disposed;
      },
      getLineCount: () => (state.lines.length > 0 ? state.lines.length : lines.length),
      getLineContent: (line: number) => state.lineText[line] ?? lines[line - 1] ?? "",
      getLinesContent: () => (state.lines.length > 0 ? state.lines : [...lines]),
    };
  };

  return {
    default: ({ value, onChange }: { value?: string; onChange?: (value: string) => void }) => (
      <textarea data-testid="editor" value={value ?? ""} onChange={(e) => onChange?.(e.target.value)} />
    ),
    DiffEditor: (props: {
      modified?: string;
      className?: string;
      options?: typeof state.options;
      keepCurrentOriginalModel?: boolean;
      keepCurrentModifiedModel?: boolean;
      onMount?: (editor: unknown, monaco: unknown) => void;
    }) => {
      state.options = props.options ?? {};
      state.className = props.className;
      const recordRef = React.useRef<DiffRecord | null>(null);
      if (!recordRef.current) {
        const original = makeModel("one");
        const modified = makeModel(props.modified ?? "two");
        recordRef.current = {
          original,
          modified,
          model: { original, modified },
          editorDisposeCalls: 0,
          aliveAtDetach: null,
          guardTripped: false,
        };
        state.records.push(recordRef.current);
      }
      const record = recordRef.current;
      React.useEffect(() => {
        const disposable = { dispose: () => {} };
        const editor = {
          getModel: () => record.model,
          setModel: (next: DiffRecord["model"]) => {
            if (next === null) record.aliveAtDetach = !record.original.disposed && !record.modified.disposed;
            record.model = next;
          },
          getModifiedEditor: () => ({
            createDecorationsCollection: (decorations?: unknown[]) => {
              if (decorations) state.decorations.push(decorations);
              return { clear: () => {}, set: () => {} };
            },
            onDidChangeCursorPosition: (fn: (event: { position: { lineNumber: number } }) => void) => {
              state.cursorHandler = (event) => {
                state.cursorLine = event.position.lineNumber;
                fn(event);
              };
              return disposable;
            },
            onMouseDown: (fn: typeof state.mouseDownHandler) => {
              state.mouseDownHandler = fn;
              return disposable;
            },
            addCommand: (_key: number, fn: () => void) => {
              state.commandHandler = fn;
            },
            getModel: () => record.model?.modified ?? null,
            getPosition: () => ({ lineNumber: state.cursorLine, column: 1 }),
            setPosition: (position: { lineNumber: number; column: number }) => {
              state.cursorLine = position.lineNumber;
              state.cursorHandler?.({ position });
            },
          }),
          getLineChanges: () => state.lineChanges,
          onDidUpdateDiff: (fn: () => void) => {
            state.diffHandler = fn;
            return disposable;
          },
          onDidDispose: () => disposable,
          goToDiff: mocks.goToDiff,
          dispose() {
            record.editorDisposeCalls += 1;
            if (record.model && (record.model.original.disposed || record.model.modified.disposed)) {
              record.guardTripped = true;
              throw new Error("TextModel got disposed before DiffEditorWidget model got reset");
            }
          },
        };
        const timer = window.setTimeout(() => {
          props.onMount?.(editor, {
            Range: class {
              constructor(
                public startLineNumber: number,
                public startColumn: number,
                public endLineNumber: number,
                public endColumn: number,
              ) {}
            },
            editor: { MouseTargetType: { GUTTER_GLYPH_MARGIN: 6 } },
            KeyMod: { Alt: 1 },
            KeyCode: { KeyC: 1 },
          });
        }, 0);
        return () => {
          window.clearTimeout(timer);
          const held = editor.getModel();
          if (!props.keepCurrentOriginalModel) held?.original.dispose();
          if (!props.keepCurrentModifiedModel) held?.modified.dispose();
          editor.dispose();
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, []);
      return (
        <div data-testid="diff-editor" data-side-by-side={String(props.options?.renderSideBySide)}>
          {props.modified}
        </div>
      );
    },
  };
});

import CodeViewer from "./CodeViewer";

const textFile = (name: string, content: string): TaskWorkspaceFileResponse => ({
  root: "/work",
  path: name,
  size: content.length,
  truncated: false,
  content,
});

const stubPointer = (coarse: boolean) =>
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: coarse && query === "(pointer: coarse)",
      media: query,
      addEventListener() {},
      removeEventListener() {},
    })),
  );

const diffProps = (over: Partial<React.ComponentProps<typeof CodeViewer>> = {}) => ({
  path: "a.ts",
  file: null,
  loading: false,
  error: null,
  diff: { path: "a.ts", original: "one", modified: "two", source: "write" as const },
  ...over,
});

beforeEach(() => {
  setLocale("en");
  stubPointer(false);
  mocks.writeTaskWorkspaceFile.mockReset().mockResolvedValue(textFile("a.ts", "const a = 1;x"));
  mocks.writeWorkspaceFile.mockReset();
  mocks.goToDiff.mockReset();
  state.lineChanges = [];
  state.lineText = {};
  state.lines = [];
  state.cursorLine = 1;
  state.cursorHandler = null;
  state.mouseDownHandler = null;
  state.diffHandler = null;
  state.commandHandler = null;
  state.decorations = [];
  state.options = {};
  state.className = undefined;
  state.records.length = 0;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setLocale(DEFAULT_LOCALE);
});

describe("CodeViewer facade, actions & lifecycle", () => {
  it("routes diff toggles, hunk navigation, review buttons, markdown toggle, and editable save through facade", async () => {
    const user = userEvent.setup();
    const onDiscard = vi.fn();
    const onKeep = vi.fn();
    const diff = render(<CodeViewer {...diffProps({ reviewActions: true, actionsBusy: true, onDiscard, onKeep })} />);

    const inline = screen.getByRole("button", { name: t("workspace.viewer.diffInline") });
    const sideBySide = screen.getByRole("button", { name: t("workspace.viewer.diffSideBySide") });
    expect(inline.className).toContain("kin-btn");
    expect(inline.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("diff-editor").getAttribute("data-side-by-side")).toBe("false");
    await user.click(sideBySide);
    expect(sideBySide.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("diff-editor").getAttribute("data-side-by-side")).toBe("true");

    await user.click(screen.getByRole("button", { name: t("workspace.viewer.prevHunk") }));
    await user.click(screen.getByRole("button", { name: t("workspace.viewer.nextHunk") }));
    expect(mocks.goToDiff.mock.calls).toEqual([["previous"], ["next"]]);

    const discard = screen.getByRole("button", { name: t("workspace.changed.discard") }) as HTMLButtonElement;
    const keep = screen.getByRole("button", { name: t("workspace.changed.keep") }) as HTMLButtonElement;
    expect(discard.className).toContain("kin-btn-secondary");
    expect(keep.className).toContain("kin-btn-primary");
    expect(screen.getByTitle("a.ts").parentElement!.contains(keep)).toBe(true);
    expect(screen.getByTitle("a.ts").parentElement!.contains(inline)).toBe(false);
    expect(discard.disabled).toBe(true);
    expect(keep.disabled).toBe(true);

    diff.rerender(<CodeViewer {...diffProps({ reviewActions: true, actionsBusy: false, onDiscard, onKeep })} />);
    await user.click(discard);
    await user.click(keep);
    expect(onDiscard).toHaveBeenCalledTimes(1);
    expect(onKeep).toHaveBeenCalledTimes(1);

    diff.rerender(<CodeViewer {...diffProps({ reviewActions: true, reviewPrimary: false, onDiscard, onKeep })} />);
    expect(screen.getByRole("button", { name: t("workspace.changed.keep") }).className).toContain("kin-btn-secondary");
    diff.unmount();

    const md = render(<CodeViewer path="README.md" file={textFile("README.md", "# Hi")} loading={false} error={null} />);
    const preview = screen.getByRole("button", { name: t("workspace.viewer.preview") });
    const code = screen.getByRole("button", { name: t("workspace.viewer.code") });
    expect(preview.getAttribute("aria-pressed")).toBe("true");
    await user.click(code);
    expect(code.getAttribute("aria-pressed")).toBe("true");
    md.unmount();

    const onSaved = vi.fn();
    render(
      <CodeViewer
        path="a.ts"
        file={textFile("a.ts", "const a = 1;")}
        loading={false}
        error={null}
        editable
        taskId="task-1"
        onSaved={onSaved}
      />,
    );
    const save = screen.getByRole("button", { name: t("workspace.viewer.save") }) as HTMLButtonElement;
    expect(save.className).toContain("kin-btn-primary");
    expect(save.disabled).toBe(true);
    await user.type(screen.getByTestId("editor"), "x");
    await user.click(save);
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(mocks.writeTaskWorkspaceFile).toHaveBeenCalledWith("task-1", "a.ts", "const a = 1;x");
  });

  it("detaches diff models before disposing on unmount and side-by-side remount", async () => {
    const view = render(<CodeViewer {...diffProps({ path: "notes.md" })} />);
    await waitFor(() => expect(state.commandHandler).not.toBeNull());
    const [first] = state.records;
    fireEvent.click(screen.getByRole("button", { name: t("workspace.viewer.diffSideBySide") }));
    expect(first.guardTripped).toBe(false);
    expect(first.aliveAtDetach).toBe(true);
    expect(first.original.disposeCalls).toBe(1);
    expect(first.modified.disposeCalls).toBe(1);
    expect(state.records).toHaveLength(2);

    await waitFor(() => expect(state.commandHandler).not.toBeNull());
    const second = state.records[1]!;
    view.unmount();
    expect(second.guardTripped).toBe(false);
    expect(second.aliveAtDetach).toBe(true);
    expect(second.editorDisposeCalls).toBe(1);
  });
});

describe("CodeViewer diff comments, blank-line exclusions & coarse glyphs", () => {
  it("opens comment anchors from header button, gutter glyph, and Alt+C while guarding trailing blank lines", async () => {
    const user = userEvent.setup();
    const onCommentLine = vi.fn();
    state.lineChanges = [{ originalStartLineNumber: 1, originalEndLineNumber: 1, modifiedStartLineNumber: 1, modifiedEndLineNumber: 6 }];
    state.lines = ["notes", "", "second", "", "", ""];
    state.lineText = { 1: "notes", 2: "", 3: "second", 6: "" };

    render(<CodeViewer {...diffProps({ onCommentLine })} />);
    await waitFor(() => expect(state.decorations.length).toBeGreaterThan(0));

    const decLines = state.decorations.at(-1)!.map((d) => (d as { range: { startLineNumber: number } }).range.startLineNumber);
    expect(decLines).toEqual(expect.arrayContaining([1, 2, 5]));
    expect(decLines).not.toContain(6);

    const action = screen.getByRole("button", { name: t("workspace.comments.action") }) as HTMLButtonElement;
    expect(action.className).toContain("min-h-11");

    act(() => state.cursorHandler?.({ position: { lineNumber: 6 } }));
    await waitFor(() => expect(action.disabled).toBe(true));
    expect(action.getAttribute("title")).toBe(t("workspace.comments.notChanged"));
    act(() => state.commandHandler?.());
    expect(onCommentLine).not.toHaveBeenCalled();

    act(() => state.cursorHandler?.({ position: { lineNumber: 2 } }));
    await waitFor(() => expect(action.disabled).toBe(false));
    expect(action.getAttribute("title")).toBe(t("workspace.comments.actionHint"));
    await user.click(action);
    act(() => state.mouseDownHandler?.({ target: { type: 6, position: { lineNumber: 2 } } }));
    act(() => state.commandHandler?.());
    act(() => state.mouseDownHandler?.({ target: { type: 7, position: { lineNumber: 2 } } }));
    expect(onCommentLine).toHaveBeenCalledTimes(3);
    expect(onCommentLine).toHaveBeenLastCalledWith({
      path: "a.ts",
      line: 2,
      hunkHeader: "@@ -1,1 +1,6 @@",
      quote: "",
    });
  });

  it("re-anchors saved comments on diff update and ignores plain file views", async () => {
    const onCommentsReanchored = vi.fn();
    const saved = {
      id: "dc_saved",
      path: "a.ts",
      hunkHeader: "@@ -10,3 +10,4 @@",
      quote: "const title = settings.title;",
      line: 11,
      text: "Fallback title.",
      createdAt: 1,
    };
    const view = render(<CodeViewer {...diffProps({ comments: [saved], onCommentsReanchored })} />);
    await waitFor(() => expect(state.diffHandler).not.toBeNull());
    const lines = Array.from({ length: 50 }, () => "");
    lines[40] = "const title = settings.title;";
    state.lineChanges = [{ originalStartLineNumber: 30, originalEndLineNumber: 32, modifiedStartLineNumber: 40, modifiedEndLineNumber: 42 }];
    state.lines = lines;
    act(() => state.diffHandler?.());
    await waitFor(() => expect(onCommentsReanchored).toHaveBeenLastCalledWith([{ id: "dc_saved", line: 41, stale: false }]));
    view.unmount();

    onCommentsReanchored.mockReset();
    render(
      <CodeViewer
        path="a.ts"
        file={textFile("a.ts", "const a = 1;")}
        loading={false}
        error={null}
        comments={[saved]}
        onCommentsReanchored={onCommentsReanchored}
      />,
    );
    await waitFor(() => expect(screen.getByTestId("editor")).toBeTruthy());
    expect(onCommentsReanchored).not.toHaveBeenCalled();
  });

  it.each([
    [true, true, 44, "kin-diff-coarse-comments"],
    [false, true, 20, undefined],
    [true, false, 20, undefined],
  ])("diff glyph sizing coarse=%s commentable=%s", async (coarse, commentable, expectedHeight, expectedClass) => {
    stubPointer(coarse);
    render(<CodeViewer {...diffProps({ onCommentLine: commentable ? vi.fn() : undefined })} />);
    await waitFor(() => expect(state.mouseDownHandler).not.toBeNull());
    expect(state.options.lineHeight ?? 20).toBe(expectedHeight);
    expect(state.options.glyphMargin).toBe(commentable);
    expect(state.className).toBe(expectedClass);
  });
});

function loadChromium(): {
  launch(options: { channel: string; headless: boolean }): Promise<{
    newPage(options: { viewport: { width: number; height: number }; hasTouch: boolean }): Promise<{
      on(event: "pageerror", callback: (error: Error) => void): void;
      setDefaultTimeout(timeout: number): void;
      goto(url: string): Promise<unknown>;
      waitForFunction(expression: string): Promise<unknown>;
      evaluate<T>(expression: string): Promise<T>;
      locator(selector: string): { nth(index: number): { boundingBox(): Promise<{ x: number; y: number; width: number; height: number } | null> } };
      touchscreen: { tap(x: number, y: number): Promise<void> };
      mouse: { click(x: number, y: number): Promise<void> };
      close(): Promise<void>;
    }>;
    close(): Promise<void>;
  }>;
} | null {
  const require = createRequire(import.meta.url);
  for (const path of [process.env.PW_CORE, join(homedir(), ".kin/ux-proto-tools/node_modules/playwright-core")]) {
    if (!path) continue;
    try {
      return require(path).chromium;
    } catch {
      // optional
    }
  }
  return null;
}

const chromium = loadChromium();
(chromium ? it : it.skip)(
  "real Monaco glyph sizes measure 44 coarse and 20 fine",
  async () => {
    if (!chromium) return;
    const html = String.raw`<!doctype html><html><head><link rel="stylesheet" href="/src/index.css"></head><body style="margin:0"><div id="root" style="height:90vh"></div><output id="anchor"></output><script type="module">import React from '/node_modules/.vite/deps/react.js';import ReactDOM from '/node_modules/.vite/deps/react-dom_client.js';import CodeViewer from '/src/components/workspace/CodeViewer.tsx';ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(CodeViewer,{path:'notes.md',file:null,loading:false,error:null,diff:{path:'notes.md',original:'old first\nold second',modified:'first change\nsecond change',source:'write'},onCommentLine:a=>document.getElementById('anchor').textContent=JSON.stringify(a)}));</script></body></html>`;
    const serverScript = `import { createServer } from 'vite';const server=await createServer({logLevel:'error',server:{host:'127.0.0.1',port:0,hmr:false},plugins:[{name:'g',configureServer(s){s.middlewares.use('/__glyph',(_r,res,n)=>s.transformIndexHtml('/__glyph',${JSON.stringify(html)}).then(h=>{res.setHeader('Content-Type','text/html');res.end(h)},n))}}]});await server.listen();console.log('GLYPH_URL=http://127.0.0.1:'+server.httpServer.address().port);process.on('SIGTERM',()=>server.close().then(()=>process.exit(0)));`;
    const child = spawn("node", ["--input-type=module", "-e", serverScript], {
      cwd: existsSync(join(process.cwd(), "src/index.css")) ? process.cwd() : join(process.cwd(), "ui"),
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const base = await new Promise<string>((resolve, reject) => {
      let out = "";
      const timer = setTimeout(() => reject(new Error(out)), 20000);
      child.stdout.on("data", (d: Buffer) => {
        out += d.toString();
        const m = /GLYPH_URL=(http:\/\/127\.0\.0\.1:\d+)/.exec(out);
        if (m) {
          clearTimeout(timer);
          resolve(m[1]!);
        }
      });
      child.once("exit", (c) => { clearTimeout(timer); reject(new Error(`exit ${c}: ${out}`)); });
    });
    const browser = await chromium.launch({ channel: "chrome", headless: true });
    try {
      for (const [w, h, coarse] of [[390, 844, true], [820, 1180, true], [1100, 760, false]] as const) {
        const page = await browser.newPage({ viewport: { width: w, height: h }, hasTouch: coarse });
        page.setDefaultTimeout(20000);
        await page.goto(`${base}/__glyph`);
        await page.waitForFunction("document.querySelectorAll('.modified .kin-diff-comment-glyph').length === 2");
        const box = await page.locator(".modified .kin-diff-comment-glyph").nth(0).boundingBox();
        expect(box?.width).toBe(coarse ? 44 : 20);
        expect(box?.height).toBe(coarse ? 44 : 20);
        await page.close();
      }
    } finally {
      await browser.close();
      if (child.pid) process.kill(-child.pid, "SIGTERM");
    }
  },
  120000,
);
