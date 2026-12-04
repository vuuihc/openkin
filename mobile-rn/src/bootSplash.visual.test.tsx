import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { render, waitFor } from "@testing-library/react-native";
import { StyleSheet, useColorScheme } from "react-native";
import { pairing, type AppState } from "./auth/pairing";
import { t } from "./i18n";
import { palette, wash } from "./theme/tokens";

jest.mock("react-native/Libraries/Utilities/useColorScheme", () => ({ __esModule: true, default: jest.fn() }));
const mockRouter = { replace: jest.fn() };
jest.mock("expo-router", () => ({ useRouter: () => mockRouter }));
jest.mock("./auth/pairing", () => ({ pairing: { bootRoute: jest.fn() } }));

import IndexScreen from "../app/index";

const systemScheme = jest.mocked(useColorScheme) as jest.MockedFunction<() => ReturnType<typeof useColorScheme> | undefined>;
const LIST: AppState = { route: "list", reason: "none", origin: "http://192.0.2.10:7777", tasks: [], display: "http://192.0.2.10:7777" };

beforeEach(() => {
  jest.clearAllMocks();
  systemScheme.mockReturnValue("light");
  jest.mocked(pairing.bootRoute).mockResolvedValue(LIST);
});

describe("approved boot splash", () => {
  it.each([
    ["light", 0.14],
    ["dark", 0.22],
  ] as const)("paints the %s Kin mark, tagline, halo tint, and routes to /list", async (scheme, alpha) => {
    systemScheme.mockReturnValue(scheme);
    const screen = await render(<IndexScreen />);
    expect(screen.getByTestId("boot-splash")).toBeTruthy();
    expect(screen.getByText("Kin")).toBeTruthy();
    expect(screen.getByText(t("app.splashTagline"))).toBeTruthy();
    expect(StyleSheet.flatten(screen.getByTestId("boot-mark").props.style).backgroundColor).toBe(palette[scheme].blue);
    expect(StyleSheet.flatten(screen.getByTestId("boot-halo").props.style).backgroundColor).toBe(wash(palette[scheme].blue, alpha));
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith("/list"));
  });
});
