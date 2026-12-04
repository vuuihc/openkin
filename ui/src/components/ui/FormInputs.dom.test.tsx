// @vitest-environment jsdom
import { createRef, useState, type FormEvent } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { DEFAULT_LOCALE, setLocale } from "../../i18n";
import Button, { type ButtonVariant } from "./Button";
import PendingBadge from "./PendingBadge";
import TextArea from "./TextArea";
import TextInput from "./TextInput";

beforeEach(() => setLocale("en"));
afterEach(() => setLocale(DEFAULT_LOCALE));

describe("Button", () => {
  it("forwards ref, enforces disabled/aria-busy/variants/focus styles, and avoids implicit form submit", async () => {
    const ref = createRef<HTMLButtonElement>();
    const onClick = vi.fn();
    render(<Button ref={ref} aria-label="Stop the run" disabled onClick={onClick}>Stop</Button>);
    expect(ref.current).toBeInstanceOf(HTMLButtonElement);
    await userEvent.click(screen.getByRole("button", { name: "Stop the run" }));
    expect(onClick).not.toHaveBeenCalled();

    cleanup();
    const variants: ButtonVariant[] = ["default", "secondary", "quiet", "approve", "deny"];
    render(
      <>
        <Button>Send</Button>
        <Button variant="quiet">Attach</Button>
        <Button isLoading>Saving…</Button>
        <Button variant="approve">Approve</Button>
        <Button variant="deny">Deny</Button>
        {variants.map((v) => <Button key={v} variant={v} disabled aria-label={`${v} action`}>{v}</Button>)}
      </>,
    );
    const primary = screen.getByRole("button", { name: "Send" });
    const quiet = screen.getByRole("button", { name: "Attach" });
    await userEvent.tab();
    expect(document.activeElement).toBe(primary);
    await userEvent.tab();
    expect(document.activeElement).toBe(quiet);
    expect(primary.className).toContain("kin-btn-primary");
    expect(quiet.className).not.toContain("kin-btn-primary");
    expect(screen.getByRole("button", { name: "Saving…" }).getAttribute("aria-busy")).toBe("true");
    expect(screen.getByRole("button", { name: "Approve" }).className).toContain("kin-btn-approve");
    expect(screen.getByRole("button", { name: "Deny" }).className).toContain("kin-btn-deny");
    for (const v of variants) {
      const btn = screen.getByRole("button", { name: `${v} action` });
      expect(btn.getAttribute("type")).toBe("button");
      expect(btn.hasAttribute("disabled")).toBe(true);
    }

    cleanup();
    const submit = vi.fn((e: FormEvent<HTMLFormElement>) => e.preventDefault());
    const { rerender } = render(<form onSubmit={submit}><Button>Save</Button></form>);
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(submit).not.toHaveBeenCalled();
    rerender(<form onSubmit={submit}><Button type="submit">Save</Button></form>);
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(submit).toHaveBeenCalledTimes(1);
  });
});

describe("TextInput & TextArea", () => {
  it("wires label, sr-only label, aria-describedby merge, error/warning aria-invalid, kin-input floor, and ref", async () => {
    const inputRef = createRef<HTMLInputElement>();
    const { rerender } = render(
      <TextInput id="base-url" aria-describedby="page-error" label="Base URL" hint="Ends in /v1" status={{ type: "error", message: "Bad URL" }} value="" onChange={() => {}} />,
    );
    let inp = screen.getByLabelText("Base URL") as HTMLInputElement;
    expect(inp.getAttribute("aria-describedby")).toBe("page-error base-url-hint base-url-status");
    expect(inp.getAttribute("aria-invalid")).toBe("true");
    expect(inp.className).toContain("kin-input");

    rerender(<TextInput label="Base URL" hint="" status={{ type: "warning", message: "Unusual host" }} className="min-h-9 font-mono" value="" onChange={() => {}} />);
    inp = screen.getByLabelText("Base URL") as HTMLInputElement;
    expect(inp.hasAttribute("aria-invalid")).toBe(false);
    expect(inp.className).toContain("min-h-9");
    expect(inp.className).not.toContain("min-h-11");

    rerender(<TextInput ref={inputRef} isLabelHidden label="Model" className="sm:min-h-0" defaultValue="" />);
    expect(screen.getByText("Model").className).toContain("sr-only");
    expect(inputRef.current!.className).toContain("min-h-11");
    expect(inputRef.current!.className).toContain("sm:min-h-0");
    await userEvent.type(inputRef.current!, "Local");
    expect(inputRef.current!.value).toBe("Local");

    cleanup();
    const areaRef = createRef<HTMLTextAreaElement>();
    function ControlledArea() {
      const [val, setVal] = useState("");
      return (
        <TextArea
          ref={areaRef}
          id="notes"
          aria-describedby="page-error"
          isLabelHidden
          label="Release notes"
          hint="Markdown allowed"
          status={{ type: "warning", message: "Looks long" }}
          className="min-h-40 font-mono"
          rows={4}
          value={val}
          onChange={(e) => setVal(e.target.value)}
        />
      );
    }
    render(<ControlledArea />);
    const field = areaRef.current!;
    expect(field).toBeInstanceOf(HTMLTextAreaElement);
    expect(field.rows).toBe(4);
    expect(screen.getByText("Release notes").className).toContain("sr-only");
    expect(field.getAttribute("aria-describedby")).toBe("page-error notes-hint notes-status");
    expect(field.hasAttribute("aria-invalid")).toBe(false);
    expect(field.className).toContain("kin-input");
    expect(field.className).not.toContain("min-h-11");
    await userEvent.type(field, "Two lines");
    expect(field.value).toBe("Two lines");
  });
});

describe("PendingBadge", () => {
  it("hides at 0 and caps >9 with full waiting count text", () => {
    const { container, rerender } = render(<PendingBadge count={0} />);
    expect(container.firstChild).toBeNull();
    rerender(<PendingBadge count={12} />);
    expect(screen.getByText("9+")).toBeTruthy();
    expect(screen.getByText("12 waiting for you")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
