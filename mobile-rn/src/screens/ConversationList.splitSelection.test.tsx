import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from "@jest/globals";
import { render } from "@testing-library/react-native";
import { StyleSheet, Text, useColorScheme } from "react-native";
import SplitListLayout from "../layout/SplitListLayout";
import { palette, wash } from "../theme/tokens";
import type {
  ConversationRow,
  DeviceGroup,
  ListViewState,
} from "../list/listModel";
import ConversationList from "./ConversationList";

/**
 * KIN-MOBILE-001 R3 — the split marks the conversation the right pane shows.
 *
 * KIN-CONTINUE-007's signed 820 frame paints exactly one row `#eef3ff`; the
 * mark follows tap-open, deep link and pane switch because it reads the same
 * `selectedTaskId` the layout keys the pane by. The phone stack is unchanged:
 * below 768 the layout publishes no selection, and the keyboard/return ring
 * stays a separate signal on the row's border.
 *
 * `useColorScheme` is mocked at the platform module the hook imports, as
 * `SplitListLayout.dark.test.tsx` does, so the dark fill is the real palette.
 */

jest.mock("react-native/Libraries/Utilities/useColorScheme", () => ({
  __esModule: true,
  default: jest.fn(),
}));

const systemScheme = jest.mocked(useColorScheme) as jest.MockedFunction<
  () => ReturnType<typeof useColorScheme> | undefined
>;

const t = (key: string): string => key;

/** The tuned washes the implementation must paint; the frame pins them. */
const LIGHT_ALPHA = 0.08;
const DARK_ALPHA = 0.22;

function row(id: string): ConversationRow {
  return {
    id,
    title: `${id} title`,
    agentId: "kin",
    at: 1000,
    timeLabel: "t1000",
    statusKey: "sessions.statusSucceeded",
    status: "succeeded",
    pending: 0,
    remote: false,
  };
}

function state(
  rows: ConversationRow[] = [row("a1"), row("a2"), row("a3"), row("a4")],
): ListViewState {
  const groups: DeviceGroup[] = [
    {
      id: "dev-a",
      label: "Laptop",
      isSelf: true,
      online: true,
      count: rows.length,
      projects: [
        {
          key: "/work/alpha",
          label: "Alpha",
          open: true,
          lastActivityAt: 1000,
          rows,
        },
      ],
    },
  ];
  return { status: "ready", groups, error: null };
}

function Harness({
  width,
  selected,
  focused,
  rows,
}: {
  width: number;
  selected: string | null;
  focused?: string;
  rows?: ConversationRow[];
}) {
  return (
    <SplitListLayout
      conversation={<Text>conversation</Text>}
      emptyLabel="Pick a chat to read it here"
      list={
        <ConversationList
          initialFocusId={focused}
          onOpen={() => {}}
          onQueryChange={() => {}}
          onRefresh={() => {}}
          query=""
          state={state(rows)}
          t={t}
        />
      }
      selectedTaskId={selected}
      width={width}
    />
  );
}

type Screen = Awaited<ReturnType<typeof render>>;

function rowStyle(screen: Screen, id: string) {
  return StyleSheet.flatten(screen.getByTestId(`row:${id}`).props.style);
}

/** Parse the three palette spellings this suite asserts on. */
function rgbOf(color: string): [number, number, number] {
  const hex = /^#([0-9a-f]{6})$/i.exec(color);
  if (hex) {
    const n = parseInt(hex[1]!, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  const rgb = /^rgba?\((\d+), (\d+), (\d+)(?:, [\d.]+)?\)$/.exec(color);
  if (!rgb) throw new Error(`cannot read colour ${color}`);
  return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
}

/** A `wash()` fill as the reader sees it over the row's own backdrop. */
function composite(fill: string, backdrop: string): [number, number, number] {
  const alpha = /^rgba\(\d+, \d+, \d+, ([\d.]+)\)$/.exec(fill);
  if (!alpha) throw new Error(`not a wash fill: ${fill}`);
  const a = Number(alpha[1]);
  const over = rgbOf(fill);
  const under = rgbOf(backdrop);
  return [0, 1, 2].map((i) =>
    Math.round(over[i]! * a + under[i]! * (1 - a)),
  ) as [number, number, number];
}

function luminance([r, g, b]: [number, number, number]): number {
  const lin = (value: number) => {
    const c = value / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrast(a: [number, number, number], b: [number, number, number]) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

/**
 * The opaque fill the row must paint: the tuned wash composited over the
 * row's own base. A translucent wash would replace that base instead of
 * layering on it, letting the page grey through.
 */
function expectedFill(scheme: "light" | "dark"): string {
  const colors = palette[scheme];
  const alpha = scheme === "light" ? LIGHT_ALPHA : DARK_ALPHA;
  const [r, g, b] = composite(wash(colors.blue, alpha), colors.bg);
  return `rgb(${r}, ${g}, ${b})`;
}

describe("KIN-MOBILE-001 R3: the split's selected conversation", () => {
  beforeEach(() => {
    systemScheme.mockReturnValue("light");
  });

  afterEach(() => {
    systemScheme.mockReset();
  });

  it("KIN-MOBILE-001 R3: the split marks the open conversation with the signed selected fill", async () => {
    const screen = await render(<Harness selected="a2" width={820} />);

    const selected = rowStyle(screen, "a2");
    // The fill is the tuned wash composited over the row's own base, so it
    // is opaque and does not let the page grey through.
    expect(selected.backgroundColor).toBe(expectedFill("light"));
    expect(selected.backgroundColor).toMatch(/^rgb\(/);
    // And it lands on KIN-CONTINUE-007's signed `#eef3ff`: within a few RGB
    // units, not merely "some blue".
    const painted = rgbOf(selected.backgroundColor!);
    const signed: [number, number, number] = [238, 243, 255];
    for (let i = 0; i < 3; i += 1) {
      expect(Math.abs(painted[i]! - signed[i]!)).toBeLessThanOrEqual(4);
    }
    // VoiceOver announces the open row as selected, and exactly one row.
    expect(screen.getByTestId("row:a2").props.accessibilityState).toEqual({
      selected: true,
    });
    expect(
      screen.getAllByTestId(/^row:/).filter(
        (node) => node.props.accessibilityState?.selected === true,
      ),
    ).toHaveLength(1);

    // Every other row keeps the plain row paint and no selected state.
    const other = rowStyle(screen, "a1");
    expect(other.backgroundColor).toBe(palette.light.bg);
    expect(
      screen.getByTestId("row:a1").props.accessibilityState?.selected ?? false,
    ).toBe(false);
  });

  it("KIN-MOBILE-001 R3: an encoded deep-link id still marks its row", async () => {
    // A deep link whose task id contains a reserved character arrives as the
    // URL segment `a%2F2`, while the row's id is the decoded `a/2`. The mark
    // must follow the task id, not its escape, or the reader's own deep link
    // lands on a list with no row highlighted (R-rn-split-selection rework).
    const screen = await render(
      <Harness rows={[row("a/2")]} selected="a%2F2" width={820} />,
    );

    expect(rowStyle(screen, "a/2").backgroundColor).toBe(expectedFill("light"));
    expect(screen.getByTestId("row:a/2").props.accessibilityState).toEqual({
      selected: true,
    });
  });

  it("KIN-MOBILE-001 R3: the dark selected fill keeps the title and meta legible", async () => {
    systemScheme.mockReturnValue("dark");
    const screen = await render(<Harness selected="a2" width={820} />);

    const selected = rowStyle(screen, "a2");
    expect(selected.backgroundColor).toBe(expectedFill("dark"));
    expect(selected.backgroundColor).toMatch(/^rgb\(/);
    const painted = rgbOf(selected.backgroundColor!);
    expect(contrast(painted, rgbOf(palette.dark.text))).toBeGreaterThanOrEqual(
      4.5,
    );
    expect(contrast(painted, rgbOf(palette.dark.muted))).toBeGreaterThanOrEqual(
      4.5,
    );
  });

  it("KIN-MOBILE-001 R3: the selected fill follows the open conversation", async () => {
    const screen = await render(<Harness selected="a2" width={820} />);
    expect(rowStyle(screen, "a2").backgroundColor).toBe(
      expectedFill("light"),
    );

    // A pane switch (deep link, tap or back) moves the one mark with the id.
    await screen.rerender(<Harness selected="a3" width={820} />);
    expect(rowStyle(screen, "a3").backgroundColor).toBe(
      expectedFill("light"),
    );
    expect(rowStyle(screen, "a2").backgroundColor).toBe(palette.light.bg);
    expect(screen.getByTestId("row:a3").props.accessibilityState).toEqual({
      selected: true,
    });
    expect(
      screen.getByTestId("row:a2").props.accessibilityState?.selected ?? false,
    ).toBe(false);

    // An empty right pane leaves no row marked.
    await screen.rerender(<Harness selected={null} width={820} />);
    for (const id of ["a1", "a2", "a3", "a4"]) {
      expect(rowStyle(screen, id).backgroundColor).toBe(palette.light.bg);
      expect(
        screen.getByTestId(`row:${id}`).props.accessibilityState?.selected ??
          false,
      ).toBe(false);
    }
  });

  it("KIN-MOBILE-001 R3: the phone stack does not mark a row", async () => {
    // 767 is the largest stack width; the right pane does not exist, so the
    // open id must not leak a mark into the phone list.
    const screen = await render(<Harness selected="a2" width={767} />);
    for (const id of ["a1", "a2", "a3", "a4"]) {
      expect(rowStyle(screen, id).backgroundColor).toBe(palette.light.bg);
      expect(
        screen.getByTestId(`row:${id}`).props.accessibilityState?.selected ??
          false,
      ).toBe(false);
    }
  });

  it("KIN-MOBILE-001 R3: selection and keyboard focus stay separate", async () => {
    const screen = await render(
      <Harness focused="a1" selected="a2" width={820} />,
    );

    // The focused row keeps its ring and no fill: the ring is the keyboard's
    // signal, not a second selected mark.
    const focused = rowStyle(screen, "a1");
    expect(focused.borderColor).toBe(palette.light.focusRing);
    expect(focused.borderWidth).toBe(2);
    expect(focused.backgroundColor).toBe(palette.light.bg);

    // The selected row needs no focus to carry the fill.
    const selected = rowStyle(screen, "a2");
    expect(selected.backgroundColor).toBe(
      expectedFill("light"),
    );
    expect(selected.borderWidth).toBeUndefined();

    // Both signals can land on one row without either swallowing the other.
    await screen.rerender(<Harness focused="a1" selected="a1" width={820} />);
    const both = rowStyle(screen, "a1");
    expect(both.backgroundColor).toBe(
      expectedFill("light"),
    );
    expect(both.borderColor).toBe(palette.light.focusRing);
    expect(both.borderWidth).toBe(2);
  });

  it("KIN-MOBILE-001 R3: the selected fill moves no geometry and keeps the 44pt floor", async () => {
    const screen = await render(<Harness selected="a2" width={820} />);

    // a2 and a3 are both middle rows of the same group: the only style
    // difference the mark may make is the background colour.
    const selected = { ...rowStyle(screen, "a2") };
    const next = { ...rowStyle(screen, "a3") };
    delete selected.backgroundColor;
    delete next.backgroundColor;
    expect(selected).toEqual(next);
    expect(rowStyle(screen, "a2").minHeight).toBeGreaterThanOrEqual(44);

    // The section's last entry is a row, and it carries the group's signed
    // 14pt corners: the mark must not take them away.
    await screen.rerender(<Harness selected="a4" width={820} />);
    expect(rowStyle(screen, "a4").borderBottomLeftRadius).toBe(14);
    expect(rowStyle(screen, "a4").borderBottomRightRadius).toBe(14);
    expect(rowStyle(screen, "a4").minHeight).toBeGreaterThanOrEqual(44);

    // The two text lines are still painted, one title each.
    expect(screen.getByText("a4 title")).toBeTruthy();
  });
});
