import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import { fireEvent, render, waitFor, within } from "@testing-library/react-native";
import {
  StyleSheet,
  useColorScheme,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import {
  createHubSignIn,
  normalizeHubOrigin,
  parseHubConnectLink,
} from "../auth/hub";
import {
  SESSION_KEY,
  readSession,
  type SecureBackend,
} from "../auth/tokenStore";
import { t } from "../i18n";
import { palette } from "../theme/tokens";

/**
 * KIN-MOBILE-002 R2 (D3) — a LAN http Hub asks once, explicitly.
 *
 * The signed acceptance file for the story's R2 row: a plaintext Hub address
 * off loopback shows one inline card naming the `kin_session` credential, and
 * only its 仍然继续 lets the first request leave. Rejecting sends nothing and
 * asks again; the confirmation belongs to the exact origin; https never asks.
 * The stored record keeps the confirmation so a relaunch stays signed in, and
 * a record without it is still refused.
 *
 * The screen talks to the real Hub core over a recording fetch, so "no request"
 * is counted at the network rather than argued from a mock's arguments.
 */

/**
 * `useTheme()` reads the platform module below, exactly as the R5/R6 visual
 * suites mock it: both schemes are real renders of the screen, not a second
 * palette guess.
 */
jest.mock("react-native/Libraries/Utilities/useColorScheme", () => ({
  __esModule: true,
  default: jest.fn(),
}));

const systemScheme = jest.mocked(useColorScheme) as jest.MockedFunction<
  () => ReturnType<typeof useColorScheme> | undefined
>;

const PLAIN = "http://192.168.1.42:7777";
const EDITED = "http://192.168.1.42:7778";
const HTTPS = "https://h.example";
const EMAIL = "owner@example.com";
const NODE_LINK = "kin://pair?token=not-a-real-token";

let mockParams: { hub?: string; reason?: string } = {};
const mockRouter = { replace: jest.fn(), push: jest.fn() };

jest.mock("expo-router", () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => mockParams,
}));

jest.mock("../auth/pairing", () => ({
  pairing: { pairWithLink: jest.fn(), clearRetired: jest.fn() },
}));

jest.mock("../auth/hubSignIn", () => {
  const actual =
    jest.requireActual<typeof import("../auth/hub")>("../auth/hub");
  const entries = new Map<string, string>();
  const store = {
    getItemAsync: async (key: string) => entries.get(key) ?? null,
    setItemAsync: async (key: string, value: string) => {
      entries.set(key, value);
    },
    deleteItemAsync: async (key: string) => {
      entries.delete(key);
    },
  };
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const control = { failNext: false };
  const fetchImpl = jest.fn(async (input: string, init?: RequestInit) => {
    calls.push({ url: input, init });
    if (control.failNext) {
      control.failNext = false;
      throw new Error("offline");
    }
    const body = {
      providers: [{ id: "password", label: "Password", kind: "password" }],
    };
    return {
      ok: true,
      status: 200,
      json: async () => body,
      text: async () => JSON.stringify(body),
    } as unknown as Response;
  });
  return {
    hubSignIn: actual.createHubSignIn({
      store,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    }),
    __entries: entries,
    __calls: calls,
    __control: control,
  };
});

import PairScreen from "../../app/pair";

const harness = jest.requireMock("../auth/hubSignIn") as unknown as {
  __entries: Map<string, string>;
  __calls: Array<{ url: string; init?: RequestInit }>;
  __control: { failNext: boolean };
};

/** An in-memory Keychain, for the cases that exercise the real module. */
function memoryStore(): SecureBackend & { entries: Map<string, string> } {
  const entries = new Map<string, string>();
  return {
    entries,
    getItemAsync: async (key) => entries.get(key) ?? null,
    setItemAsync: async (key, value) => {
      entries.set(key, value);
    },
    deleteItemAsync: async (key) => {
      entries.delete(key);
    },
  };
}

function jsonResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

function addressField(
  screen: Awaited<ReturnType<typeof render>>,
): ReturnType<typeof screen.getByLabelText> {
  return screen.getByLabelText(t("pairing.hubPlaceholder") as string);
}

async function pressContinue(
  screen: Awaited<ReturnType<typeof render>>,
): Promise<void> {
  await fireEvent.press(screen.getByText(t("pairing.hubContinue") as string));
}

beforeEach(() => {
  mockParams = {};
  jest.clearAllMocks();
  harness.__entries.clear();
  harness.__calls.length = 0;
  harness.__control.failNext = false;
});

afterEach(() => {
  jest.clearAllMocks();
});

describe("KIN-MOBILE-002 R2 plaintext Hub confirmation", () => {
  it("KIN-MOBILE-002 R2: an http Hub off loopback asks before any request, and rejecting sends none", async () => {
    const screen = await render(<PairScreen />);
    await fireEvent.changeText(addressField(screen), PLAIN);
    await pressContinue(screen);

    // The card is the first thing the address produces — no status probe, no
    // cookie leaving the phone.
    expect(screen.getByText(t("pairing.hubPlaintextTitle"))).toBeTruthy();
    expect(screen.getByText(t("pairing.hubPlaintextBody"))).toBeTruthy();
    expect(harness.__calls).toHaveLength(0);

    await fireEvent.press(
      screen.getByText(t("pairing.hubPlaintextCancel") as string),
    );
    expect(screen.queryByText(t("pairing.hubPlaintextTitle"))).toBeNull();
    expect(harness.__calls).toHaveLength(0);

    // Rejecting stores nothing: the next attempt asks again.
    await pressContinue(screen);
    expect(screen.getByText(t("pairing.hubPlaintextTitle"))).toBeTruthy();
    expect(harness.__calls).toHaveLength(0);
  });

  it("KIN-MOBILE-002 R2: confirming the plaintext origin lets the first request through with the opt-in", async () => {
    const screen = await render(<PairScreen />);
    await fireEvent.changeText(addressField(screen), PLAIN);
    await pressContinue(screen);
    expect(harness.__calls).toHaveLength(0);

    await fireEvent.press(
      screen.getByText(t("pairing.hubPlaintextConfirm") as string),
    );

    // The core refuses an http origin that did not opt in, so this request
    // existing at all is the opt-in reaching the normalizer.
    await waitFor(() => expect(harness.__calls).toHaveLength(1));
    expect(harness.__calls[0]!.url).toBe(`${PLAIN}/api/auth/status`);
    await waitFor(() =>
      expect(screen.getByText(t("pairing.hubPasswordHint"))).toBeTruthy(),
    );
  });

  it("KIN-MOBILE-002 R2: the confirmation is bound to the exact origin and editing the address clears it", async () => {
    const screen = await render(<PairScreen />);
    await fireEvent.changeText(addressField(screen), PLAIN);
    await pressContinue(screen);
    await fireEvent.press(
      screen.getByText(t("pairing.hubPlaintextConfirm") as string),
    );
    await waitFor(() => expect(harness.__calls).toHaveLength(1));

    await fireEvent.changeText(addressField(screen), EDITED);
    await pressContinue(screen);

    // The edited address has no confirmation of its own: the card returns and
    // nothing was requested for it.
    expect(screen.getByText(t("pairing.hubPlaintextTitle"))).toBeTruthy();
    expect(harness.__calls).toHaveLength(1);
    expect(harness.__calls.some((call) => call.url.includes(":7778"))).toBe(
      false,
    );
  });

  it("KIN-MOBILE-002 R2: returning to the same confirmed plaintext origin does not ask again", async () => {
    const screen = await render(<PairScreen />);
    await fireEvent.changeText(addressField(screen), PLAIN);
    await pressContinue(screen);
    await fireEvent.press(
      screen.getByText(t("pairing.hubPlaintextConfirm") as string),
    );
    await waitFor(() =>
      expect(screen.getByText(t("pairing.hubPasswordHint") as string)).toBeTruthy(),
    );
    expect(harness.__calls).toHaveLength(1);

    await fireEvent.press(screen.getByText(t("pairing.hubBack") as string));
    await pressContinue(screen);

    // The exact-origin confirmation is still the consent for this retry: no
    // second card, and the status probe leaves immediately with the opt-in.
    expect(screen.queryByText(t("pairing.hubPlaintextTitle"))).toBeNull();
    await waitFor(() => expect(harness.__calls).toHaveLength(2));
    expect(harness.__calls[1]!.url).toBe(`${PLAIN}/api/auth/status`);
  });

  it("KIN-MOBILE-002 R2: editing the address clears the previous Hub failure before the next try", async () => {
    const screen = await render(<PairScreen />);
    await fireEvent.changeText(addressField(screen), HTTPS);
    harness.__control.failNext = true;
    await pressContinue(screen);

    await waitFor(() =>
      expect(screen.getByText(t("pairing.unreachable") as string)).toBeTruthy(),
    );

    await fireEvent.changeText(addressField(screen), PLAIN);

    await waitFor(() =>
      expect(screen.queryByText(t("pairing.unreachable") as string)).toBeNull(),
    );
    await pressContinue(screen);
    expect(screen.getByText(t("pairing.hubPlaintextTitle"))).toBeTruthy();
  });

  it("KIN-MOBILE-002 R2: a confirmed plaintext Hub signs in through the screen", async () => {
    const screen = await render(<PairScreen />);
    await fireEvent.changeText(addressField(screen), PLAIN);
    await pressContinue(screen);
    await fireEvent.press(
      screen.getByText(t("pairing.hubPlaintextConfirm") as string),
    );
    await waitFor(() =>
      expect(screen.getByText(t("pairing.hubPasswordHint"))).toBeTruthy(),
    );

    await fireEvent.changeText(
      screen.getByLabelText(t("account.emailLabel") as string),
      EMAIL,
    );
    await fireEvent.changeText(
      screen.getByLabelText(t("account.passwordLabel") as string),
      "not-a-real-password",
    );
    await fireEvent.press(screen.getByText(t("pairing.hubSignIn") as string));

    await waitFor(() => expect(harness.__calls).toHaveLength(3));
    expect(harness.__calls.map((call) => call.url)).toEqual([
      `${PLAIN}/api/auth/status`,
      `${PLAIN}/api/auth/login`,
      `${PLAIN}/api/auth/me`,
    ]);
    expect(JSON.parse(harness.__entries.get(SESSION_KEY) ?? "")).toEqual({
      kind: "hub",
      origin: PLAIN,
      insecure: true,
    });
  });

  it("KIN-MOBILE-002 R2: an https Hub never asks", async () => {
    const screen = await render(<PairScreen />);
    await fireEvent.changeText(addressField(screen), HTTPS);
    await pressContinue(screen);

    await waitFor(() => expect(harness.__calls).toHaveLength(1));
    expect(harness.__calls[0]!.url).toBe(`${HTTPS}/api/auth/status`);
    expect(screen.queryByText(t("pairing.hubPlaintextTitle"))).toBeNull();
  });
});

describe("KIN-MOBILE-002 R2 stored plaintext session", () => {
  it("KIN-MOBILE-002 R2: a confirmed plaintext session is stored with the flag and survives a read", async () => {
    const store = memoryStore();
    const calls: string[] = [];
    const signIn = createHubSignIn({
      store,
      fetchImpl: (async (input: string) => {
        calls.push(input);
        return input.endsWith("/api/auth/me")
          ? jsonResponse(200, { user: { email: EMAIL } })
          : jsonResponse(200, {});
      }) as unknown as typeof fetch,
    });

    const result = await signIn.signInWithPassword(PLAIN, EMAIL, "not-a-real-password", {
      allowInsecure: true,
    });

    expect(result).toEqual({ ok: true, origin: PLAIN });
    expect(calls).toEqual([`${PLAIN}/api/auth/login`, `${PLAIN}/api/auth/me`]);
    expect(JSON.parse(store.entries.get(SESSION_KEY) ?? "")).toEqual({
      kind: "hub",
      origin: PLAIN,
      insecure: true,
    });
    // A launch must not silently sign the phone out: the read keeps the flag.
    await expect(readSession(store)).resolves.toEqual({
      kind: "hub",
      origin: PLAIN,
      insecure: true,
    });
  });

  it("KIN-MOBILE-002 R2: a plaintext record without the flag is refused (fail closed)", async () => {
    const store = memoryStore();
    store.entries.set(SESSION_KEY, JSON.stringify({ kind: "hub", origin: PLAIN }));
    const calls: string[] = [];
    createHubSignIn({
      store,
      fetchImpl: (async (input: string) => {
        calls.push(input);
        return jsonResponse(200, {});
      }) as unknown as typeof fetch,
    });

    await expect(readSession(store)).resolves.toBeNull();
    expect(calls).toHaveLength(0);
  });
});

describe("KIN-MOBILE-002 R2 normalizer allowance", () => {
  it("KIN-MOBILE-002 R2: the normalizer stays default-deny; the opt-in is the only allowance", () => {
    expect(normalizeHubOrigin(PLAIN)).toBeNull();
    expect(normalizeHubOrigin(PLAIN, { allowInsecure: false })).toBeNull();
    expect(normalizeHubOrigin(PLAIN, { allowInsecure: true })).toBe(PLAIN);

    // https and loopback http need no opt-in, and the opt-in changes neither.
    expect(normalizeHubOrigin(HTTPS)).toBe(HTTPS);
    expect(normalizeHubOrigin(HTTPS, { allowInsecure: true })).toBe(HTTPS);
    expect(normalizeHubOrigin("http://127.0.0.1:7777")).toBe(
      "http://127.0.0.1:7777",
    );
    expect(normalizeHubOrigin("http://127.0.0.1:7777", { allowInsecure: true })).toBe(
      "http://127.0.0.1:7777",
    );

    // A link only pre-fills the screen: it can never carry the opt-in.
    expect(parseHubConnectLink(`kin://connect?hub=${PLAIN}`)).toBeNull();
  });
});

// ---- The signed frame 01 --------------------------------------------------

type Screen = Awaited<ReturnType<typeof render>>;

/** The rendered style of one testID, flattened the way RN resolves it. */
function style(screen: Screen, id: string): ViewStyle {
  return StyleSheet.flatten(screen.getByTestId(id).props.style) as ViewStyle;
}

/** The same, for a text element whose ink and size are the assertion. */
function textStyle(screen: Screen, id: string): TextStyle {
  return StyleSheet.flatten(screen.getByTestId(id).props.style) as TextStyle;
}

/**
 * Every control inside `pair-root`, found by role rather than by the known
 * testIDs: a new control that gained the brand fill would fail the one-primary
 * check too.
 */
function buttonsIn(
  screen: Screen,
  rootID: string,
): { id: string; style: ViewStyle }[] {
  const found: { id: string; style: ViewStyle }[] = [];
  const walk = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    const element = node as {
      props?: {
        accessibilityRole?: string;
        style?: unknown;
        testID?: string;
      };
      children?: unknown[];
    };
    const props = element.props ?? {};
    if (props.accessibilityRole === "button") {
      found.push({
        id: props.testID ?? "",
        style: (StyleSheet.flatten(props.style as never) ?? {}) as ViewStyle,
      });
    }
    const children = Array.isArray(element.children) ? element.children : [];
    for (const child of children) walk(child);
  };
  walk(screen.getByTestId(rootID));
  return found;
}

/** The document-order index of each testID under `pair-root`. */
function testIDOrder(screen: Screen, ids: string[]): number[] {
  const seen: string[] = [];
  const walk = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    const element = node as {
      props?: { testID?: string };
      children?: unknown[];
    };
    const id = element.props?.testID;
    if (id !== undefined && ids.includes(id)) seen.push(id);
    const children = Array.isArray(element.children) ? element.children : [];
    for (const child of children) walk(child);
  };
  walk(screen.getByTestId("pair-root"));
  return ids.map((id) => seen.indexOf(id));
}

describe("KIN-MOBILE-002 R2 pair screen visual", () => {
  it("pins the signed 连接 heading, subtitle and the two-option segment with Hub selected", async () => {
    systemScheme.mockReturnValue("dark");
    const screen = await render(<PairScreen />);

    // The signed frame's 28pt title and its subtitle, not the old Hub-first
    // sentence.
    expect(screen.getByText(t("pairing.pairTitle"))).toBeTruthy();
    expect(screen.getByText(t("pairing.pairSubtitle"))).toBeTruthy();
    expect(style(screen, "pair-root")).toBeDefined();

    // Both options exist; Hub is the default one.
    expect(
      screen.getByText(t("pairing.hubAccountSegment")),
    ).toBeTruthy();
    expect(screen.getByText(t("pairing.nodeSegment"))).toBeTruthy();
    expect(
      screen.getByTestId("pair-segment-hub").props.accessibilityState,
    ).toEqual({ selected: true });
    expect(
      screen.getByTestId("pair-segment-node").props.accessibilityState,
    ).toEqual({ selected: false });

    // Hub is the default segment: its address field is the one on screen, and
    // the node section is not mounted at all.
    expect(screen.getByTestId("pair-address")).toBeTruthy();
    expect(screen.queryByTestId("pair-node-link")).toBeNull();
  });

  it("puts a label above every field and keeps each control at least 44pt tall", async () => {
    systemScheme.mockReturnValue("dark");
    const screen = await render(<PairScreen />);

    // Hub 地址 is labelled on the first frame, at the frame's 13pt secondary
    // ink and above its box inside the same field.
    const addressBox = screen.getByTestId("pair-field-address");
    expect(within(addressBox).getByTestId("pair-label-address")).toBeTruthy();
    expect(within(addressBox).getByTestId("pair-address")).toBeTruthy();
    expect(screen.getByText(t("pairing.hubAddressLabel"))).toBeTruthy();
    expect(textStyle(screen, "pair-label-address").color).toBe(
      palette.dark.secondary,
    );
    const labelSize = textStyle(screen, "pair-label-address").fontSize ?? 0;
    expect(labelSize).toBeGreaterThanOrEqual(13);
    expect(labelSize).toBeLessThanOrEqual(15);

    // A password Hub lists the other two fields.
    await fireEvent.changeText(addressField(screen), HTTPS);
    await pressContinue(screen);
    await waitFor(() => expect(screen.getByTestId("pair-label-email")).toBeTruthy());

    const fields = [
      ["pair-field-address", "pair-label-address", "pair-address", "pairing.hubAddressLabel"],
      ["pair-field-email", "pair-label-email", "pair-email", "pairing.emailFieldLabel"],
      ["pair-field-password", "pair-label-password", "pair-password", "pairing.passwordFieldLabel"],
    ] as const;
    for (const [fieldID, labelID, inputID, key] of fields) {
      const field = screen.getByTestId(fieldID);
      expect(within(field).getByTestId(labelID)).toBeTruthy();
      expect(within(field).getByTestId(inputID)).toBeTruthy();
      expect(within(field).getByText(t(key))).toBeTruthy();
      const order = testIDOrder(screen, [labelID, inputID]);
      expect(order[0]).toBeGreaterThanOrEqual(0);
      expect(order[0]).toBeLessThan(order[1]!);
      expect(style(screen, inputID).minHeight).toBeGreaterThanOrEqual(44);
    }

    // The segment capsule stays 32pt inside a touch area that does not shrink
    // below the signed floor.
    for (const id of ["pair-segment-hub", "pair-segment-node"]) {
      expect(style(screen, id).minHeight).toBeGreaterThanOrEqual(44);
    }
  });

  it("reveals the password only while 显示 is on and hides it again", async () => {
    systemScheme.mockReturnValue("dark");
    const screen = await render(<PairScreen />);

    await fireEvent.changeText(addressField(screen), HTTPS);
    await pressContinue(screen);
    const password = await screen.findByTestId("pair-password");
    await fireEvent.changeText(password, "not-a-real-password");

    // Starts obscured, with 显示 at its trailing edge.
    expect(screen.getByTestId("pair-password").props.secureTextEntry).toBe(true);
    expect(screen.getByLabelText(t("pairing.showPassword"))).toBeTruthy();

    await fireEvent.press(screen.getByTestId("pair-reveal"));
    expect(screen.getByTestId("pair-password").props.secureTextEntry).toBe(false);
    expect(screen.getByTestId("pair-password").props.value).toBe(
      "not-a-real-password",
    );
    expect(screen.getByLabelText(t("pairing.hidePassword"))).toBeTruthy();
    expect(screen.queryByLabelText(t("pairing.showPassword"))).toBeNull();

    // 隐藏 puts it back without losing what was typed.
    await fireEvent.press(screen.getByTestId("pair-reveal"));
    expect(screen.getByTestId("pair-password").props.secureTextEntry).toBe(true);
    expect(screen.getByTestId("pair-password").props.value).toBe(
      "not-a-real-password",
    );
    expect(screen.getByLabelText(t("pairing.showPassword"))).toBeTruthy();
  });

  it("keeps exactly one filled primary per segment and outlines the rest", async () => {
    systemScheme.mockReturnValue("dark");
    const screen = await render(<PairScreen />);

    const blue = palette.dark.blue;
    const hubButtons = buttonsIn(screen, "pair-root");
    const hubFilled = hubButtons.filter(
      (button) => button.style.backgroundColor === blue,
    );
    expect(hubFilled.map((button) => button.id)).toEqual(["pair-continue"]);
    for (const button of hubButtons) {
      if (button.id === "pair-continue") continue;
      expect(button.style.backgroundColor).not.toBe(blue);
    }

    // The switch is state, not a route: the node form replaces the Hub one and
    // still has exactly one filled primary.
    await fireEvent.press(screen.getByTestId("pair-segment-node"));
    const nodeButtons = buttonsIn(screen, "pair-root");
    const nodeFilled = nodeButtons.filter(
      (button) => button.style.backgroundColor === blue,
    );
    expect(nodeFilled.map((button) => button.id)).toEqual(["pair-submit"]);
    for (const button of nodeButtons) {
      if (button.id === "pair-submit") continue;
      expect(button.style.backgroundColor).not.toBe(blue);
    }
    expect(
      screen.getByTestId("pair-segment-node").props.accessibilityState,
    ).toEqual({ selected: true });
    expect(
      screen.getByTestId("pair-segment-hub").props.accessibilityState,
    ).toEqual({ selected: false });
  });

  it("keeps typed values when the segment is switched in both directions", async () => {
    systemScheme.mockReturnValue("dark");
    const screen = await render(<PairScreen />);

    await fireEvent.changeText(addressField(screen), HTTPS);
    await pressContinue(screen);
    const email = await screen.findByTestId("pair-email");
    await fireEvent.changeText(email, EMAIL);

    await fireEvent.press(screen.getByTestId("pair-segment-node"));
    await fireEvent.changeText(screen.getByTestId("pair-node-link"), NODE_LINK);

    // Hub address and email survive the round trip.
    await fireEvent.press(screen.getByTestId("pair-segment-hub"));
    expect(screen.getByTestId("pair-address").props.value).toBe(HTTPS);
    expect(screen.getByTestId("pair-email").props.value).toBe(EMAIL);

    // And the node link survives the other direction.
    await fireEvent.press(screen.getByTestId("pair-segment-node"));
    expect(screen.getByTestId("pair-node-link").props.value).toBe(NODE_LINK);
  });

  it("paints the screen from the dark and light token sets", async () => {
    for (const scheme of ["dark", "light"] as const) {
      systemScheme.mockReturnValue(scheme);
      const screen = await render(<PairScreen />);

      // Track, selected capsule, field border and the one filled primary all
      // come from the scheme's palette, not from a literal.
      expect(style(screen, "pair-segment").backgroundColor).toBe(
        palette[scheme].fill,
      );
      expect(style(screen, "pair-segment-hub-capsule").backgroundColor).toBe(
        palette[scheme].elevated,
      );
      expect(style(screen, "pair-address").borderColor).toBe(
        palette[scheme].hairlineStrong,
      );
      expect(style(screen, "pair-continue").backgroundColor).toBe(
        palette[scheme].blue,
      );
      const label = StyleSheet.flatten(
        within(screen.getByTestId("pair-continue")).getByText(
          t("pairing.hubContinue"),
        ).props.style,
      ) as TextStyle;
      expect(label.color).toBe(palette[scheme].onBrand);
    }
  });
});
