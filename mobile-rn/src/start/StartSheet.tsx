import type { ReactNode } from "react";
import type { Translate } from "../i18n";
import BottomSheet from "../native/BottomSheet";

export type StartSheetProps = {
  visible: boolean;
  t: Translate;
  onClose: () => void;
  dismiss?: () => boolean;
  children: ReactNode;
};

export default function StartSheet({ visible, t, onClose, dismiss, children }: StartSheetProps) {
  return (
    <BottomSheet
      cardTestID="start-sheet-card"
      dismiss={dismiss}
      handleTestID="start-sheet-handle"
      onClose={onClose}
      scrimTestID="start-sheet-scrim"
      scrollable
      t={t}
      testID="start-sheet"
      useNativeDriver={false}
      visible={visible}
    >
      {children}
    </BottomSheet>
  );
}
