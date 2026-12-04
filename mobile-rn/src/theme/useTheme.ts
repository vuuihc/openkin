import { useColorScheme } from "react-native";
import * as tokens from "./tokens";

export function useTheme() {
  const scheme: tokens.Scheme = useColorScheme() === "dark" ? "dark" : "light";
  return {
    scheme,
    colors: tokens.palette[scheme],
    type: tokens.type,
    spacing: tokens.spacing,
    radius: tokens.radius,
  };
}
