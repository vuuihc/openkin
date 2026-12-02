/**
 * KIN-START-002 — the draft's bottom-sheet shell, same form as the usage
 * sheet. It owns only the shell; every row belongs to the caller.
 */

import { useEffect, useMemo, useRef } from "react";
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
import GlassSurface, { useReduceTransparency } from "../native/GlassSurface";
import { glassFor } from "../native/glass";
import { useTheme } from "../theme/useTheme";
import { radius, scrim, type Palette } from "../theme/tokens";
import { dragOffset, shouldDismiss } from "../screens/sheetDrag";

type Translate = (
  key: string,
  params?: Record<string, string | number>,
) => string;

export type StartSheetProps = {
  visible: boolean;
  t: Translate;
  onClose: () => void;
  /**
   * Consulted before every dismissal (×, scrim, drag, Android back). Returning
   * true means the sheet's content consumed it — a second layer closed — and
   * the sheet itself stays open.
   */
  dismiss?: () => boolean;
  children: React.ReactNode;
};

export default function StartSheet({
  visible,
  t,
  onClose,
  dismiss,
  children,
}: StartSheetProps) {
  const translateY = useRef(new Animated.Value(0)).current;
  const startPageY = useRef<number | null>(null);
  const { colors, scheme } = useTheme();
  const glass = glassFor({
    reduceTransparency: useReduceTransparency(),
    platform: Platform.OS,
    scheme,
  });
  const glassColor = glass.kind === "opaque" ? glass.color : "transparent";
  const styles = useMemo(
    () => makeStyles(colors, glassColor),
    [colors, glassColor],
  );

  useEffect(() => () => translateY.stopAnimation(), [translateY]);
  useEffect(() => {
    if (visible) translateY.setValue(0);
  }, [visible, translateY]);

  function requestClose() {
    // The content's open layer is dismissed first; only a second close (or a
    // close with no layer open) reaches the sheet itself.
    if (dismiss?.() === true) return;
    onClose();
  }
  function handleGrant(event: GestureResponderEvent) {
    startPageY.current = event.nativeEvent.pageY;
  }
  function handleMove(event: GestureResponderEvent) {
    if (startPageY.current === null) return;
    translateY.setValue(dragOffset(startPageY.current, event.nativeEvent.pageY));
  }
  function handleRelease(event: GestureResponderEvent) {
    const start = startPageY.current;
    startPageY.current = null;
    const offset =
      start === null ? 0 : dragOffset(start, event.nativeEvent.pageY);
    if (shouldDismiss(offset)) {
      requestClose();
      return;
    }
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
      onRequestClose={requestClose}
      testID="start-sheet"
      transparent
      visible={visible}
    >
      <View style={styles.root}>
        <Pressable
          accessibilityLabel={t("app.close")}
          accessibilityRole="button"
          onPress={requestClose}
          style={styles.scrim}
          testID="start-sheet-scrim"
        />
        <Animated.View
          accessibilityViewIsModal
          style={[
            styles.card,
            glass.kind === "blur" ? styles.cardGlass : styles.cardOpaque,
            { transform: [{ translateY }] },
          ]}
          testID="start-sheet-card"
        >
          <GlassSurface style={StyleSheet.absoluteFill} />
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            onResponderGrant={handleGrant}
            onResponderMove={handleMove}
            onResponderRelease={handleRelease}
            onResponderTerminate={handleTerminate}
            onStartShouldSetResponder={() => true}
            style={styles.handle}
            testID="start-sheet-handle"
          >
            <View style={styles.handleBar} />
          </View>
          <ScrollView
            contentContainerStyle={styles.body}
            keyboardShouldPersistTaps="handled"
          >
            {children}
          </ScrollView>
        </Animated.View>
      </View>
    </Modal>
  );
}

const makeStyles = (colors: Palette, glassColor: string) =>
  StyleSheet.create({
    body: { paddingBottom: 32, paddingHorizontal: 16, },
    card: {
      borderTopLeftRadius: radius.sheet,
      borderTopRightRadius: radius.sheet,
      maxHeight: "85%",
      overflow: "hidden",
    },
    cardGlass: { backgroundColor: "transparent", },
    cardOpaque: { backgroundColor: glassColor, },
    handle: { alignItems: "center", height: 44, justifyContent: "center", },
    handleBar: {
      backgroundColor: colors.hairlineStrong,
      borderRadius: 2.5,
      height: 5,
      width: 36,
    },
    root: { flex: 1, justifyContent: "flex-end", },
    scrim: {
      backgroundColor: scrim,
      bottom: 0,
      left: 0,
      position: "absolute",
      right: 0,
      top: 0,
    },
  });
