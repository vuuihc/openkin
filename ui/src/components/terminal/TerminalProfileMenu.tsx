import { useRef, type RefObject } from "react";
import { type TerminalProfile } from "../../api/client";
import { useT } from "../../i18n/react";
import Menu from "../ui/Menu";

type Props = {
  profiles: TerminalProfile[];
  open: boolean;
  onClose: () => void;
  onSelectProfile: (profileId: string) => void;
  /** The trigger the menu anchors to and returns focus to (the + / chevron control). */
  anchorRef?: RefObject<HTMLElement | null>;
};

export default function TerminalProfileMenu({
  profiles,
  open,
  onClose,
  onSelectProfile,
  anchorRef,
}: Props) {
  const tr = useT();
  const untetheredRef = useRef<HTMLElement | null>(null);

  if (profiles.length === 0) return null;

  return (
    <Menu
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      triggerRef={anchorRef ?? untetheredRef}
      label={tr("terminal.new")}
      placement="below"
      align="right"
      items={profiles.map((profile) => ({
        id: profile.id,
        label: profile.default ? `${profile.name} ${tr("terminal.defaultProfile")}` : profile.name,
        onSelect: () => onSelectProfile(profile.id),
      }))}
    />
  );
}
