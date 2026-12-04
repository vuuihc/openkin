import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { render, waitFor } from "@testing-library/react-native";
import { pairing, type AppState } from "../src/auth/pairing";

const mockRouter = { replace: jest.fn() };

jest.mock("expo-router", () => ({
  useRouter: () => mockRouter,
}));

jest.mock("../src/auth/pairing", () => ({
  pairing: {
    bootRoute: jest.fn(),
    startRoute: jest.fn(),
  },
}));

import IndexScreen from "./index";

const bootRoute = jest.mocked(pairing.bootRoute);
const startRoute = jest.mocked(pairing.startRoute);

const LIST: AppState = {
  route: "list",
  reason: "none",
  origin: "https://kin.example.com",
  tasks: [],
  display: null,
};

/** The node's answer that never arrives. */
function unanswered(): Promise<AppState> {
  return new Promise<AppState>(() => {});
}

beforeEach(() => {
  jest.clearAllMocks();
  bootRoute.mockResolvedValue(LIST);
  startRoute.mockReturnValue(unanswered());
});

describe("KIN-MOBILE-001 R2 boot splash", () => {
  it("KIN-MOBILE-001 R2: the splash leaves for the list while the node's list read is still unanswered", async () => {
    const screen = await render(<IndexScreen />);

    // The approved frame paints first, and it paints without the node.
    expect(screen.getByTestId("boot-splash")).toBeTruthy();
    expect(bootRoute).toHaveBeenCalledTimes(1);

    await waitFor(() =>
      expect(mockRouter.replace).toHaveBeenCalledWith("/list"),
    );
    // The full resume is the list route's background job, never the splash's.
    expect(startRoute).not.toHaveBeenCalled();
  });
});
