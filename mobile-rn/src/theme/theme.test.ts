import { createElement } from "react";
import { beforeEach, describe, expect, it, jest } from "@jest/globals";
import { fireEvent, render } from "@testing-library/react-native";
import { StyleSheet, useColorScheme, type StyleProp, type ViewStyle } from "react-native";
import type { Machine } from "../../../ui/src/lib/devices";
import { t } from "../i18n";
import { createListMemory } from "../list/listModel";
import { storedSession, task as fixtureTask } from "../start/testSupport";
import { createReadingMemory } from "../thread/readingMemory";
import { palette, scrim, wash, type Palette, type Scheme } from "./tokens";
import ConversationView from "../screens/ConversationView";
import ListScreen from "../screens/ListScreen";
import PairScreen from "../../app/pair";

jest.mock("react-native/Libraries/Utilities/useColorScheme", () => ({ __esModule: true, default: jest.fn() }));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn() }), useLocalSearchParams: () => ({ hub: "https://kin.example.com" }) }));
jest.mock("../auth/hubSignIn", () => ({
  hubSignIn: {
    probe: jest.fn(async () => ({
      ok: true,
      origin: "https://kin.example.com",
      status: { origin: "https://kin.example.com", needsBootstrap: false, claimable: false, authenticated: false, providers: [{ id: "password", label: "Password", kind: "password" }] },
    })),
    signInWithPassword: jest.fn(),
    startProvider: jest.fn(),
    completeCallback: jest.fn(),
    cancel: jest.fn(),
  },
}));
jest.mock("../auth/pairing", () => ({ pairing: { pairWithLink: jest.fn(), clearRetired: jest.fn() } }));

const systemScheme = jest.mocked(useColorScheme) as jest.MockedFunction<() => ReturnType<typeof useColorScheme> | undefined>;
const MACHINES: Machine[] = [{ id: "dev-a", label: "Laptop", isSelf: true, online: true, roots: [], agents: [] }];

type RGB = [number, number, number];
function channels(value: string): RGB {
  const hex = /^#([0-9a-f]{6})$/i.exec(value);
  if (hex) { const n = parseInt(hex[1]!, 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
  const rgb = /^rgb\((\d+), (\d+), (\d+)\)$/.exec(value);
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  throw new Error(`${value} is not a colour this check can measure`);
}
const lin = (c: number) => (c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4);
const lum = ([r, g, b]: RGB) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
const contrast = (a: RGB, b: RGB) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
function over(tint: string, base: string): RGB {
  const rgba = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(tint);
  if (!rgba) throw new Error(`${tint} is not a tint this check can compose`);
  const alpha = Number(rgba[4]);
  const under = channels(base);
  return [0, 1, 2].map((i) => Number(rgba[i + 1]) * alpha + under[i]! * (1 - alpha)) as RGB;
}
const styleOf = (node: { props: { style?: unknown } }) => (StyleSheet.flatten(node.props.style as StyleProp<ViewStyle>) ?? {}) as Record<string, unknown>;

describe("KIN-MOBILE-002 R1b screens & contrast", () => {
  beforeEach(() => { systemScheme.mockReset(); });

  it.each(["dark", "light"] as const)("KIN-MOBILE-002 R1b: list and conversation paint %s from the palette", async (scheme) => {
    systemScheme.mockReturnValue(scheme);
    const listView = await render(
      createElement(ListScreen, {
        fetchImpl: jest.fn(async () => ({ ok: true, status: 200, json: async () => [{ ...fixtureTask(), title: "First conversation", status: "succeeded" }] })) as unknown as typeof fetch,
        formatTime: (at: number) => `t${at}`,
        machines: MACHINES,
        memory: createListMemory(),
        onNeedsPairing: jest.fn(),
        onOpen: jest.fn(),
        readSessionImpl: storedSession,
        selfDeviceId: "dev-a",
      }),
    );
    const row = await listView.findByTestId("row:task-1");
    expect(styleOf(listView.getByText("First conversation")).color).toBe(palette[scheme].text);
    expect(styleOf(row).borderBottomColor).toBe(palette[scheme].hairlineStrong);
    expect(styleOf(row).backgroundColor).toBe(palette[scheme].bg);

    const convView = await render(
      createElement(ConversationView, {
        onBack: jest.fn(),
        onSend: async () => ({ ok: true, queued: false }),
        readingMemory: createReadingMemory(),
        state: {
          taskId: "task-reading",
          title: "Morning planning",
          status: "ready",
          turns: [
            { kind: "user", item: { kind: "message", key: "user-1", speaker: "you", text: "what changed?" } },
            { kind: "agent", speaker: "kin", items: [{ kind: "message", key: "agent-1", speaker: "kin", text: "the suite is green" }] },
          ],
          running: false,
          sendQueue: [],
          banner: null,
          reason: null,
        },
        t,
      }),
    );
    expect(styleOf(convView.getByText("the suite is green")).color).toBe(palette[scheme].text);
    expect(styleOf(convView.getByTestId("conversation:composerBar")).borderColor).toBe(palette[scheme].hairlineStrong);
  });

  it("KIN-MOBILE-002 R1b: the pair screen paints its text and placeholders from the palette", async () => {
    systemScheme.mockReturnValue("dark");
    const view = await render(createElement(PairScreen));
    expect(styleOf(view.getByText(t("pairing.pairTitle"))).color).toBe(palette.dark.text);
    const hub = view.getByLabelText(t("pairing.hubPlaceholder"));
    expect(styleOf(hub).color).toBe(palette.dark.text);
    expect(hub.props.placeholderTextColor).toBe(palette.dark.muted);

    await fireEvent.press(view.getByText(t("pairing.hubContinue")));
    expect((await view.findByLabelText(t("account.emailLabel"))).props.placeholderTextColor).toBe(palette.dark.muted);
    expect(view.getByLabelText(t("account.passwordLabel")).props.placeholderTextColor).toBe(palette.dark.muted);
    expect(styleOf(view.getByText("https://kin.example.com")).color).toBe(palette.dark.text);

    await fireEvent.press(view.getByTestId("pair-segment-node"));
    expect(styleOf(view.getByText(t("pairing.hubNodeTitle"))).color).toBe(palette.dark.text);
    const node = view.getByLabelText(t("pairing.hint"));
    expect(styleOf(node).color).toBe(palette.dark.text);
    expect(node.props.placeholderTextColor).toBe(palette.dark.muted);
  });

  it("KIN-MOBILE-002 R1b: every sampled ink clears 4.5:1 and matches expected contrast", () => {
    const expected: Record<Scheme, { text: number; muted: number }> = { dark: { text: 16.0, muted: 6.1 }, light: { text: 17.0, muted: 6.6 } };
    for (const scheme of ["dark", "light"] as const) {
      const colors: Palette = palette[scheme];
      const pairs: [string, string, RGB][] = [
        ["text/bg", colors.text, channels(colors.bg)],
        ["secondary/bg", colors.secondary, channels(colors.bg)],
        ["muted/bg", colors.muted, channels(colors.bg)],
        ["orangeInk/wash", colors.orangeInk, over(wash(colors.orange, 0.15), colors.bg)],
        ["onStatus/red", colors.onStatus, channels(colors.red)],
      ];
      for (const [name, fg, bg] of pairs) expect({ scheme, name, passes: contrast(channels(fg), bg) >= 4.5 }).toEqual({ scheme, name, passes: true });
      expect(contrast(channels(colors.text), channels(colors.bg))).toBeCloseTo(expected[scheme].text, 1);
      expect(contrast(channels(colors.muted), channels(colors.bg))).toBeCloseTo(expected[scheme].muted, 1);
    }
  });

  it("KIN-MOBILE-002 R1b: wash() spells a tint, refuses unparseable colours, and scrim is constant", () => {
    expect(wash("#0b57d0", 0.15)).toBe("rgba(11, 87, 208, 0.15)");
    expect(wash("rgb(10, 132, 255)", 0.12)).toBe("rgba(10, 132, 255, 0.12)");
    expect(() => wash("transparent", 0.15)).toThrow();
    expect(() => wash("#fff", 0.15)).toThrow();
    expect(scrim).toBe("rgba(0, 0, 0, 0.35)");
  });
});
