import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { act, render, waitFor } from "@testing-library/react-native";
import { useEffect as mockUseEffect } from "react";
import { Text } from "react-native";

const mockFocusCallbacks: Array<() => void> = [];
const mockRouter = {
  push: jest.fn(),
  replace: jest.fn(),
  setParams: jest.fn(),
};

/** The epochs the route passed, as text; a missing prop reads `none`. */
function mockProbe({
  focusEpoch,
  returnFocusEpoch,
}: {
  focusEpoch?: number;
  returnFocusEpoch?: number;
}) {
  return (
    <>
      <Text testID="epoch">{String(focusEpoch ?? "none")}</Text>
      <Text testID="return-epoch">{String(returnFocusEpoch ?? "none")}</Text>
    </>
  );
}

jest.mock("expo-router", () => ({
  useRouter: () => mockRouter,
  useFocusEffect: (callback: () => void) => {
    mockFocusCallbacks.push(callback);
    mockUseEffect(() => {
      callback();
    }, [callback]);
  },
  useLocalSearchParams: () => ({}),
}));

jest.mock("../src/auth/pairing", () => ({
  pairing: {
    startRoute: jest.fn(async () => ({
      route: "list",
      reason: "none",
      origin: "https://kin.example.com",
      tasks: [],
      display: null,
    })),
  },
}));

jest.mock("../src/screens/ListScreen", () => ({
  __esModule: true,
  default: mockProbe,
}));

import ListRoute from "./list";

describe("KIN-MOBILE-001 R5 list route focus", () => {
  beforeEach(() => {
    mockFocusCallbacks.length = 0;
  });

  it("KIN-MOBILE-001 R5: the list route bumps the focus epoch when the screen regains focus", async () => {
    const screen = await render(<ListRoute />);
    await waitFor(() => expect(screen.getByTestId("epoch")).toBeTruthy());
    expect(screen.getByTestId("epoch").props.children).toBe("0");
    expect(mockFocusCallbacks.length).toBeGreaterThan(0);

    const focus = mockFocusCallbacks[0]!;
    await act(async () => {
      focus();
    });

    await waitFor(() =>
      expect(screen.getByTestId("epoch").props.children).toBe("1"),
    );
  });

  it("KIN-MOBILE-001 §2: the list route bumps the return-focus epoch when the screen regains focus, and not at mount", async () => {
    const screen = await render(<ListRoute />);
    await waitFor(() =>
      expect(screen.getByTestId("return-epoch")).toBeTruthy(),
    );
    expect(screen.getByTestId("return-epoch").props.children).toBe("0");
    expect(screen.getByTestId("epoch").props.children).toBe("0");

    const focus = mockFocusCallbacks[0]!;
    await act(async () => {
      focus();
    });

    await waitFor(() =>
      expect(screen.getByTestId("return-epoch").props.children).toBe("1"),
    );
  });
});
