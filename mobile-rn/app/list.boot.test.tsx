import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, waitFor } from "@testing-library/react-native";
import { Text, View } from "react-native";
import { pairing, type AppState } from "../src/auth/pairing";

const mockRouter = {
  push: jest.fn(),
  replace: jest.fn(),
  setParams: jest.fn(),
};

jest.mock("expo-router", () => ({
  useRouter: () => mockRouter,
  useFocusEffect: () => {},
  useLocalSearchParams: () => ({}),
}));

jest.mock("../src/auth/pairing", () => ({
  pairing: {
    startRoute: jest.fn(),
  },
}));

/** The screen is a probe: this suite is about what the route paints and when. */
function mockListProbe({ onNeedsPairing }: { onNeedsPairing?: () => void }) {
  return (
    <View testID="list-screen">
      <Text onPress={() => onNeedsPairing?.()} testID="needs-pairing">
        needs pairing
      </Text>
    </View>
  );
}

jest.mock("../src/screens/ListScreen", () => ({
  __esModule: true,
  default: mockListProbe,
}));

/** The ask's probe: it must never mount without a resolved origin. */
function mockAskProbe({ origin }: { origin: string | null }) {
  return (
    <Text testID="ask-origin">{origin === null ? "null" : origin}</Text>
  );
}

jest.mock("../src/push/askGate", () => ({
  __esModule: true,
  default: mockAskProbe,
}));

import ListRoute from "./list";

const startRoute = jest.mocked(pairing.startRoute);

const LIST: AppState = {
  route: "list",
  reason: "none",
  origin: "https://kin.example.com",
  tasks: [],
  display: null,
};

function deferred(): { promise: Promise<AppState>; resolve: (s: AppState) => void } {
  let resolve!: (state: AppState) => void;
  const promise = new Promise<AppState>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

/** The node's answer that never arrives. */
function unanswered(): Promise<AppState> {
  return new Promise<AppState>(() => {});
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe("KIN-MOBILE-001 R2 list route first frame", () => {
  it("KIN-MOBILE-001 R2: the list route paints the list while the node's list read is still unanswered", async () => {
    startRoute.mockReturnValue(unanswered());

    const screen = await render(<ListRoute />);

    expect(screen.getByTestId("list-screen")).toBeTruthy();
  });

  it("KIN-MOBILE-001 R2: an expired resume replaces the list with the expired pairing entry", async () => {
    const resume = deferred();
    startRoute.mockReturnValue(resume.promise);
    const screen = await render(<ListRoute />);
    expect(screen.getByTestId("list-screen")).toBeTruthy();

    await fireEvent.press(screen.getByTestId("needs-pairing"));
    expect(mockRouter.replace).not.toHaveBeenCalled();

    resume.resolve({
      route: "pairing",
      reason: "expired",
      origin: LIST.origin,
      tasks: [],
      display: null,
    });

    await waitFor(() =>
      expect(mockRouter.replace).toHaveBeenCalledWith("/pair?reason=expired"),
    );
  });

  it("KIN-MOBILE-001 R2: the notification ask waits for the resolved origin", async () => {
    const resume = deferred();
    startRoute.mockReturnValue(resume.promise);
    const screen = await render(<ListRoute />);

    expect(screen.getByTestId("list-screen")).toBeTruthy();
    expect(screen.queryByTestId("ask-origin")).toBeNull();

    resume.resolve(LIST);

    await waitFor(() =>
      expect(screen.getByTestId("ask-origin").props.children).toBe(
        "https://kin.example.com",
      ),
    );
  });
});
