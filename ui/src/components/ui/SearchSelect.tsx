import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type Ref,
} from "react";
import { useT } from "../../i18n/react";
import { isImeKeyEvent } from "../../lib/ime";
import { hasFinePointer } from "../../lib/pointer";
import Sheet from "../mobile/Sheet";
import { IconCheck, IconChevronDown, IconSearch } from "../icons";
import Popover from "./Popover";

export type SearchSelectOption = {
  id: string;
  label: string;
  /** Secondary text after the label — a model's tier, a gateway's name. */
  detail?: string;
  group?: string;
  /** A mark before the label — an agent's avatar tile. */
  leading?: ReactNode;
};

type Props = {
  /** Accessible name of the control, and the sheet's heading. */
  label: string;
  value: string;
  options: SearchSelectOption[];
  onChange: (id: string) => void;
  /** Trigger text when `value` is not one of `options` (a typed model id). */
  display?: string;
  title?: string;
  disabled?: boolean;
  bordered?: boolean;
  variant?: "chip" | "field";
  className?: string;
  placement?: "top" | "bottom";
  searchable?: boolean;
  searchPlaceholder?: string;
  emptyLabel?: string;
  describedBy?: string;
};

const PANEL_WIDTH = 288;
const PANEL_MAX_HEIGHT = 360;

function matches(option: SearchSelectOption, needle: string): boolean {
  return [option.label, option.id, option.detail ?? ""].some((text) =>
    text.toLowerCase().includes(needle),
  );
}

type OptionRun = { heading: string | null; options: SearchSelectOption[] };

/** Split the flat, already-filtered options into the runs their headings name. */
function groupRuns(options: SearchSelectOption[]): OptionRun[] {
  const runs: OptionRun[] = [];
  for (const option of options) {
    const heading = option.group || null;
    const last = runs[runs.length - 1];
    if (last && last.heading === heading) last.options.push(option);
    else runs.push({ heading, options: [option] });
  }
  return runs;
}

type TriggerProps = {
  label: string;
  current: string;
  open: boolean;
  hasPopup: "listbox" | "dialog";
  disabled?: boolean;
  className: string;
  buttonRef?: Ref<HTMLButtonElement>;
  title?: string;
  /** The panel this button opens, while it is open. */
  controls?: string;
  /** The caption that says what the chosen value affects. */
  describedBy?: string;
  onClick: () => void;
};

function Trigger({
  label,
  current,
  open,
  hasPopup,
  disabled,
  className,
  buttonRef,
  title,
  controls,
  describedBy,
  onClick,
}: TriggerProps) {
  const tr = useT();
  return (
    <button
      ref={buttonRef}
      type="button"
      disabled={disabled}
      onClick={onClick}
      aria-label={`${label}${tr("common.labelSeparator")}${current}`}
      aria-describedby={describedBy}
      aria-haspopup={hasPopup}
      aria-expanded={open}
      aria-controls={controls}
      title={title ?? current}
      className={className}
    >
      <span className="truncate">{current}</span>
      <IconChevronDown size={11} className="flex-none opacity-70" />
    </button>
  );
}

type ChooserProps = {
  label: string;
  options: SearchSelectOption[];
  value: string;
  onSelect: (id: string) => void;
  searchable: boolean;
  searchPlaceholder: string;
  emptyLabel: string;
  autoFocus: boolean;
  listbox: boolean;
  /** Id of the list element, so the desktop trigger can point at it. */
  listId: string;
  onDismiss?: () => void;
  listClassName?: string;
};

function Chooser({
  label,
  options,
  value,
  onSelect,
  searchable,
  searchPlaceholder,
  emptyLabel,
  autoFocus,
  listbox,
  listId,
  onDismiss,
  listClassName = "",
}: ChooserProps) {
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const selectedRef = useRef<HTMLButtonElement>(null);

  const needle = query.trim().toLowerCase();
  const shown = needle ? options.filter((option) => matches(option, needle)) : options;

  useEffect(() => {
    if (!autoFocus) return;
    if (searchable) inputRef.current?.focus();
    else listRef.current?.focus();
  }, [autoFocus, searchable]);

  useEffect(() => {
    selectedRef.current?.scrollIntoView?.({ block: "nearest" });
  }, []);

  const rows = () =>
    Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>("[data-search-option]") ?? []);

  const focusRow = (index: number) => {
    const all = rows();
    if (all.length === 0) return;
    all[Math.max(0, Math.min(index, all.length - 1))]?.focus();
  };

  const handleNavKey = (
    event: ReactKeyboardEvent<HTMLElement>,
    actions: Record<string, () => void>,
  ) => {
    if (isImeKeyEvent(event.nativeEvent)) return;
    if (event.key === "Tab") {
      if (onDismiss) event.stopPropagation();
      onDismiss?.();
      return;
    }
    const fn = actions[event.key];
    if (!fn) return;
    event.preventDefault();
    fn();
  };

  const onListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const all = rows();
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    handleNavKey(event, {
      ArrowDown: () => focusRow(at + 1),
      // Out of the top of the list, back into the field that filters it.
      ArrowUp: () => (at <= 0 && searchable ? inputRef.current?.focus() : focusRow(at - 1)),
      Home: () => focusRow(0),
      End: () => focusRow(all.length - 1),
    });
  };

  const onSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    handleNavKey(event, {
      ArrowDown: () => focusRow(0),
      ArrowUp: () => focusRow(rows().length - 1),
      ...(shown[0] ? { Enter: () => onSelect(shown[0].id) } : {}),
    });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {searchable ? (
        <label className="relative flex flex-none items-center">
          <IconSearch size={13} className="pointer-events-none absolute left-2.5 text-kin-muted" />
          <input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onSearchKeyDown}
            placeholder={searchPlaceholder}
            aria-label={searchPlaceholder}
            role={listbox ? "combobox" : undefined}
            aria-expanded={listbox ? true : undefined}
            aria-controls={listbox ? listId : undefined}
            aria-autocomplete={listbox ? "list" : undefined}
            className={[
              "w-full rounded-lg border border-transparent bg-[var(--kin-fill)] pl-8 pr-2 text-body text-kin-text outline-none transition-colors placeholder:text-kin-muted focus:border-kin-blue/40 focus:bg-[var(--kin-fill-strong)]",
              listbox ? "h-8" : "h-11",
            ].join(" ")}
          />
        </label>
      ) : null}
      <div
        ref={listRef}
        id={listId}
        role={listbox ? "listbox" : undefined}
        aria-label={listbox ? label : undefined}
        tabIndex={!searchable && autoFocus ? 0 : undefined}
        onKeyDown={onListKeyDown}
        className={["mt-1", listClassName].filter(Boolean).join(" ")}
      >
        {groupRuns(shown).map((run, runIndex) => (
          <div
            key={`${run.heading ?? "__ungrouped"}-${runIndex}`}
            role={listbox || run.heading ? "group" : undefined}
            aria-label={run.heading ?? undefined}
          >
            {run.heading ? (
              <div
                aria-hidden={listbox ? true : undefined}
                className={[
                  "px-2 pb-0.5 text-micro font-semibold uppercase tracking-label text-kin-muted",
                  runIndex === 0 ? "pt-1" : "pt-2",
                ].join(" ")}
              >
                {run.heading}
              </div>
            ) : null}
            {run.options.map((option) => {
              const selected = option.id === value;
              return (
                <button
                  key={option.id || "__default"}
                  ref={selected ? selectedRef : undefined}
                  type="button"
                  data-search-option
                  role={listbox ? "option" : undefined}
                  tabIndex={listbox ? -1 : undefined}
                  aria-selected={listbox ? selected : undefined}
                  aria-current={!listbox && selected ? "true" : undefined}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => onSelect(option.id)}
                  className={[
                    "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left transition-colors",
                    "hover:bg-[var(--kin-fill-strong)] focus:bg-[var(--kin-fill-strong)] focus:outline-none",
                    listbox ? "text-body" : "min-h-12 text-subtitle",
                    selected ? "text-kin-text" : "text-kin-secondary",
                  ].join(" ")}
                >
                  {option.leading ? <span className="flex-none">{option.leading}</span> : null}
                  <span className="min-w-0 flex-1 truncate">
                    {option.label}
                    {option.detail ? (
                      <span className={listbox ? "text-kin-muted" : "text-caption text-kin-muted"}>
                        {" · "}
                        {option.detail}
                      </span>
                    ) : null}
                  </span>
                  {selected ? (
                    <IconCheck size={13} className="flex-none text-kin-blue-ink" />
                  ) : null}
                </button>
              );
            })}
          </div>
        ))}
      </div>
      {/* The region is mounted before it has anything to say: a live region
          added in the same commit as its text is not reliably announced. */}
      <div
        role="status"
        className={shown.length === 0 ? "px-2 py-3 text-body text-kin-muted" : "sr-only"}
      >
        {shown.length === 0 ? emptyLabel : ""}
      </div>
    </div>
  );
}

function useMediaClose(
  open: boolean,
  query: string,
  closeWhenMatched: boolean,
  onClose: () => void,
) {
  useEffect(() => {
    if (!open || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia(query);
    const onChange = () => {
      if (media.matches === closeWhenMatched) onClose();
    };
    media.addEventListener?.("change", onChange);
    return () => media.removeEventListener?.("change", onChange);
  }, [open, query, closeWhenMatched, onClose]);
}

export default function SearchSelect({
  label,
  value,
  options,
  onChange,
  display,
  title,
  disabled,
  bordered = true,
  variant = "chip",
  className,
  placement = "bottom",
  searchable = false,
  searchPlaceholder,
  emptyLabel,
  describedBy,
}: Props) {
  const tr = useT();
  const [menuOpen, setMenuOpen] = useState(false);
  const [sheetOpen, setSheetOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listId = useId();

  const current = display ?? options.find((option) => option.id === value)?.label ?? value;

  useMediaClose(menuOpen, "(min-width: 640px)", false, () => setMenuOpen(false));
  useMediaClose(sheetOpen, "(min-width: 768px)", true, () => setSheetOpen(false));

  const choose = (id: string) => {
    onChange(id);
    if (menuOpen) triggerRef.current?.focus({ preventScroll: true });
    setMenuOpen(false);
    setSheetOpen(false);
  };

  const triggerBase = [
    variant === "field"
      ? "kin-input flex w-full items-center justify-between gap-2 text-left min-h-11"
      : [
          "inline-flex min-w-0 flex-none items-center gap-1 rounded-lg bg-transparent px-1.5 py-0.5 text-body font-medium sm:text-caption",
          bordered ? "border border-[var(--kin-hairline-strong)]" : "",
        ],
    "focus:outline-none focus:ring-1 focus:ring-kin-focus-ring",
    disabled ? "cursor-default opacity-70" : variant === "field" ? "cursor-pointer" : "cursor-pointer hover:text-kin-text",
    variant === "field" ? className ?? "" : className ?? "text-kin-secondary",
  ]
    .flat()
    .filter(Boolean)
    .join(" ");

  const triggerShared = { label, current, disabled, className: triggerBase, title, describedBy };
  const chooserShared = {
    label,
    options,
    value,
    onSelect: choose,
    searchable,
    searchPlaceholder: searchPlaceholder ?? label,
    emptyLabel: emptyLabel ?? tr("common.noResults"),
    listId,
  };

  return (
    <>
      <span
        className={
          variant === "field"
            ? "relative hidden w-full min-w-0 sm:block"
            : "relative hidden min-w-0 sm:block"
        }
      >
        <Trigger
          {...triggerShared}
          buttonRef={triggerRef}
          open={menuOpen}
          hasPopup="listbox"
          controls={menuOpen ? listId : undefined}
          onClick={() => setMenuOpen((open) => !open)}
        />
        <Popover
          open={menuOpen}
          onOpenChange={setMenuOpen}
          triggerRef={triggerRef}
          label={label}
          placement={placement === "top" ? "above" : "below"}
          align="right"
          width={PANEL_WIDTH}
          maxHeight={PANEL_MAX_HEIGHT}
          className="flex flex-col"
        >
          {/* `data-search-panel` still marks this content for the other layers
              that ask "is a picker open?" — it is inside the shared panel, not
              the panel itself. */}
          <div data-search-panel className="flex min-h-0 flex-1 flex-col">
            <Chooser
              {...chooserShared}
              autoFocus={hasFinePointer()}
              listbox
              onDismiss={() => setMenuOpen(false)}
              listClassName="min-h-0 flex-1 overflow-y-auto kin-scroll"
            />
          </div>
        </Popover>
      </span>

      {/* The phone's trigger is separate, not a `sm:hidden` twin sharing one
          panel: a panel portaled to `document.body` cannot be hidden by a
          media query on an ancestor. Each surface owns its own open state. */}
      <span
        className={variant === "field" ? "block w-full min-w-0 sm:hidden" : "min-w-0 sm:hidden"}
      >
        <Trigger
          {...triggerShared}
          open={sheetOpen}
          hasPopup="dialog"
          onClick={() => setSheetOpen(true)}
        />
      </span>

      <Sheet open={sheetOpen} onClose={() => setSheetOpen(false)} title={label}>
        <Chooser
          {...chooserShared}
          autoFocus={false}
          listbox={false}
          listClassName="max-h-[60dvh] overflow-y-auto kin-scroll"
        />
      </Sheet>
    </>
  );
}
