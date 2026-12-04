
import { useEffect, useRef, useMemo } from "react";
import {
  Animated,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  View,
  type GestureResponderEvent,
} from "react-native";
import GlassSurface, { useReduceTransparency } from "../native/GlassSurface";
import { glassFor } from "../native/glass";
import type {
  ProvidersView,
  UsageWindowDays,
} from "../providers/providersModel";
import ProviderUsage from "./ProviderUsage";
import { dragOffset, shouldDismiss } from "./sheetDrag";
import { useTheme } from "../theme/useTheme";
import { radius, scrim } from "../theme/tokens";
import type { Palette } from "../theme/tokens";

type Translate = (
  key: string,
  params?: Record<string, string | number>,
) => string;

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
  const translateY = useRef(new Animated.Value(0)).current;
  const startPageY = useRef<number | null>(null);

  const { colors, scheme } = useTheme();
  const glass = glassFor({
    reduceTransparency: useReduceTransparency(),
    platform: Platform.OS,
    scheme,
  });
  // Only the opaque branch reads this; the blur branch paints transparent.
  const glassColor = glass.kind === "opaque" ? glass.color : "transparent";
  const styles = useMemo(
    () => makeStyles(colors, glassColor),
    [colors, glassColor],
  );

  useEffect(() => () => translateY.stopAnimation(), [translateY]);

  useEffect(() => {
    if (visible) translateY.setValue(0);
  }, [visible, translateY]);

  function handleGrant(event: GestureResponderEvent) {
    startPageY.current = event.nativeEvent.pageY;
  }

  function handleMove(event: GestureResponderEvent) {
    const start = startPageY.current;
    if (start === null) return;
    translateY.setValue(dragOffset(start, event.nativeEvent.pageY));
  }

  function handleRelease(event: GestureResponderEvent) {
    const start = startPageY.current;
    // The gesture is over whether it closes or springs back.
    startPageY.current = null;
    const offset =
      start === null ? 0 : dragOffset(start, event.nativeEvent.pageY);
    if (shouldDismiss(offset)) {
      onClose();
      return;
    }
    // A tap or a short drag: spring back and leave the sheet open.
    Animated.spring(translateY, {
      bounciness: 0,
      toValue: 0,
      useNativeDriver: true,
    }).start();
  }

  function handleTerminate() {
    startPageY.current = null;
    translateY.setValue(0);
  }

  return (
    <Modal
      animationType="slide"
      onRequestClose={onClose}
      testID="usage-sheet"
      transparent
      visible={visible}
    >
      <View style={styles.root}>
        {/*
          The scrim covers the transcript and is itself a close target, so the
          sheet is dismissable without hunting for the header's ×.
        */}
        <Pressable
          accessibilityLabel={t("app.close")}
          accessibilityRole="button"
          onPress={onClose}
          style={styles.scrim}
          testID="usage-sheet-scrim"
        />
        {/*
          The fixed height gives the embedded ScrollView a bounded box to fill;
          a flex:1 scroller inside an auto-height card would collapse. Keep the
          card inside the safe area by proportion, without adding a provider
          this app does not otherwise use (`react-native-safe-area-context` is
          installed but no sibling screen reads insets yet).
        */}
        <Animated.View
          accessibilityViewIsModal
          style={[
            styles.card,
            glass.kind === "blur" ? styles.cardGlass : styles.cardOpaque,
            { transform: [{ translateY }] },
          ]}
          testID="usage-card"
        >
          {/*
            The surface, not the content: an absolute fill behind both the
            grabber strip and `ProviderUsage`, so the blur is what shows
            through the card and the strip's pull-down still owns its touches.
            The card clips it (`overflow: hidden`) to the signed top radius.
          */}
          <GlassSurface style={StyleSheet.absoluteFill} />
          {/*
            The pull-down lives on a 44pt grabber strip above the content, not
            on the card: a responder on the card would fight the embedded
            `ProviderUsage` ScrollView. The strip is decorative to the reader
            (the header's 关闭 stays the only announced dismiss), so it adds no
            label and no new sentence.
          */}
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            onResponderGrant={handleGrant}
            onResponderMove={handleMove}
            onResponderRelease={handleRelease}
            onResponderTerminate={handleTerminate}
            onStartShouldSetResponder={() => true}
            style={styles.handle}
            testID="usage-drag-handle"
          >
            <View style={styles.handleBar} testID="usage-drag-bar" />
          </View>
          <ProviderUsage
            autoFocus={visible}
            onClose={onClose}
            onRefresh={onRefresh}
            onSelectWindow={onSelectWindow}
            state={state}
            t={t}
          />
        </Animated.View>
      </View>
    </Modal>
  );
}

const makeStyles = (
  colors: Palette,
  glassColor: string = "transparent",
) => StyleSheet.create({
  card: {
    borderTopLeftRadius: radius.sheet,
    borderTopRightRadius: radius.sheet,
    height: "85%",
    overflow: "hidden",
  },
  /** The blur branch: the surface behind the card is what the reader sees. */
  cardGlass: {
    backgroundColor: "transparent",
  },
  /** Reduced transparency / Android: the readable card, in this scheme. */
  cardOpaque: {
    backgroundColor: glassColor,
  },
  /** The 44pt finger target; the visible affordance is the bar inside it. */
  handle: {
    alignItems: "center",
    height: 44,
    justifyContent: "center",
  },
  handleBar: {
    backgroundColor: colors.hairlineStrong,
    borderRadius: 2.5,
    height: 5,
    width: 36,
  },
  root: {
    flex: 1,
    justifyContent: "flex-end",
  },
  scrim: {
    backgroundColor: scrim,
    bottom: 0,
    left: 0,
    position: "absolute",
    right: 0,
    top: 0,
  },
});
