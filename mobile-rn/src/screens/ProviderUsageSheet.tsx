import type { Translate } from "../i18n";
import BottomSheet from "../native/BottomSheet";
import type { ProvidersView, UsageWindowDays } from "../providers/providersModel";
import ProviderUsage from "./ProviderUsage";

export type ProviderUsageSheetProps = {
  visible: boolean;
  state: ProvidersView;
  t: Translate;
  onSelectWindow: (days: UsageWindowDays) => void;
  onRefresh?: () => void;
  onClose: () => void;
};

export default function ProviderUsageSheet({
  visible,
  state,
  t,
  onSelectWindow,
  onRefresh,
  onClose,
}: ProviderUsageSheetProps) {
  return (
    <BottomSheet
      barTestID="usage-drag-bar"
      cardTestID="usage-card"
      fullHeight
      handleTestID="usage-drag-handle"
      onClose={onClose}
      scrimTestID="usage-sheet-scrim"
      t={t}
      testID="usage-sheet"
      useNativeDriver
      visible={visible}
    >
      <ProviderUsage
        autoFocus={visible}
        onClose={onClose}
        onRefresh={onRefresh}
        onSelectWindow={onSelectWindow}
        state={state}
        t={t}
      />
    </BottomSheet>
  );
}
