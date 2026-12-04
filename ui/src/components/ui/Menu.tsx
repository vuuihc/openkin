import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { useCoarsePointer } from "../../hooks/useMediaQuery";
import { isImeKeyEvent } from "../../lib/ime";
import { IconCheck, IconSearch, IconX } from "../icons";
import Button from "./Button";
import Popover from "./Popover";

export type MenuItem = {
  id: string;
  label: string;
  icon?: ReactNode;
  disabled?: boolean;
  description?: string;
  /** Renders role="menuitemradio" with aria-checked when defined. */
  checked?: boolean;
  keepOpen?: boolean;
  onSelect: () => void;
};

export type MenuSearch = {
  value: string;
  onChange: (value: string) => void;
  /** Accessible name of the field. */
  label: string;
  placeholder: string;
  /** Accessible name of the clear control. */
  clearLabel: string;
};

export type MenuProps = {
  /** Controlled: the caller owns the trigger's click and the open state. */
  open: boolean;
  /** Asked to close by Escape, an outside pointer or a chosen row. */
  onOpenChange: (open: boolean) => void;
  /** The caller's trigger element, borrowed for anchoring and focus return. */
  triggerRef: RefObject<HTMLElement | null>;
  /** Accessible name of the menu. The caller's visible label, not new text. */
  label: string;
  items: MenuItem[];
  initialFocusId?: string;
  /** Preferred side; the underlying layer flips it when that side has no room. */
  placement?: "above" | "below";
  /** Edge of the trigger the panel lines up with. */
  align?: "left" | "right";
  width?: number;
  search?: MenuSearch;
  footer?: ReactNode;
  emptyLabel?: string;
  sheetLayer?: boolean;
};

/** How long a typeahead buffer survives between keystrokes. */
const TYPEAHEAD_MS = 500;

export default function Menu({
  open,
  onOpenChange,
  triggerRef,
  label,
  items,
  initialFocusId,
  placement = "below",
  align = "left",
  width = 240,
  search,
  footer,
  emptyLabel,
  sheetLayer,
}: MenuProps) {
  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  const coarse = useCoarsePointer();
  const searchRef = useRef<HTMLInputElement>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const typed = useRef({ text: "", timer: undefined as number | undefined });

  const enabled = items.filter((item) => !item.disabled);
  const preferred =
    initialFocusId != null && enabled.some((item) => item.id === initialFocusId)
      ? initialFocusId
      : null;
  const active =
    activeId !== null && enabled.some((item) => item.id === activeId)
      ? activeId
      : (preferred ?? enabled[0]?.id ?? null);

  useEffect(() => {
    if (open) return;
    setActiveId(null);
    typed.current.text = "";
    if (typed.current.timer) window.clearTimeout(typed.current.timer);
    typed.current.timer = undefined;
  }, [open]);

  useEffect(
    () => () => {
      if (typed.current.timer) window.clearTimeout(typed.current.timer);
    },
    [],
  );

  /** The row the reader is on, read from focus rather than from state. */
  const focusedId = (): string | null => {
    for (const [id, node] of rowRefs.current) {
      if (node === document.activeElement) return id;
    }
    return active;
  };

  const focusItem = (id: string | null | undefined) => {
    if (id == null) return;
    setActiveId(id);
    rowRefs.current.get(id)?.focus({ preventScroll: true });
  };

  const move = (delta: 1 | -1) => {
    if (enabled.length === 0) return;
    const at = enabled.findIndex((item) => item.id === focusedId());
    const next =
      at === -1
        ? enabled[delta === 1 ? 0 : enabled.length - 1]
        : enabled[(at + delta + enabled.length) % enabled.length];
    focusItem(next.id);
  };

  const typeahead = (char: string) => {
    typed.current.text += char.toLowerCase();
    if (typed.current.timer) window.clearTimeout(typed.current.timer);
    typed.current.timer = window.setTimeout(() => {
      typed.current.text = "";
      typed.current.timer = undefined;
    }, TYPEAHEAD_MS);

    const buffer = typed.current.text;
    const at = enabled.findIndex((item) => item.id === focusedId());
    const ordered = [...enabled.slice(at + 1), ...enabled.slice(0, at + 1)];
    const match = ordered.find((item) => item.label.toLowerCase().startsWith(buffer));
    if (match) focusItem(match.id);
  };

  const choose = (item: MenuItem) => {
    if (item.disabled) return;
    item.onSelect();
    if (item.keepOpen) return;
    onOpenChange(false);
    triggerRef.current?.focus({ preventScroll: true });
  };

  const runNavKey = (
    event: ReactKeyboardEvent<HTMLElement>,
    actions: Record<string, () => void>,
  ): boolean => {
    if (isImeKeyEvent(event.nativeEvent)) return false;
    if (event.altKey || event.ctrlKey || event.metaKey) return false;
    const action = actions[event.key];
    if (!action) return false;
    event.preventDefault();
    action();
    return true;
  };

  const onSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    runNavKey(event, {
      // Into the list where the reader already is, not at its top.
      ArrowDown: () => focusItem(preferred ?? enabled[0]?.id),
      // Up from the field wraps to the last row, the mirror of Down.
      ArrowUp: () => focusItem(enabled[enabled.length - 1]?.id),
      Enter: () => {
        if (enabled[0]) choose(enabled[0]);
      },
    });
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const activateFocused = () => {
      const item = items.find((candidate) => candidate.id === focusedId());
      if (item) choose(item);
    };
    const handled = runNavKey(event, {
      ArrowDown: () => move(1),
      ArrowUp: () => {
        if (search && focusedId() === enabled[0]?.id) {
          searchRef.current?.focus({ preventScroll: true });
          return;
        }
        move(-1);
      },
      Home: () => focusItem(enabled[0]?.id),
      End: () => focusItem(enabled[enabled.length - 1]?.id),
      Enter: activateFocused,
      " ": activateFocused,
    });
    if (!handled && !isImeKeyEvent(event.nativeEvent) && !event.altKey && !event.ctrlKey && !event.metaKey && event.key.length === 1) {
      event.preventDefault();
      typeahead(event.key);
    }
  };

  const chooseProps = (item: MenuItem) => ({
    role: item.checked === undefined ? ("menuitem" as const) : ("menuitemradio" as const),
    "aria-checked": item.checked,
    "aria-disabled": item.disabled || undefined,
    tabIndex: item.id === active ? 0 : -1,
    onClick: () => choose(item),
  });

  return (
    <Popover
      open={open}
      onOpenChange={onOpenChange}
      triggerRef={triggerRef}
      label={label}
      placement={placement}
      align={align}
      width={width}
      maxHeight={360}
      sheetLayer={sheetLayer}
    >
      {search ? (
        <div data-menu-search className="sticky top-0 z-10 -mx-1.5 -mt-1.5 bg-kin-elevated pt-1.5">
          <div className="flex min-h-11 items-center gap-2 border-b border-[var(--kin-hairline)] px-3 focus-within:bg-[var(--kin-fill)] focus-within:outline focus-within:outline-2 focus-within:-outline-offset-2 focus-within:outline-kin-focus-ring">
            <IconSearch size={14} className="flex-none text-kin-muted" />
            <input
              ref={searchRef}
              value={search.value}
              onChange={(event) => search.onChange(event.target.value)}
              onKeyDown={onSearchKeyDown}
              placeholder={search.placeholder}
              aria-label={search.label}
              className="min-h-11 min-w-0 flex-1 bg-transparent text-strong text-kin-text outline-none placeholder:text-kin-muted"
            />
            {search.value ? (
              <Button
                variant="quiet"
                onClick={() => search.onChange("")}
                aria-label={search.clearLabel}
                title={search.clearLabel}
                className={
                  coarse
                    ? "h-11 w-11 flex-none rounded-full p-0"
                    : "h-7 w-7 flex-none rounded-full p-0"
                }
              >
                <IconX size={13} className="text-kin-muted" />
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
      <div role="menu" aria-label={label} onKeyDown={onKeyDown}>
        {items.map((item) => (
          <div
            key={item.id}
            ref={(node) => {
              if (node) rowRefs.current.set(item.id, node);
              else rowRefs.current.delete(item.id);
            }}
            {...chooseProps(item)}
            onMouseDown={item.disabled ? (event) => event.preventDefault() : undefined}
            className={[
              `flex ${coarse ? "min-h-11" : "min-h-9"} w-full cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-body transition-colors`,
              item.disabled
                ? "cursor-default text-kin-muted opacity-60"
                : "text-kin-secondary hover:bg-[var(--kin-fill-strong)] focus:bg-[var(--kin-fill-strong)] focus:text-kin-text focus:outline-none focus-visible:ring-1 focus-visible:ring-kin-focus-ring",
            ].join(" ")}
          >
            {item.icon ? (
              <span className="flex-none" aria-hidden="true">
                {item.icon}
              </span>
            ) : null}
            <span className="min-w-0 flex-1">
              <span className="block truncate">{item.label}</span>
              {item.description ? (
                <span className="block text-caption text-kin-muted">{item.description}</span>
              ) : null}
            </span>
            {item.checked ? (
              <span className="flex-none" aria-hidden="true">
                <IconCheck size={12} />
              </span>
            ) : null}
          </div>
        ))}
      </div>
      {items.length === 0 && emptyLabel ? (
        <p className="px-2 py-2 text-body text-kin-muted">{emptyLabel}</p>
      ) : null}
      {footer ? (
        <div className="-mx-1.5 -mb-1.5">{footer}</div>
      ) : null}
    </Popover>
  );
}
