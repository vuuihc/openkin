import { useWindowDimensions } from "react-native";

export function useListWidth(): number {
  return useWindowDimensions().width;
}
