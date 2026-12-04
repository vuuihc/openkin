import { AccessibilityInfo, findNodeHandle } from "react-native";

export function focusNode(
  ref: { current: unknown } | null | undefined,
): boolean {
  if (!ref || ref.current == null) return false;
  const tag = findNodeHandle(
    ref.current as Parameters<typeof findNodeHandle>[0],
  );
  if (tag == null) return false;
  AccessibilityInfo.setAccessibilityFocus(tag);
  return true;
}
