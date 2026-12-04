import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render, waitFor, within } from "@testing-library/react-native";
import { StyleSheet, useColorScheme, type TextStyle, type ViewStyle } from "react-native";
import { createHubSignIn, normalizeHubOrigin, parseHubConnectLink } from "../auth/hub";
import { SESSION_KEY, readSession, type SecureBackend } from "../auth/tokenStore";
import { t } from "../i18n";
import { palette } from "../theme/tokens";

jest.mock("react-native/Libraries/Utilities/useColorScheme", () => ({
  __esModule: true,
  default: jest.fn(),
}));
jest.mock("expo-router", () => ({
  useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
  useLocalSearchParams: () => ({}),
}));
jest.mock("../auth/pairing", () => ({ pairing: { pairWithLink: jest.fn(), clearRetired: jest.fn() } }));
jest.mock("../auth/hubSignIn", () => {
  const actual = jest.requireActual<typeof import("../auth/hub")>("../auth/hub");
  const entries = new Map<string, string>();
  const store = {
    getItemAsync: async (key: string) => entries.get(key) ?? null,
    setItemAsync: async (key: string, value: string) => { entries.set(key, value); },
    deleteItemAsync: async (key: string) => { entries.delete(key); },
  };
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const control = { failNext: false };
  const fetchImpl = jest.fn(async (input: string, init?: RequestInit) => {
    calls.push({ url: input, init });
    if (control.failNext) {
      control.failNext = false;
      throw new Error("offline");
    }
    const body = { providers: [{ id: "password", label: "Password", kind: "password" }] };
    return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) } as unknown as Response;
  });
  return { hubSignIn: actual.createHubSignIn({ store, fetchImpl: fetchImpl as unknown as typeof fetch }), __entries: entries, __calls: calls, __control: control };
});

import PairScreen from "../../app/pair";

const systemScheme = jest.mocked(useColorScheme) as jest.MockedFunction<
  () => ReturnType<typeof useColorScheme> | undefined
>;
const harness = jest.requireMock("../auth/hubSignIn") as unknown as {
  __entries: Map<string, string>;
  __calls: Array<{ url: string; init?: RequestInit }>;
  __control: { failNext: boolean };
};

const PLAIN = "http://192.168.1.42:7777";
const EDITED = "http://192.168.1.42:7778";
const HTTPS = "https://h.example";
const EMAIL = "owner@example.com";
const NODE_LINK = "kin://pair?token=not-a-real-token";

type Screen = Awaited<ReturnType<typeof render>>;

function memoryStore(): SecureBackend & { entries: Map<string, string> } {
  const entries = new Map<string, string>();
  return {
    entries,
    getItemAsync: async (key) => entries.get(key) ?? null,
    setItemAsync: async (key, value) => { entries.set(key, value); },
    deleteItemAsync: async (key) => { entries.delete(key); },
  };
}

const jsonResponse = (status: number, body: unknown) =>
  ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) }) as unknown as Response;

const addressField = (screen: Screen) => screen.getByLabelText(t("pairing.hubPlaceholder") as string);
const pressContinue = (screen: Screen) => fireEvent.press(screen.getByText(t("pairing.hubContinue") as string));
const styleOf = (screen: Screen, id: string) => StyleSheet.flatten(screen.getByTestId(id).props.style) as ViewStyle;
const textStyleOf = (screen: Screen, id: string) => StyleSheet.flatten(screen.getByTestId(id).props.style) as TextStyle;

async function confirmPlaintext(screen: Screen, origin = PLAIN) {
  await fireEvent.changeText(addressField(screen), origin);
  await pressContinue(screen);
  await fireEvent.press(screen.getByText(t("pairing.hubPlaintextConfirm") as string));
}

function buttonsIn(screen: Screen, rootID: string): { id: string; style: ViewStyle }[] {
  const found: { id: string; style: ViewStyle }[] = [];
  const walk = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    const el = node as { props?: { accessibilityRole?: string; style?: unknown; testID?: string }; children?: unknown[] };
    if (el.props?.accessibilityRole === "button") {
      found.push({ id: el.props.testID ?? "", style: (StyleSheet.flatten(el.props.style as never) ?? {}) as ViewStyle });
    }
    if (Array.isArray(el.children)) el.children.forEach(walk);
  };
  walk(screen.getByTestId(rootID));
  return found;
}

function testIDOrder(screen: Screen, ids: string[]): number[] {
  const seen: string[] = [];
  const walk = (node: unknown): void => {
    if (!node || typeof node !== "object") return;
    const el = node as { props?: { testID?: string }; children?: unknown[] };
    if (el.props?.testID !== undefined && ids.includes(el.props.testID)) seen.push(el.props.testID);
    if (Array.isArray(el.children)) el.children.forEach(walk);
  };
  walk(screen.getByTestId("pair-root"));
  return ids.map((id) => seen.indexOf(id));
}

beforeEach(() => {
  jest.clearAllMocks();
  harness.__entries.clear();
  harness.__calls.length = 0;
  harness.__control.failNext = false;
  systemScheme.mockReturnValue("dark");
});

afterEach(() => {
  jest.clearAllMocks();
});

describe("KIN-MOBILE-002 R2 plaintext Hub confirmation & session", () => {
  it("KIN-MOBILE-002 R2: http Hub off loopback asks before request, rejecting sends none, confirming sends opt-in", async () => {
    const screen = await render(<PairScreen />);
    await fireEvent.changeText(addressField(screen), PLAIN);
    await pressContinue(screen);
    expect(screen.getByText(t("pairing.hubPlaintextTitle"))).toBeTruthy();
    expect(screen.getByText(t("pairing.hubPlaintextBody"))).toBeTruthy();
    expect(harness.__calls).toHaveLength(0);

    await fireEvent.press(screen.getByText(t("pairing.hubPlaintextCancel") as string));
    expect(screen.queryByText(t("pairing.hubPlaintextTitle"))).toBeNull();
    await pressContinue(screen);
    expect(screen.getByText(t("pairing.hubPlaintextTitle"))).toBeTruthy();
    expect(harness.__calls).toHaveLength(0);

    await fireEvent.press(screen.getByText(t("pairing.hubPlaintextConfirm") as string));
    await waitFor(() => expect(harness.__calls).toHaveLength(1));
    expect(harness.__calls[0]!.url).toBe(`${PLAIN}/api/auth/status`);
    await waitFor(() => expect(screen.getByText(t("pairing.hubPasswordHint"))).toBeTruthy());
  });

  it("KIN-MOBILE-002 R2: confirmation binds to exact origin, survives back, and editing address clears it", async () => {
    const screen = await render(<PairScreen />);
    await confirmPlaintext(screen);
    await waitFor(() => expect(screen.getByText(t("pairing.hubPasswordHint") as string)).toBeTruthy());
    expect(harness.__calls).toHaveLength(1);

    await fireEvent.press(screen.getByText(t("pairing.hubBack") as string));
    await pressContinue(screen);
    expect(screen.queryByText(t("pairing.hubPlaintextTitle"))).toBeNull();
    await waitFor(() => expect(harness.__calls).toHaveLength(2));
    expect(harness.__calls[1]!.url).toBe(`${PLAIN}/api/auth/status`);

    await fireEvent.changeText(addressField(screen), EDITED);
    await pressContinue(screen);
    expect(screen.getByText(t("pairing.hubPlaintextTitle"))).toBeTruthy();
    expect(harness.__calls.some((call) => call.url.includes(":7778"))).toBe(false);
  });

  it("KIN-MOBILE-002 R2: editing address clears Hub failure; https Hub never asks", async () => {
    const screen = await render(<PairScreen />);
    await fireEvent.changeText(addressField(screen), HTTPS);
    harness.__control.failNext = true;
    await pressContinue(screen);
    await waitFor(() => expect(screen.getByText(t("pairing.unreachable") as string)).toBeTruthy());

    await fireEvent.changeText(addressField(screen), PLAIN);
    await waitFor(() => expect(screen.queryByText(t("pairing.unreachable") as string)).toBeNull());
    await pressContinue(screen);
    expect(screen.getByText(t("pairing.hubPlaintextTitle"))).toBeTruthy();

    harness.__calls.length = 0;
    const httpsScreen = await render(<PairScreen />);
    await fireEvent.changeText(addressField(httpsScreen), HTTPS);
    await pressContinue(httpsScreen);
    await waitFor(() => expect(harness.__calls).toHaveLength(1));
    expect(harness.__calls[0]!.url).toBe(`${HTTPS}/api/auth/status`);
    expect(httpsScreen.queryByText(t("pairing.hubPlaintextTitle"))).toBeNull();
  });

  it("KIN-MOBILE-002 R2: confirmed plaintext Hub signs in and persists insecure flag", async () => {
    const screen = await render(<PairScreen />);
    await confirmPlaintext(screen);
    await waitFor(() => expect(screen.getByText(t("pairing.hubPasswordHint"))).toBeTruthy());

    await fireEvent.changeText(screen.getByLabelText(t("account.emailLabel") as string), EMAIL);
    await fireEvent.changeText(screen.getByLabelText(t("account.passwordLabel") as string), "not-a-real-password");
    await fireEvent.press(screen.getByText(t("pairing.hubSignIn") as string));

    await waitFor(() => expect(harness.__calls).toHaveLength(3));
    expect(harness.__calls.map((c) => c.url)).toEqual([`${PLAIN}/api/auth/status`, `${PLAIN}/api/auth/login`, `${PLAIN}/api/auth/me`]);
    expect(JSON.parse(harness.__entries.get(SESSION_KEY) ?? "")).toEqual({ kind: "hub", origin: PLAIN, insecure: true });
  });

  it("KIN-MOBILE-002 R2: stored plaintext session flag survives read; missing flag fails closed; normalizer stays default-deny", async () => {
    const store = memoryStore();
    const calls: string[] = [];
    const signIn = createHubSignIn({
      store,
      fetchImpl: (async (input: string) => {
        calls.push(input);
        return jsonResponse(200, input.endsWith("/api/auth/me") ? { user: { email: EMAIL } } : {});
      }) as unknown as typeof fetch,
    });
    expect(await signIn.signInWithPassword(PLAIN, EMAIL, "not-a-real-password", { allowInsecure: true })).toEqual({ ok: true, origin: PLAIN });
    expect(calls).toEqual([`${PLAIN}/api/auth/login`, `${PLAIN}/api/auth/me`]);
    await expect(readSession(store)).resolves.toEqual({ kind: "hub", origin: PLAIN, insecure: true });

    const strictStore = memoryStore();
    strictStore.entries.set(SESSION_KEY, JSON.stringify({ kind: "hub", origin: PLAIN }));
    const strictCalls: string[] = [];
    createHubSignIn({ store: strictStore, fetchImpl: (async (u: string) => (strictCalls.push(u), jsonResponse(200, {}))) as unknown as typeof fetch });
    await expect(readSession(strictStore)).resolves.toBeNull();
    expect(strictCalls).toHaveLength(0);

    expect(normalizeHubOrigin(PLAIN)).toBeNull();
    expect(normalizeHubOrigin(PLAIN, { allowInsecure: false })).toBeNull();
    expect(normalizeHubOrigin(PLAIN, { allowInsecure: true })).toBe(PLAIN);
    expect(normalizeHubOrigin(HTTPS)).toBe(HTTPS);
    expect(normalizeHubOrigin(HTTPS, { allowInsecure: true })).toBe(HTTPS);
    expect(normalizeHubOrigin("http://127.0.0.1:7777")).toBe("http://127.0.0.1:7777");
    expect(normalizeHubOrigin("http://127.0.0.1:7777", { allowInsecure: true })).toBe("http://127.0.0.1:7777");
    expect(parseHubConnectLink(`kin://connect?hub=${PLAIN}`)).toBeNull();
  });
});

describe("KIN-MOBILE-002 R2 pair screen visual", () => {
  it("pins heading, subtitle, Hub segment default, field labels above 44pt inputs, and primary buttons", async () => {
    const screen = await render(<PairScreen />);
    expect(screen.getByText(t("pairing.pairTitle"))).toBeTruthy();
    expect(screen.getByText(t("pairing.pairSubtitle"))).toBeTruthy();
    expect(styleOf(screen, "pair-root")).toBeDefined();
    expect(screen.getByText(t("pairing.hubAccountSegment"))).toBeTruthy();
    expect(screen.getByText(t("pairing.nodeSegment"))).toBeTruthy();
    expect(screen.getByTestId("pair-segment-hub").props.accessibilityState).toEqual({ selected: true });
    expect(screen.getByTestId("pair-segment-node").props.accessibilityState).toEqual({ selected: false });
    expect(screen.getByTestId("pair-address")).toBeTruthy();
    expect(screen.queryByTestId("pair-node-link")).toBeNull();

    expect(textStyleOf(screen, "pair-label-address").color).toBe(palette.dark.secondary);
    const labelSize = textStyleOf(screen, "pair-label-address").fontSize ?? 0;
    expect(labelSize).toBeGreaterThanOrEqual(13);
    expect(labelSize).toBeLessThanOrEqual(15);

    const blue = palette.dark.blue;
    const hubButtons = buttonsIn(screen, "pair-root");
    expect(hubButtons.filter((b) => b.style.backgroundColor === blue).map((b) => b.id)).toEqual(["pair-continue"]);
    for (const b of hubButtons) if (b.id !== "pair-continue") expect(b.style.backgroundColor).not.toBe(blue);

    await fireEvent.changeText(addressField(screen), HTTPS);
    await pressContinue(screen);
    await waitFor(() => expect(screen.getByTestId("pair-label-email")).toBeTruthy());

    for (const [fieldID, labelID, inputID, key] of [
      ["pair-field-address", "pair-label-address", "pair-address", "pairing.hubAddressLabel"],
      ["pair-field-email", "pair-label-email", "pair-email", "pairing.emailFieldLabel"],
      ["pair-field-password", "pair-label-password", "pair-password", "pairing.passwordFieldLabel"],
    ] as const) {
      const field = screen.getByTestId(fieldID);
      expect(within(field).getByTestId(labelID)).toBeTruthy();
      expect(within(field).getByTestId(inputID)).toBeTruthy();
      expect(within(field).getByText(t(key))).toBeTruthy();
      const order = testIDOrder(screen, [labelID, inputID]);
      expect(order[0]).toBeGreaterThanOrEqual(0);
      expect(order[0]).toBeLessThan(order[1]!);
      expect(styleOf(screen, inputID).minHeight).toBeGreaterThanOrEqual(44);
    }
    for (const id of ["pair-segment-hub", "pair-segment-node"]) expect(styleOf(screen, id).minHeight).toBeGreaterThanOrEqual(44);
  });

  it("reveals password while on, switches segment with one primary button, and preserves typed values", async () => {
    const screen = await render(<PairScreen />);
    await fireEvent.changeText(addressField(screen), HTTPS);
    await pressContinue(screen);
    await fireEvent.changeText(await screen.findByTestId("pair-email"), EMAIL);
    await fireEvent.changeText(screen.getByTestId("pair-password"), "not-a-real-password");

    expect(screen.getByTestId("pair-password").props.secureTextEntry).toBe(true);
    expect(screen.getByLabelText(t("pairing.showPassword"))).toBeTruthy();
    await fireEvent.press(screen.getByTestId("pair-reveal"));
    expect(screen.getByTestId("pair-password").props.secureTextEntry).toBe(false);
    expect(screen.getByTestId("pair-password").props.value).toBe("not-a-real-password");
    expect(screen.getByLabelText(t("pairing.hidePassword"))).toBeTruthy();
    await fireEvent.press(screen.getByTestId("pair-reveal"));
    expect(screen.getByTestId("pair-password").props.secureTextEntry).toBe(true);

    await fireEvent.press(screen.getByTestId("pair-segment-node"));
    const blue = palette.dark.blue;
    const nodeButtons = buttonsIn(screen, "pair-root");
    expect(nodeButtons.filter((b) => b.style.backgroundColor === blue).map((b) => b.id)).toEqual(["pair-submit"]);
    for (const b of nodeButtons) if (b.id !== "pair-submit") expect(b.style.backgroundColor).not.toBe(blue);
    expect(screen.getByTestId("pair-segment-node").props.accessibilityState).toEqual({ selected: true });
    expect(screen.getByTestId("pair-segment-hub").props.accessibilityState).toEqual({ selected: false });

    await fireEvent.changeText(screen.getByTestId("pair-node-link"), NODE_LINK);
    await fireEvent.press(screen.getByTestId("pair-segment-hub"));
    expect(screen.getByTestId("pair-address").props.value).toBe(HTTPS);
    expect(screen.getByTestId("pair-email").props.value).toBe(EMAIL);
    await fireEvent.press(screen.getByTestId("pair-segment-node"));
    expect(screen.getByTestId("pair-node-link").props.value).toBe(NODE_LINK);
  });

  it.each(["dark", "light"] as const)("paints the screen from %s token set", async (scheme) => {
    systemScheme.mockReturnValue(scheme);
    const screen = await render(<PairScreen />);
    expect(styleOf(screen, "pair-segment").backgroundColor).toBe(palette[scheme].fill);
    expect(styleOf(screen, "pair-segment-hub-capsule").backgroundColor).toBe(palette[scheme].elevated);
    expect(styleOf(screen, "pair-address").borderColor).toBe(palette[scheme].hairlineStrong);
    expect(styleOf(screen, "pair-continue").backgroundColor).toBe(palette[scheme].blue);
    const label = StyleSheet.flatten(within(screen.getByTestId("pair-continue")).getByText(t("pairing.hubContinue")).props.style) as TextStyle;
    expect(label.color).toBe(palette[scheme].onBrand);
  });
});
