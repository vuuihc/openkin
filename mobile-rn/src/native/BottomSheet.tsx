import { useEffect, useMemo, useRef, type ReactNode } from "react";
import {
  Animated,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  type GestureResponderEvent,
} from "react-native";
import type { Translate } from "../i18n";
import GlassSurface, { useReduceTransparency } from "../native/GlassSurface";
import { glassFor } from "../native/glass";
import { dragOffset, shouldDismiss } from "../screens/sheetDrag";
import { radius, scrim, type Palette } from "../theme/tokens";
import { useTheme } from "../theme/useTheme";

export type BottomSheetProps = {
  visible: boolean;
  t: Translate;
  onClose: () => void;
  dismiss?: () => boolean;
  testID: string;
  scrimTestID: string;
  cardTestID: string;
  handleTestID: string;
  barTestID?: string;
  fullHeight?: boolean;
  scrollable?: boolean;
  useNativeDriver?: boolean;
  children: ReactNode;
};

export default function BottomSheet({
  visible,
  t,
  onClose,
  dismiss,
  testID,
  scrimTestID,
  cardTestID,
  handleTestID,
  barTestID,
  fullHeight = false,
  scrollable = false,
  useNativeDriver = true,
  children,
}: BottomSheetProps) {
  const translateY = useRef(new Animated.Value(0)).current;
  const startPageY = useRef<number | null>(null);
  const { colors, scheme } = useTheme();
  const glass = glassFor({
    reduceTransparency: useReduceTransparency(),
    platform: Platform.OS,
    scheme,
  });
  const glassColor = glass.kind === "opaque" ? glass.color : "transparent";
  const styles = useMemo(() => makeStyles(colors), [colors]);

  useEffect(() => () => translateY.stopAnimation(), [translateY]);
  useEffect(() => {
    if (visible) translateY.setValue(0);
  }, [visible, translateY]);

  const requestClose = (): boolean => {
    if (dismiss?.() === true) return true;
    onClose();
    return false;
  };
  const springBack = () =>
    Animated.spring(translateY, { bounciness: 0, toValue: 0, useNativeDriver }).start();

  const handleRelease = (event: GestureResponderEvent) => {
    const start = startPageY.current;
    startPageY.current = null;
    const offset = start === null ? 0 : dragOffset(start, event.nativeEvent.pageY);
    if (shouldDismiss(offset)) {
      if (requestClose()) springBack();
      return;
    }
    springBack();
  };

  return (
    <Modal animationType="slide" onRequestClose={() => { requestClose(); }} testID={testID} transparent visible={visible}>
      <View style={styles.root}>
        <Pressable
          accessibilityLabel={t("app.close")}
          accessibilityRole="button"
          onPress={requestClose}
          style={styles.scrim}
          testID={scrimTestID}
        />
        <Animated.View
          accessibilityViewIsModal
          style={[
            styles.card,
            fullHeight ? styles.cardFull : styles.cardMax,
            { backgroundColor: glass.kind === "blur" ? "transparent" : glassColor },
            { transform: [{ translateY }] },
          ]}
          testID={cardTestID}
        >
          <GlassSurface style={StyleSheet.absoluteFill} />
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            onResponderGrant={(e) => {
              startPageY.current = e.nativeEvent.pageY;
            }}
            onResponderMove={(e) => {
              if (startPageY.current !== null) {
                translateY.setValue(dragOffset(startPageY.current, e.nativeEvent.pageY));
              }
            }}
            onResponderRelease={handleRelease}
            onResponderTerminate={() => {
              startPageY.current = null;
              translateY.setValue(0);
            }}
            onStartShouldSetResponder={() => true}
            style={styles.handle}
            testID={handleTestID}
          >
            <View style={styles.handleBar} testID={barTestID} />
          </View>
          {scrollable ? (
            <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
              {children}
            </ScrollView>
          ) : (
            children
          )}
        </Animated.View>
      </View>
    </Modal>
  );
}

const makeStyles = (colors: Palette) =>
  StyleSheet.create({
    body: { paddingBottom: 32, paddingHorizontal: 16 },
    card: {
      borderTopLeftRadius: radius.sheet,
      borderTopRightRadius: radius.sheet,
      overflow: "hidden",
    },
    cardFull: { height: "85%" },
    cardMax: { maxHeight: "85%" },
    handle: { alignItems: "center", height: 44, justifyContent: "center" },
    handleBar: { backgroundColor: colors.hairlineStrong, borderRadius: 2.5, height: 5, width: 36 },
    root: { flex: 1, justifyContent: "flex-end" },
    scrim: { backgroundColor: scrim, bottom: 0, left: 0, position: "absolute", right: 0, top: 0 },
  });
