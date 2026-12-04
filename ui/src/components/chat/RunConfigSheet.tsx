import { useId, useRef, useState, type ReactNode, type RefObject } from "react";
import type { AgentInfo } from "../../api/client";
import { useMinWidth } from "../../hooks/useMinWidth";
import { useCoarsePointer } from "../../hooks/useMediaQuery";
import { useT } from "../../i18n/react";
import { agentAvatarMeta } from "../../lib/agentMention";
import {
  CUSTOM_MODEL_ID,
  isListedModel,
  modelPickTarget,
  modelPickerLabel,
  modelPickerOptions,
  modelPickerSelection,
  type AgentModelOption,
} from "../../lib/agentModels";
import {
  normalizePermissionMode,
  PERMISSION_MODE_LABEL_KEY,
  type PermissionMode,
} from "../../lib/permissionMode";
import { IconX } from "../icons";
import Sheet, { useSheetLayer } from "../mobile/Sheet";
import Button from "../ui/Button";
import Menu from "../ui/Menu";
import Popover from "../ui/Popover";

export type RunConfigAvatar = { initials: string; className: string };

export type RunConfigControlProps = {
  /** The host agent's display name, shown on the face and the Agent row. */
  agentName: string;
  /** The host agent's id, for marking the current Agent row in the sheet. */
  agentId?: string;
  agentAvatar: RunConfigAvatar;
  /** Selected model id; "" is the agent / provider default. */
  model: string;
  models: AgentModelOption[];
  onModelChange: (modelId: string) => void;
  permission: PermissionMode | string;
  /** The modes the machine running this session actually offers. */
  permissionModes: PermissionMode[];
  onPermissionChange: (mode: PermissionMode) => void;
  disabled?: boolean;
  className?: string;
  fallbackModelLabel?: string;
  agents?: AgentInfo[];
  onAgentChange?: (agentId: string) => void;
  extraRows?: ReactNode;
  /** One line under the rows: what applies when, and what is fixed. */
  note?: string;
};

/** The face's model text: the catalog label, or the id's tail for a custom one. */
function faceModelLabel(model: string, models: AgentModelOption[], fallback: string): string {
  const current = model.trim();
  if (!current) return fallback;
  const listed = models.find((m) => m.id === current);
  return listed ? modelPickerLabel(listed) : modelPickerLabel({ id: current });
}

function AgentAvatarBadge({ avatar, flexNone = true }: { avatar: RunConfigAvatar; flexNone?: boolean }) {
  return (
    <span
      className={`flex h-5 w-5 ${flexNone ? "flex-none " : ""}items-center justify-center rounded-md text-micro font-semibold ${avatar.className}`}
    >
      {avatar.initials}
    </span>
  );
}

export default function RunConfigControl(props: RunConfigControlProps) {
  const {
    agentName, agentId, agentAvatar, model, models, onModelChange, permission, permissionModes,
    onPermissionChange, disabled, className = "", fallbackModelLabel, agents, onAgentChange, extraRows, note,
  } = props;
  const tr = useT();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const wide = useMinWidth(768);
  const coarse = useCoarsePointer();
  const current = model.trim();
  const mode = normalizePermissionMode(permission);
  const permissionLabel = tr(PERMISSION_MODE_LABEL_KEY[mode]);
  const modelLabel = faceModelLabel(current, models, fallbackModelLabel ?? tr("modelPicker.default"));

  const body: SheetProps = {
    open, onClose: () => setOpen(false), agentName, agentId, agentAvatar, model: current, models,
    onModelChange, permission: mode, permissionModes, onPermissionChange, disabled, fallbackModelLabel,
    agents, onAgentChange, extraRows, note,
  };

  return (
    <>
      <Button
        ref={triggerRef}
        variant="quiet"
        onClick={() => setOpen((value) => !value)}
        disabled={disabled}
        aria-label={`${tr("runConfig.open")}${tr("common.labelSeparator")}${agentName} · ${modelLabel} · ${permissionLabel}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={`flex h-auto min-w-0 max-w-full items-center justify-start gap-1.5 overflow-hidden rounded-lg px-1.5 py-1 text-left font-normal transition-colors active:bg-[var(--kin-fill)] disabled:opacity-50 [&>span>span]:w-full ${coarse ? "min-h-11!" : "min-h-7!"} ${className}`}
      >
        <span className="flex w-full min-w-0 items-center gap-1.5 overflow-hidden">
          <AgentAvatarBadge avatar={agentAvatar} />
          <span className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
            <span className="hidden min-w-0 max-w-[10rem] flex-none truncate text-caption font-semibold text-kin-secondary @xl:block">
              {agentName}
            </span>
            <span aria-hidden className="hidden flex-none select-none text-kin-muted/60 @xl:block">·</span>
            <span className="min-w-0 flex-1 truncate text-strong text-kin-text">{modelLabel}</span>
            <span aria-hidden className="flex-none select-none text-kin-muted/60">·</span>
            <span className={`flex-none whitespace-nowrap text-caption font-medium ${mode === "yolo" ? "text-kin-orange-ink" : "text-kin-muted"}`}>
              {permissionLabel}
            </span>
          </span>
        </span>
      </Button>
      {wide ? (
        <RunConfigPanel triggerRef={triggerRef} {...body} />
      ) : (
        <Sheet open={open} onClose={body.onClose} title={tr("runConfig.title")} bodyClassName="pb-2">
          {open ? <RunConfigBody {...body} /> : null}
        </Sheet>
      )}
    </>
  );
}

type SheetProps = Omit<RunConfigControlProps, "className"> & { open: boolean; onClose: () => void };

const EXTRA_ROW_POINTER_REACH = '[data-search-panel], [data-kin-sheet], [role="menu"], [role="dialog"]';

function RunConfigPanel({ open, onClose, triggerRef, ...body }: SheetProps & { triggerRef: RefObject<HTMLButtonElement | null> }) {
  const tr = useT();
  const coarse = useCoarsePointer();
  return (
    <Popover
      open={open}
      onOpenChange={(next) => !next && onClose()}
      triggerRef={triggerRef}
      label={tr("runConfig.title")}
      placement="above"
      align="left"
      width={400}
      maxWidth={520}
      maxHeight={560}
      pointerReach={EXTRA_ROW_POINTER_REACH}
    >
      <div className="sticky top-0 z-10 -mx-1.5 -mt-1.5 flex items-center justify-between border-b border-[var(--kin-hairline)] bg-kin-elevated px-3 py-1.5">
        <h2 className="text-caption font-semibold text-kin-secondary">{tr("runConfig.title")}</h2>
        <Button
          variant="quiet"
          onClick={() => {
            onClose();
            triggerRef.current?.focus({ preventScroll: true });
          }}
          aria-label={tr("common.close")}
          className={`${coarse ? "h-11 w-11" : "h-7 w-7"} flex-none p-0`}
        >
          <IconX size={14} className="text-kin-muted" />
        </Button>
      </div>
      <div className="-mx-1.5 -mb-1.5 px-3 pb-3 pt-2">
        <RunConfigBody {...body} optionPlacement="below" />
      </div>
    </Popover>
  );
}

type RowId = "agent" | "model" | "permission";

const PERMISSION_HINT_KEY: Record<PermissionMode, string> = {
  default: "permission.defaultHint",
  accept_edits: "permission.acceptEditsHint",
  yolo: "permission.yoloHint",
};

function RunConfigBody(props: Omit<SheetProps, "open" | "onClose"> & { optionPlacement?: "above" | "below" }) {
  const {
    agentName, agentId, agentAvatar, model, models, onModelChange, permission, permissionModes,
    onPermissionChange, disabled, fallbackModelLabel, agents, onAgentChange, extraRows, note, optionPlacement = "above",
  } = props;
  const tr = useT();
  const [openRow, setOpenRow] = useState<RowId | null>(null);
  const coarse = useCoarsePointer();
  useSheetLayer(Boolean(openRow), () => setOpenRow(null));
  const [query, setQuery] = useState("");
  const [customPicked, setCustomPicked] = useState(false);
  const rowRefs = useRef<Record<RowId, RefObject<HTMLButtonElement | null>>>({
    agent: { current: null }, model: { current: null }, permission: { current: null },
  });
  const customFieldId = useId();

  const mode = normalizePermissionMode(permission);
  const modelOptions = modelPickerOptions(models, { default: tr("modelPicker.default"), custom: tr("modelPicker.custom") });
  const custom = customPicked || (Boolean(model) && !isListedModel(models, model));
  const selection = modelPickerSelection(model, custom);
  const searchable = models.length > 6;
  const normalizedQuery = query.trim().toLowerCase();
  const filtered = searchable && normalizedQuery
    ? modelOptions.filter((o) => [o.label, o.id, o.detail ?? ""].some((s) => s.toLowerCase().includes(normalizedQuery)))
    : modelOptions;
  const modelRows = normalizedQuery ? filtered.filter((o) => o.id !== CUSTOM_MODEL_ID) : filtered;
  const agentPicker = agents && onAgentChange ? agents.filter((a) => a.available) : [];

  function toggleRow(row: RowId) {
    setOpenRow((current) => (current === row ? null : row));
    setQuery("");
  }

  function pickAndClose(row: RowId, apply: () => void) {
    apply();
    setOpenRow(null);
    rowRefs.current[row].current?.focus();
  }

  const menuProps = (row: RowId, label: string) => ({
    open: openRow === row,
    onOpenChange: (next: boolean) => { if (!next) setOpenRow(null); },
    triggerRef: rowRefs.current[row],
    label,
  });

  const triggerProps = (row: RowId, label: string, value: string) => ({
    triggerRef: rowRefs.current[row], label, value, expanded: openRow === row, disabled, onClick: () => toggleRow(row),
  });

  const modelValueLabel = faceModelLabel(model, models, fallbackModelLabel ?? tr("modelPicker.default"));
  const agentLabel = tr("runConfig.agent");
  const modelLabel = tr("modelPicker.label");
  const permissionLabel = tr("permission.label");

  return (
    <div className="flex flex-col gap-1">
      {agentPicker.length > 0 ? (
        <RunConfigSheetRow
          label={agentLabel}
          control={
            <PickerTrigger {...triggerProps("agent", agentLabel, agentName)}>
              <AgentAvatarBadge avatar={agentAvatar} />
              <span className="min-w-0 flex-1 break-words">{agentName}</span>
            </PickerTrigger>
          }
        >
          <Menu
            {...menuProps("agent", agentLabel)}
            items={agentPicker.map((agent) => ({
              id: agent.id,
              label: agent.name,
              icon: <AgentAvatarBadge avatar={agentAvatarMeta(agent.id)} flexNone={false} />,
              checked: agent.id === agentId,
              onSelect: () => pickAndClose("agent", () => onAgentChange?.(agent.id)),
            }))}
            initialFocusId={agentId}
            placement="above"
            width={240}
          />
        </RunConfigSheetRow>
      ) : (
        <RunConfigSheetRow
          label={agentLabel}
          control={
            <div className="flex min-h-10 items-center gap-2 rounded-lg bg-[var(--kin-fill)] px-3 text-strong font-medium text-kin-secondary" title={tr("runConfig.agentLocked")}>
              <AgentAvatarBadge avatar={agentAvatar} />
              <span className="min-w-0 break-words">{agentName}</span>
            </div>
          }
        />
      )}

      <RunConfigSheetRow
        label={modelLabel}
        control={<PickerTrigger {...triggerProps("model", modelLabel, modelValueLabel)}>{modelValueLabel}</PickerTrigger>}
      >
        <Menu
          {...menuProps("model", modelLabel)}
          items={modelRows.map((option) => ({
            id: option.id,
            label: option.label,
            description: option.detail,
            checked: option.id === selection,
            keepOpen: option.id === CUSTOM_MODEL_ID,
            onSelect: () => {
              const target = modelPickTarget(option.id);
              setCustomPicked(target.custom);
              onModelChange(target.value);
            },
          }))}
          initialFocusId={selection}
          placement={optionPlacement}
          width={320}
          sheetLayer
          emptyLabel={tr("modelPicker.searchEmpty")}
          search={searchable ? {
            value: query, onChange: setQuery, label: tr("modelPicker.searchPlaceholder"),
            placeholder: tr("modelPicker.searchPlaceholder"), clearLabel: tr("common.clear"),
          } : undefined}
          footer={custom ? (
            <div className="border-t border-[var(--kin-hairline)] px-3 py-2">
              <label className="text-caption font-medium text-kin-muted" htmlFor={customFieldId}>{tr("modelPicker.customLabel")}</label>
              <input
                id={customFieldId}
                autoFocus={customPicked}
                value={model}
                onChange={(event) => onModelChange(event.target.value)}
                placeholder={tr("modelPicker.customPlaceholder")}
                className={`mt-1 w-full rounded-lg border border-[var(--kin-hairline-strong)] bg-kin-elevated px-2.5 text-strong text-kin-text outline-none placeholder:text-kin-muted focus:ring-1 focus:ring-kin-focus-ring ${coarse ? "min-h-11" : "min-h-10"}`}
              />
            </div>
          ) : undefined}
        />
      </RunConfigSheetRow>

      {permissionModes.length > 0 ? (
        <RunConfigSheetRow
          label={permissionLabel}
          control={
            <PickerTrigger {...triggerProps("permission", permissionLabel, tr(PERMISSION_MODE_LABEL_KEY[mode]))} tone={mode === "yolo" ? "warning" : undefined}>
              {tr(PERMISSION_MODE_LABEL_KEY[mode])}
            </PickerTrigger>
          }
        >
          <Menu
            {...menuProps("permission", permissionLabel)}
            items={permissionModes.map((option) => ({
              id: option,
              label: tr(PERMISSION_MODE_LABEL_KEY[option]),
              description: tr(PERMISSION_HINT_KEY[option]),
              checked: option === mode,
              onSelect: () => pickAndClose("permission", () => onPermissionChange(option)),
            }))}
            initialFocusId={mode}
            placement="above"
            width={288}
            sheetLayer
          />
        </RunConfigSheetRow>
      ) : null}

      {extraRows}
      {note ? <p className="px-1 pt-1 text-caption text-kin-muted">{note}</p> : null}
    </div>
  );
}

export function RunConfigSheetRow({ label, control, children }: { label: string; control: ReactNode; children?: ReactNode }) {
  return (
    <div data-run-config-row>
      <div className="flex items-center gap-3 rounded-xl border border-[var(--kin-hairline)] bg-kin-elevated px-3 py-2">
        <span className="w-20 flex-none text-caption font-semibold text-kin-secondary">{label}</span>
        <div className="min-w-0 flex-1">{control}</div>
      </div>
      {children}
    </div>
  );
}

function PickerTrigger({ triggerRef, label, value, expanded, disabled, onClick, tone, children }: {
  triggerRef: RefObject<HTMLButtonElement | null>; label: string; value: string;
  expanded: boolean; disabled?: boolean; onClick: () => void; tone?: "warning"; children: ReactNode;
}) {
  const tr = useT();
  const coarse = useCoarsePointer();
  return (
    <Button
      ref={triggerRef}
      variant="secondary"
      onClick={onClick}
      disabled={disabled}
      data-run-config-trigger
      aria-label={`${label}${tr("common.labelSeparator")}${value}`}
      aria-haspopup="menu"
      aria-expanded={expanded}
      className={[
        "flex h-auto w-full items-center justify-start rounded-lg border-0 px-3 py-1.5 text-left text-strong font-medium whitespace-normal [&>span>span]:w-full",
        coarse ? "min-h-11!" : "min-h-11",
        expanded ? "bg-[var(--kin-fill-strong)] text-kin-text ring-2 ring-kin-blue/30" : "bg-[var(--kin-fill)] text-kin-text hover:bg-[var(--kin-fill-strong)]",
        disabled ? "opacity-60" : "",
      ].join(" ")}
    >
      <span className={["flex w-full min-w-0 items-center gap-2 whitespace-normal break-words", tone === "warning" && !expanded ? "text-kin-orange-ink" : ""].filter(Boolean).join(" ")}>
        {children}
      </span>
    </Button>
  );
}
