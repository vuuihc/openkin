// @vitest-environment jsdom
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DEFAULT_LOCALE, setLocale, t } from "../../i18n";
import { AstryxProvider } from "../../design/AstryxProvider";
import type { CommentAnchorState, DiffComment } from "./diffCommentAnchor";
import DiffCommentGutter from "./DiffCommentGutter";
import DiffCommentsTray from "./DiffCommentsTray";

const comment = (over: Partial<DiffComment> = {}): DiffComment => ({
  id: "dc_1",
  path: "src/settings.ts",
  hunkHeader: "@@ -10,3 +10,4 @@",
  quote: "const title = settings.title;",
  line: 11,
  text: "This should fall back to the default title.",
  createdAt: 1,
  ...over,
});

const THREE = [
  comment(),
  comment({ id: "dc_2", path: "src/other.ts", hunkHeader: "@@ -1,2 +1,2 @@", quote: "return a + b;", line: 3, text: "a + b can overflow here." }),
  comment({ id: "dc_3", path: "src/third.ts", hunkHeader: "@@ -5,0 +6,1 @@", quote: "// added", line: 6, text: "This comment is unnecessary." }),
];

function Harness({
  initial,
  anchors,
  onJump = vi.fn(),
  onClose = vi.fn(),
  onSend = vi.fn(() => Promise.resolve()),
  onEdit = vi.fn(),
  onRestore = vi.fn(),
}: {
  initial: DiffComment[];
  anchors?: Record<string, CommentAnchorState>;
  onJump?: (value: DiffComment) => void;
  onClose?: () => void;
  onSend?: () => Promise<void>;
  onEdit?: (id: string, text: string) => void;
  onRestore?: (comment: DiffComment, index: number) => void;
}) {
  const [comments, setComments] = useState(initial);
  const [undo, setUndo] = useState<{ comment: DiffComment; index: number } | null>(null);
  return (
    <AstryxProvider>
      <div data-testid="diff-surface" tabIndex={-1} />
      <DiffCommentsTray
        comments={comments}
        anchors={anchors}
        undo={undo}
        onJump={onJump}
        onDelete={(id) => {
          const index = comments.findIndex((item) => item.id === id);
          const deleted = comments[index];
          if (!deleted) return;
          setUndo({ comment: deleted, index });
          setComments((current) => current.filter((item) => item.id !== id));
        }}
        onRestore={(restored, index) => {
          onRestore(restored, index);
          setComments((current) => [...current.slice(0, index), restored, ...current.slice(index)]);
          setUndo(null);
        }}
        onEdit={(id, text) => {
          onEdit(id, text);
          setComments((current) => current.map((item) => (item.id === id ? { ...item, text } : item)));
        }}
        onSend={async () => {
          await onSend();
          setComments([]);
          setUndo(null);
        }}
        onClose={onClose}
        returnFocus={() => screen.getByTestId("diff-surface").focus()}
      />
    </AstryxProvider>
  );
}

const btn = (name: string) => screen.getByRole("button", { name });
const jumpBtn = (path: string, line: number) => btn(t("workspace.comments.jumpToRow", { path, line }));
const deleteBtn = (path: string, line: number) => btn(t("workspace.comments.deleteRow", { path, line }));
const editBtn = (path: string, line: number) => btn(t("workspace.comments.editRow", { path, line }));
const sendBtn = (count: number) => btn(t("workspace.comments.send", { count })) as HTMLButtonElement;
const field = () => screen.getByRole("textbox", { name: t("workspace.comments.fieldLabel") }) as HTMLTextAreaElement;

beforeEach(() => setLocale("en"));
afterEach(() => setLocale(DEFAULT_LOCALE));

describe("DiffCommentGutter", () => {
  const ANCHOR = { path: "src/settings.ts", hunkHeader: "@@ -10,3 +10,4 @@", quote: "const title = settings.title;", line: 11 };

  function renderBox(initialDraft?: string) {
    const onSave = vi.fn();
    const onCancel = vi.fn();
    const returnFocus = vi.fn();
    const view = render(
      <AstryxProvider>
        <div data-testid="diff-surface" tabIndex={-1} />
        <DiffCommentGutter anchor={ANCHOR} initialDraft={initialDraft} onSave={onSave} onCancel={onCancel} returnFocus={returnFocus} />
      </AstryxProvider>,
    );
    return { onSave, onCancel, returnFocus, textarea: field(), view };
  }

  it("autofocuses, shows context, rejects whitespace, trims on save/Cmd+Enter, and keeps draft on Esc", () => {
    const { onSave, onCancel, returnFocus, textarea, view } = renderBox();
    expect(screen.getByText("src/settings.ts:11")).toBeTruthy();
    expect(screen.getByText(ANCHOR.hunkHeader)).toBeTruthy();
    expect(screen.getByText(ANCHOR.quote)).toBeTruthy();
    expect(document.activeElement).toBe(textarea);

    fireEvent.change(textarea, { target: { value: "   \n\t " } });
    fireEvent.click(btn(t("workspace.comments.save")));
    expect(onSave).not.toHaveBeenCalled();
    expect(screen.getByText(t("workspace.comments.empty"))).toBeTruthy();
    expect(textarea.getAttribute("aria-invalid")).toBe("true");

    fireEvent.change(textarea, { target: { value: "  Use the default title here.  " } });
    fireEvent.click(btn(t("workspace.comments.save")));
    expect(onSave).toHaveBeenCalledWith("Use the default title here.");
    expect(returnFocus).toHaveBeenCalledTimes(1);

    fireEvent.change(textarea, { target: { value: "This line is wrong." } });
    fireEvent.keyDown(textarea, { key: "Enter", metaKey: true });
    expect(onSave).toHaveBeenLastCalledWith("This line is wrong.");
    expect(returnFocus).toHaveBeenCalledTimes(2);

    fireEvent.change(textarea, { target: { value: "Second thoughts." } });
    fireEvent.keyDown(textarea, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledWith("Second thoughts.");
    view.rerender(
      <AstryxProvider>
        <DiffCommentGutter anchor={ANCHOR} initialDraft="Second thoughts." onSave={onSave} onCancel={onCancel} returnFocus={returnFocus} />
      </AstryxProvider>,
    );
    expect(field().value).toBe("Second thoughts.");
  });
});

describe("DiffCommentsTray", () => {
  it("renders list, blank-line marker, stacked layout, empty state, and jumps/deletes with focus management", async () => {
    const empty = render(<Harness initial={[]} />);
    expect(empty.container.querySelector("section")).toBeNull();
    empty.unmount();

    const blank = render(<Harness initial={[comment({ quote: "", line: 6 })]} />);
    expect(jumpBtn("src/settings.ts", 6).querySelector("span.font-mono.text-micro")?.textContent).toBe(t("workspace.comments.blankLine"));
    blank.unmount();

    const onJump = vi.fn();
    render(<Harness initial={THREE} onJump={onJump} />);
    for (const item of THREE) {
      expect(screen.getByText(`${item.path}:${item.line}`)).toBeTruthy();
      expect(screen.getByText(item.quote)).toBeTruthy();
      expect(screen.getByText(item.text)).toBeTruthy();
    }
    const tray = screen.getByRole("region", { name: t("workspace.comments.trayTitle") });
    expect(tray.className).toContain("flex-none");

    const row = jumpBtn("src/settings.ts", 11);
    const stack = row.querySelector("span.flex-col");
    expect(stack?.children).toHaveLength(3);
    expect(stack?.className).toContain("w-full");
    expect(stack?.className).toContain("min-w-0");
    expect(row.className).toContain("h-auto!");
    expect(row.className).toContain("min-h-11");

    fireEvent.click(jumpBtn("src/other.ts", 3));
    expect(onJump).toHaveBeenCalledWith(expect.objectContaining({ id: "dc_2", line: 3 }));

    fireEvent.click(row);
    fireEvent.click(deleteBtn("src/settings.ts", 11));
    expect(screen.queryByText("src/settings.ts:11")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(jumpBtn("src/other.ts", 3)));
  });

  it("handles stale and re-anchored rows", () => {
    const staleView = render(<Harness initial={[comment()]} anchors={{ dc_1: { line: 11, stale: true } }} />);
    expect(btn(t("workspace.comments.staleRow", { path: "src/settings.ts", line: 11 }))).toBeTruthy();
    expect(screen.queryByRole("button", { name: t("workspace.comments.jumpToRow", { path: "src/settings.ts", line: 11 }) })).toBeNull();
    expect(screen.getByText(t("workspace.comments.stale"))).toBeTruthy();
    expect(screen.getByText("@@ -10,3 +10,4 @@")).toBeTruthy();
    fireEvent.click(deleteBtn("src/settings.ts", 11));
    expect(screen.queryByText("src/settings.ts:11")).toBeNull();
    staleView.unmount();

    const anchors: Record<string, CommentAnchorState> = { dc_1: { line: 21, stale: false } };
    const onJump = vi.fn((item: DiffComment) => ({ id: item.id, line: anchors[item.id]?.line ?? item.line }));
    render(<Harness initial={[comment()]} anchors={anchors} onJump={onJump} />);
    expect(screen.getByText("src/settings.ts:21")).toBeTruthy();
    expect(screen.queryByText("src/settings.ts:11")).toBeNull();
    expect(screen.queryByText(t("workspace.comments.stale"))).toBeNull();
    fireEvent.click(jumpBtn("src/settings.ts", 21));
    expect(onJump.mock.results[0]?.value).toEqual({ id: "dc_1", line: 21 });
  });

  it.each([{ metaKey: true }, { ctrlKey: true }])("sends on %o Enter and returns focus", async (modifier) => {
    const onSend = vi.fn(() => Promise.resolve());
    render(<Harness initial={THREE} onSend={onSend} />);
    const row = jumpBtn("src/other.ts", 3);
    row.focus();
    fireEvent.keyDown(row, { key: "Enter", ...modifier });
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByText("src/other.ts:3")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("diff-surface")));
  });

  it("handles send click, send failure retention, Esc close, and plain Enter jump", async () => {
    const onFail = vi.fn(() => Promise.reject(new Error("offline")));
    const failView = render(<Harness initial={THREE} onSend={onFail} />);
    const row = jumpBtn("src/settings.ts", 11);
    row.focus();
    fireEvent.keyDown(row, { key: "Enter", metaKey: true });
    await waitFor(() => expect(onFail).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(t("workspace.comments.sendFailed"))).toBeTruthy();
    expect(screen.getByText("src/settings.ts:11")).toBeTruthy();
    expect(document.activeElement).toBe(row);
    expect(sendBtn(3).disabled).toBe(false);
    failView.unmount();

    const onJump = vi.fn();
    const onClose = vi.fn();
    const onSend = vi.fn(() => Promise.resolve());
    const user = userEvent.setup();
    render(<Harness initial={THREE} onJump={onJump} onClose={onClose} onSend={onSend} />);

    const second = jumpBtn("src/other.ts", 3);
    second.focus();
    fireEvent.keyDown(second, { key: "Enter" });
    expect(onSend).not.toHaveBeenCalled();
    await user.keyboard("{Enter}");
    expect(onJump).toHaveBeenCalledTimes(1);

    sendBtn(3).focus();
    fireEvent.keyDown(sendBtn(3), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(document.activeElement).toBe(screen.getByTestId("diff-surface"));

    fireEvent.click(sendBtn(3));
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByText("src/settings.ts:11")).toBeNull());
    expect(await screen.findByText(t("workspace.comments.sent"))).toBeTruthy();
  });

  it("edits in place, validates empty edits, handles Escape/Save focus, and manages single primary button", () => {
    const onEdit = vi.fn();
    const onSend = vi.fn(() => Promise.resolve());
    const onClose = vi.fn();
    render(<Harness initial={THREE} onEdit={onEdit} onSend={onSend} onClose={onClose} />);

    expect(sendBtn(3).disabled).toBe(false);
    expect(sendBtn(3).classList.contains("kin-btn-primary")).toBe(true);

    fireEvent.click(editBtn("src/other.ts", 3));
    expect(field().value).toBe("a + b can overflow here.");
    expect(sendBtn(3).disabled).toBe(true);
    expect(sendBtn(3).classList.contains("kin-btn-primary")).toBe(false);
    expect(sendBtn(3).title).toBe(t("workspace.comments.sendBlockedByEdit"));
    expect(btn(t("workspace.comments.save")).classList.contains("kin-btn-primary")).toBe(true);

    fireEvent.change(field(), { target: { value: "   " } });
    fireEvent.click(btn(t("workspace.comments.save")));
    expect(onEdit).not.toHaveBeenCalled();
    expect(screen.getByText(t("workspace.comments.empty"))).toBeTruthy();
    fireEvent.keyDown(field(), { key: "Escape" });
    expect(document.activeElement).toBe(jumpBtn("src/other.ts", 3));
    expect(sendBtn(3).disabled).toBe(false);
    expect(sendBtn(3).classList.contains("kin-btn-primary")).toBe(true);

    fireEvent.click(editBtn("src/other.ts", 3));
    fireEvent.change(field(), { target: { value: "a + b overflows on 32-bit." } });
    fireEvent.keyDown(field(), { key: "Enter", metaKey: true });
    expect(onSend).not.toHaveBeenCalled();
    expect(onEdit).toHaveBeenCalledWith("dc_2", "a + b overflows on 32-bit.");
    expect(sendBtn(3).disabled).toBe(false);

    fireEvent.click(editBtn("src/settings.ts", 11));
    fireEvent.change(field(), { target: { value: "Fall back to default." } });
    const save = btn(t("workspace.comments.save"));
    save.focus();
    fireEvent.keyDown(save, { key: "Enter", metaKey: true });
    expect(onEdit).toHaveBeenCalledWith("dc_1", "Fall back to default.");

    fireEvent.click(editBtn("src/settings.ts", 11));
    const cancel = btn(t("workspace.comments.cancel"));
    cancel.focus();
    fireEvent.keyDown(cancel, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByText("Fall back to default.")).toBeTruthy();
  });

  it("restores undo at original index, restores diff focus on last delete, and clears undo on send", async () => {
    const onRestore = vi.fn();
    const onSend = vi.fn(() => Promise.resolve());
    const v1 = render(<Harness initial={THREE} onRestore={onRestore} onSend={onSend} />);
    fireEvent.click(deleteBtn("src/other.ts", 3));
    expect(screen.getByText(t("workspace.comments.deleted"))).toBeTruthy();
    fireEvent.click(btn(t("workspace.comments.undo")));
    expect(onRestore).toHaveBeenCalledWith(THREE[1], 1);
    const items = screen.getAllByRole("listitem").map((row) => row.textContent ?? "");
    expect(items[0]).toContain("src/settings.ts:11");
    expect(items[1]).toContain("src/other.ts:3");
    expect(items[2]).toContain("src/third.ts:6");
    await waitFor(() => expect(document.activeElement).toBe(jumpBtn("src/other.ts", 3)));

    fireEvent.click(deleteBtn("src/other.ts", 3));
    fireEvent.click(sendBtn(2));
    await waitFor(() => expect(screen.queryByText(t("workspace.comments.deleted"))).toBeNull());
    expect(screen.queryByRole("button", { name: t("workspace.comments.undo") })).toBeNull();
    v1.unmount();

    render(<Harness initial={[comment()]} />);
    fireEvent.click(deleteBtn("src/settings.ts", 11));
    expect(screen.queryByRole("region", { name: t("workspace.comments.trayTitle") })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("diff-surface")));
    fireEvent.click(btn(t("workspace.comments.undo")));
    expect(screen.getByRole("region", { name: t("workspace.comments.trayTitle") })).toBeTruthy();
  });
});
