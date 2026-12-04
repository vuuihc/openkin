// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setLocale, t } from "../../i18n";
import { useAppStore } from "../../store/appStore";
import { ApiError, type Upload } from "../../api/client";
import Composer from "./Composer";
import RunConfigControl from "./RunConfigSheet";

vi.mock("../../api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/client")>()),
  uploadFileWithProgress: vi.fn(),
}));

import { uploadFileWithProgress } from "../../api/client";

const mockedUpload = vi.mocked(uploadFileWithProgress);
const createObjectURL = vi.fn((blob: Blob) => `blob:${(blob as File).name}`);
const revokeObjectURL = vi.fn();

function setup(props: Partial<Parameters<typeof Composer>[0]> = {}) {
  const onSubmit = vi.fn();
  const onAttachmentsChange = vi.fn();
  const utils = render(
    <Composer onSubmit={onSubmit} onAttachmentsChange={onAttachmentsChange} {...props} />,
  );
  const box = screen.getByRole("textbox") as HTMLTextAreaElement;
  const row = utils.container.querySelector<HTMLElement>("[data-kin-composer-row]")!;
  return { onSubmit, onAttachmentsChange, box, row, ...utils };
}

beforeEach(() => {
  setLocale("en");
  mockedUpload.mockReset();
  createObjectURL.mockClear();
  revokeObjectURL.mockClear();
  Object.assign(URL, { createObjectURL, revokeObjectURL });
  useAppStore.setState({ toasts: [] });
  window.history.replaceState({ idx: 0 }, "", "/tasks/t1");
});

describe("Composer send keys and control row", () => {
  it.each([
    ["Enter", "{Enter}", "one\ntwo", false],
    ["Shift+Enter", "{Shift>}{Enter}{/Shift}", "one\ntwo", false],
    ["Meta+Enter", "{Meta>}{Enter}{/Meta}", "one", true],
    ["Ctrl+Enter", "{Control>}{Enter}{/Control}", "one", true],
  ])("%s handles newline vs send", async (_name, key, expectedText, submits) => {
    const user = userEvent.setup();
    const { onSubmit, box } = setup();
    await user.type(box, "one");
    await user.keyboard(key);
    if (!submits) {
      await user.type(box, "two");
      expect(box.value).toBe(expectedText);
      expect(onSubmit).not.toHaveBeenCalled();
    } else {
      expect(onSubmit).toHaveBeenCalledWith(expectedText, undefined);
    }
  });

  it("sends from the send button", async () => {
    const user = userEvent.setup();
    const { onSubmit, box } = setup();
    await user.type(box, "ship it");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(onSubmit).toHaveBeenCalledWith("ship it", undefined);
  });

  it("keeps one non-wrapping control row with card-scoped key hints, run-config slot, and facade buttons", async () => {
    const user = userEvent.setup();
    const cardSized = (el: HTMLElement, variants: string[]) => {
      for (const v of variants) expect(el.classList.contains(v)).toBe(true);
      expect(Array.from(el.classList).filter((c) => /^sm:[wh]-/.test(c))).toEqual([]);
    };

    const { box, row, unmount } = setup({
      footerWide: true,
      footer: (
        <span data-testid="cfg">
          <RunConfigControl
            agentName="Claude Code"
            agentAvatar={{ initials: "C", className: "" }}
            model=""
            models={[]}
            onModelChange={vi.fn()}
            permission="default"
            permissionModes={["default"]}
            onPermissionChange={vi.fn()}
          />
        </span>
      ),
    });

    expect(row.classList.contains("flex-nowrap")).toBe(true);
    expect(row.classList.contains("flex-wrap")).toBe(false);
    expect(row.classList.contains("overflow-x-auto")).toBe(false);
    expect(row.classList.contains("[&>button]:shrink-0")).toBe(true);

    const slot = screen.getByTestId("cfg");
    expect(row.contains(slot)).toBe(true);
    const slotWrap = slot.parentElement!;
    expect(slotWrap.classList.contains("flex-1")).toBe(true);
    expect(slotWrap.classList.contains("min-w-0")).toBe(true);
    expect(slotWrap.classList.contains("overflow-x-auto")).toBe(true);
    expect(within(slot).getByText("Claude Code").classList.contains("@xl:block")).toBe(true);
    expect(within(slot).getByText("Claude Code").classList.contains("sm:block")).toBe(false);

    const attach = within(row).getByRole("button", { name: t("composer.attachFile") });
    const send = within(row).getByRole("button", { name: t("composer.send") });
    expect(send.classList.contains("kin-btn")).toBe(true);
    expect(send.classList.contains("kin-btn-primary")).toBe(false);
    cardSized(attach, ["@xl:w-6", "@xl:h-6"]);
    cardSized(send, ["@xl:h-7", "@xl:w-7"]);

    await user.type(box, "h");
    expect(send.classList.contains("kin-btn-primary")).toBe(true);

    const hints = Array.from(row.querySelectorAll("kbd")).map((k) => k.parentElement!);
    expect(hints).toHaveLength(2);
    for (const hint of hints) {
      expect(hint.classList.contains("flex-none")).toBe(true);
      expect(hint.classList.contains("hidden")).toBe(true);
      expect(hint.classList.contains("@xl:inline-flex")).toBe(true);
      expect(Array.from(hint.classList).filter((c) => /^sm:/.test(c))).toEqual([]);
    }

    const clickInput = vi.spyOn(HTMLInputElement.prototype, "click");
    expect(attach.classList.contains("kin-btn")).toBe(true);
    expect(attach.classList.contains("bg-transparent")).toBe(true);
    fireEvent.click(attach);
    expect(clickInput).toHaveBeenCalledTimes(1);
    clickInput.mockRestore();
    unmount();

    const running = setup({ running: true, onStop: vi.fn() });
    const stop = screen.getByRole("button", { name: t("composer.stop") });
    expect(stop.classList.contains("kin-btn-secondary")).toBe(true);
    cardSized(stop, ["@xl:h-7", "@xl:w-7"]);
    expect(screen.queryByRole("button", { name: t("composer.send") })).toBeNull();
    await user.type(running.box, "next");
    const queue = screen.getByRole("button", { name: t("composer.send") });
    const interrupt = screen.getByRole("button", { name: t("composer.interruptSend") });
    expect(queue.classList.contains("kin-btn-primary")).toBe(true);
    expect(interrupt.classList.contains("kin-btn-secondary")).toBe(true);
    cardSized(queue, ["@xl:h-7", "@xl:w-7"]);
    cardSized(interrupt, ["@xl:h-7", "@xl:w-7"]);
    running.unmount();

    setup({ sendLabel: "Start" });
    cardSized(screen.getByRole("button", { name: "Start" }), ["@xl:h-8"]);
  });
});

describe("Composer refill, layout, failure recovery, and focus", () => {
  const flushAnimationFrame = () =>
    act(async () => {
      await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
    });

  it("refills text and focuses caret at end on focusSignal, keeping prefilled/compact states distinct", () => {
    const prefilled = setup({ initialValue: "from a link" });
    expect(prefilled.box.value).toBe("from a link");
    expect(document.activeElement).not.toBe(prefilled.box);
    prefilled.unmount();

    const raised = setup({ focusSignal: 1, disabled: true });
    expect(document.activeElement).not.toBe(raised.box);
    expect(raised.row.className).toContain("mt-2");
    expect(raised.box.className).toContain("min-h-11");
    expect(raised.box.className).not.toContain("kin-composer-input");
    raised.unmount();

    const { box, row, container, rerender } = setup({ initialValue: "" });
    expect(row.className).toContain("mt-1.5");
    expect(box.className).toContain("kin-composer-input");
    expect(document.activeElement).not.toBe(box);

    const surface = container.querySelector<HTMLElement>("[data-kin-composer-card]")!;
    expect(surface.className).toContain("@container");
    expect(box.parentElement!.className).toContain("@xl:flex-row");
    expect(box.parentElement!.className).not.toContain("sm:flex-row");
    expect(box.className).toContain("@xl:flex-1");
    expect(row.className).toContain("@xl:mt-0");

    fireEvent.pointerDown(screen.getByRole("button", { name: t("composer.attachFile") }));
    expect(document.activeElement).not.toBe(box);
    expect(fireEvent.pointerDown(surface)).toBe(false);
    expect(document.activeElement).toBe(box);

    rerender(<Composer onSubmit={vi.fn()} initialValue="hold that thought" focusSignal={1} />);
    expect(box.value).toBe("hold that thought");
    expect(document.activeElement).toBe(box);
    expect(box.selectionStart).toBe("hold that thought".length);
    expect(box.selectionEnd).toBe("hold that thought".length);
    expect(box.parentElement!.className).toContain("flex-col");
    expect(box.parentElement!.className).not.toContain("@xl:flex-row");
  });

  it("restores draft on failed send unless a refill already arrived", async () => {
    const pendingSubmit = () => {
      let fail: (err: Error) => void = () => undefined;
      const onSubmit = vi.fn(() => new Promise<void>((_res, rej) => { fail = rej; }));
      return { onSubmit, fail: (err: Error) => fail(err) };
    };
    const submitText = (el: HTMLTextAreaElement, text: string) => {
      fireEvent.change(el, { target: { value: text } });
      fireEvent.submit(el.closest("form")!);
    };

    const a = pendingSubmit();
    const first = setup({ onSubmit: a.onSubmit });
    submitText(first.box, "send me");
    expect(first.box.value).toBe("");
    await act(async () => a.fail(new Error("network down")));
    expect(first.box.value).toBe("send me");
    first.unmount();

    const b = pendingSubmit();
    const second = setup({ onSubmit: b.onSubmit });
    submitText(second.box, "send me");
    second.rerender(<Composer onSubmit={b.onSubmit} initialValue="hold that thought" focusSignal={1} />);
    await act(async () => b.fail(Object.assign(new Error("network down"), { keepComposer: true })));
    expect(second.box.value).toBe("hold that thought");
  });

  it("returns focus to textarea after busy send only if reader stayed inside the composer", async () => {
    const onSubmit = vi.fn(() => new Promise<void>(() => undefined));
    const submitDraft = (box: HTMLTextAreaElement, text: string) => {
      fireEvent.change(box, { target: { value: text } });
      fireEvent.submit(box.closest("form")!);
    };

    // Focused box -> busy -> ready returns focus.
    const v1 = setup({ onSubmit });
    v1.box.focus();
    submitDraft(v1.box, "what changed?");
    v1.box.blur();
    v1.rerender(<Composer onSubmit={onSubmit} busy />);
    expect(v1.box.disabled).toBe(true);
    v1.rerender(<Composer onSubmit={onSubmit} busy={false} />);
    await flushAnimationFrame();
    expect(document.activeElement).toBe(v1.box);
    v1.unmount();

    // Started from Send button -> returns focus to box.
    const v2 = setup({ onSubmit });
    fireEvent.change(v2.box, { target: { value: "sent from the button" } });
    const send = screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;
    send.focus();
    fireEvent.submit(v2.box.closest("form")!);
    send.disabled = false;
    send.blur();
    v2.rerender(<Composer onSubmit={onSubmit} busy />);
    v2.rerender(<Composer onSubmit={onSubmit} busy={false} />);
    await flushAnimationFrame();
    expect(document.activeElement).toBe(v2.box);
    v2.unmount();

    // Reader moved focus elsewhere -> keep focus elsewhere.
    const v3 = render(
      <>
        <Composer onSubmit={onSubmit} />
        <button>elsewhere</button>
      </>,
    );
    const b3 = screen.getByRole("textbox") as HTMLTextAreaElement;
    b3.focus();
    submitDraft(b3, "what changed?");
    v3.rerender(
      <>
        <Composer onSubmit={onSubmit} busy />
        <button>elsewhere</button>
      </>,
    );
    const other = screen.getByRole("button", { name: "elsewhere" });
    other.focus();
    v3.rerender(
      <>
        <Composer onSubmit={onSubmit} busy={false} />
        <button>elsewhere</button>
      </>,
    );
    await flushAnimationFrame();
    expect(document.activeElement).toBe(other);
    v3.unmount();

    // Never focused -> remains unfocused.
    const v4 = setup({ onSubmit });
    expect(document.activeElement).toBe(document.body);
    submitDraft(v4.box, "untouched");
    v4.rerender(<Composer onSubmit={onSubmit} busy />);
    v4.rerender(<Composer onSubmit={onSubmit} busy={false} />);
    await flushAnimationFrame();
    expect(document.activeElement).toBe(document.body);
  });
});

describe("Composer upload placeholders", () => {
  const deferred = <T,>() => {
    let resolve!: (v: T) => void;
    let reject!: (e?: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    return { promise, resolve, reject };
  };
  const file = (name: string) => new File(["kin"], name, { type: "image/png" });
  const upload = (name: string): Upload => ({
    id: `id-${name}`,
    name,
    mime: "image/png",
    size: 3,
    url: `/api/uploads/${name}`,
    path: `/Users/me/.kin/uploads/${name}`,
  });
  const pick = (files: File[]) => {
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files } });
  };

  it("shows queued placeholders, updates progress, swaps in place, and keeps pending items out of prompt/send", async () => {
    const user = userEvent.setup();
    const { onSubmit, onAttachmentsChange, box } = setup();
    const first = deferred<Upload>();
    const second = deferred<Upload>();
    let report: ((percent: number) => void) | undefined;
    mockedUpload
      .mockImplementationOnce((_f, onProgress) => {
        report = onProgress;
        return first.promise;
      })
      .mockImplementationOnce(() => second.promise);

    pick([file("a.png"), file("b.png")]);
    const tiles = screen.getAllByTestId("composer-attachment");
    expect(tiles).toHaveLength(2);
    expect(tiles[0]?.getAttribute("data-pending")).toBe("true");
    expect((screen.getByAltText("a.png") as HTMLImageElement).getAttribute("src")).toBe("blob:a.png");
    expect(screen.getByRole("button", { name: /View b\.png · Waiting to upload…/ })).toBeTruthy();
    expect(screen.getAllByTestId("composer-upload-progress").map((e) => e.textContent)).toEqual(["0%", "…"]);

    await waitFor(() => expect(report).toBeTruthy());
    act(() => report?.(42));
    expect(screen.getAllByTestId("composer-upload-progress").map((e) => e.textContent)).toEqual([
      "42%",
      "…",
    ]);
    expect(screen.getByRole("button", { name: /Uploading · 42%/ })).toBeTruthy();

    await user.type(box, "hello");
    fireEvent.submit(screen.getByRole("button", { name: "Send" }).closest("form")!);
    expect(onSubmit).not.toHaveBeenCalled();

    await act(async () => first.resolve(upload("a.png")));
    const afterFirst = screen.getAllByTestId("composer-attachment");
    expect(afterFirst[0]?.getAttribute("data-pending")).toBeNull();
    expect(afterFirst[0]?.getAttribute("title")).toContain("a.png");
    expect(afterFirst[1]?.getAttribute("data-pending")).toBe("true");
    expect((screen.getByAltText("a.png") as HTMLImageElement).getAttribute("src")).toBe("blob:a.png");
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);

    await act(async () => second.resolve(upload("b.png")));
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(onSubmit).toHaveBeenCalledWith(
      "hello\n\nAttached files:\n- a.png: /Users/me/.kin/uploads/a.png\n- b.png: /Users/me/.kin/uploads/b.png",
      undefined,
    );
    const persisted = onAttachmentsChange.mock.calls.flatMap((c) => c[0] as { id: string }[]);
    expect(persisted.every((i) => !i.id.startsWith("pending-"))).toBe(true);
  });

  it("keeps Send disabled across overlapping paste and pick until both resolve", async () => {
    const user = userEvent.setup();
    const { onSubmit, box } = setup();
    const first = deferred<Upload>();
    const second = deferred<Upload>();
    mockedUpload.mockImplementationOnce(() => first.promise).mockImplementationOnce(() => second.promise);

    pick([file("a.png")]);
    await user.type(box, "hello");
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(paste, "clipboardData", { value: { files: [file("b.png")] } });
    fireEvent(box, paste);
    expect(screen.getAllByTestId("composer-attachment")).toHaveLength(2);

    await act(async () => first.resolve(upload("a.png")));
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => second.resolve(upload("b.png")));
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("drops a failed upload while keeping siblings, revokes blob URLs, and opens/closes image viewer", async () => {
    const user = userEvent.setup();
    const { onAttachmentsChange, unmount } = setup();
    const failed = deferred<Upload>();
    const kept = deferred<Upload>();
    mockedUpload.mockImplementationOnce(() => failed.promise).mockImplementationOnce(() => kept.promise);

    pick([file("bad.png"), file("good.png")]);
    await act(async () => failed.reject(new ApiError(500, "disk full")));
    await act(async () => kept.resolve(upload("good.png")));

    await waitFor(() => expect(screen.getAllByTestId("composer-attachment")).toHaveLength(1));
    expect(screen.getByAltText("good.png")).toBeTruthy();
    expect(screen.queryByAltText("bad.png")).toBeNull();
    expect(onAttachmentsChange).toHaveBeenLastCalledWith([expect.objectContaining({ name: "good.png" })]);
    expect(useAppStore.getState().toasts.map((t) => t.message)).toContain("disk full");
    unmount();

    setup();
    mockedUpload.mockResolvedValueOnce(upload("a.png"));
    pick([file("a.png")]);
    const thumb = await screen.findByRole("button", { name: "View a.png" });
    await user.click(thumb);
    const dialog = await screen.findByRole("dialog", { name: "a.png" });
    expect(within(dialog).getByRole("img", { name: "a.png" })).toBeTruthy();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(thumb);

    await user.click(screen.getByRole("button", { name: "Remove" }));
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:a.png");
    expect(screen.queryByTestId("composer-attachment")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
