import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { render, waitFor } from "@testing-library/react-native";
import { pairing, type AppState } from "../src/auth/pairing";

const mockRouter = { replace: jest.fn() };
jest.mock("expo-router", () => ({ useRouter: () => mockRouter }));
jest.mock("../src/auth/pairing", () => ({ pairing: { bootRoute: jest.fn(), startRoute: jest.fn() } }));

import IndexScreen from "./index";

const LIST: AppState = { route: "list", reason: "none", origin: "https://kin.example.com", tasks: [], display: null };

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(pairing.bootRoute).mockResolvedValue(LIST);
  jest.mocked(pairing.startRoute).mockReturnValue(new Promise<AppState>(() => {}));
});

describe("KIN-MOBILE-001 R2 boot splash", () => {
  it("KIN-MOBILE-001 R2: the splash leaves for the list while the node's list read is still unanswered", async () => {
    const screen = await render(<IndexScreen />);
    expect(screen.getByTestId("boot-splash")).toBeTruthy();
    expect(pairing.bootRoute).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith("/list"));
    expect(pairing.startRoute).not.toHaveBeenCalled();
  });
});
