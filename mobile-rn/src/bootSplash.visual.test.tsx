import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { render, waitFor } from "@testing-library/react-native";
import { StyleSheet, useColorScheme } from "react-native";
import { pairing, type AppState } from "./auth/pairing";
import { t } from "./i18n";
import { palette, wash } from "./theme/tokens";

/**
 * Ethan 2026-12-03's approved boot frame: the first paint is the Kin brand,
 * not a bare spinner. The boot decision itself stays R2b's: a stored session
 * still lands on the list.
 */

jest.mock("react-native/Libraries/Utilities/useColorScheme", () => ({
  __esModule: true,
  default: jest.fn(),
}));

const mockRouter = { replace: jest.fn() };
jest.mock("expo-router", () => ({
  useRouter: () => mockRouter,
}));

jest.mock("./auth/pairing", () => ({
  pairing: {
    startRoute: jest.fn(),
  },
}));

import IndexScreen from "../app/index";

const systemScheme = jest.mocked(useColorScheme) as jest.MockedFunction<
  () => ReturnType<typeof useColorScheme> | undefined
>;
const startRoute = jest.mocked(pairing.startRoute);

const LIST: AppState = {
  route: "list",
  reason: "none",
  origin: "http://192.0.2.10:7777",
  tasks: [],
  display: "http://192.0.2.10:7777",
};

beforeEach(() => {
  jest.clearAllMocks();
  systemScheme.mockReturnValue("light");
  startRoute.mockResolvedValue(LIST);
});

describe("approved boot splash", () => {
  it("paints the Kin mark, tagline and tinted halo before routing to the list", async () => {
    const screen = await render(<IndexScreen />);

    expect(screen.getByTestId("boot-splash")).toBeTruthy();
    expect(screen.getByText("Kin")).toBeTruthy();
    expect(screen.getByText(t("app.splashTagline"))).toBeTruthy();
    expect(
      StyleSheet.flatten(screen.getByTestId("boot-mark").props.style)
        .backgroundColor,
    ).toBe(palette.light.blue);
    expect(
      StyleSheet.flatten(screen.getByTestId("boot-halo").props.style)
        .backgroundColor,
    ).toBe(wash(palette.light.blue, 0.14));

    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith("/list"));
  });

  it("uses the dark scheme's stronger halo tint", async () => {
    systemScheme.mockReturnValue("dark");
    const screen = await render(<IndexScreen />);

    expect(
      StyleSheet.flatten(screen.getByTestId("boot-halo").props.style)
        .backgroundColor,
    ).toBe(wash(palette.dark.blue, 0.22));
  });
});
