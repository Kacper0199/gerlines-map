import { describe, expect, it } from "vitest";
import type { TrainTop } from "../cars/car-layers.ts";
import type { FrameGroup } from "../motion/frame.ts";
import { trainPalette } from "../theme/tokens.ts";
import { BADGE_GAP_PX, BADGE_ROOF_M, badgeBox, badgeTextPx } from "./badge-look.ts";
import { BADGE_ON_TOP, BADGE_STACKED } from "./badge-shape.ts";
import { STACK_GAP_PX, STACK_SHOWN, STACK_TOUCH_PX } from "./badge-stack.ts";
import {
  type BadgeView,
  badgeOpacity,
  labelItems,
  selectedItem,
  TrainBadges,
} from "./label-layer.ts";

const SBAHN_DARK = trainPalette("dark").fill.sbahn;
const SBAHN_LIGHT = trainPalette("light").fill.sbahn;

function group(
  positions: number[],
  { alpha = 255, colour = SBAHN_DARK, hollow = false } = {},
): FrameGroup {
  const count = positions.length / 2;
  const spaced = Array.from({ length: count }, (_, i) => [
    positions[2 * i] as number,
    positions[2 * i + 1] as number,
    0,
  ]).flat();
  const fillColors = new Uint8Array(4 * count);
  const lineColors = new Uint8Array(4 * count);
  for (let i = 0; i < count; i++) {
    fillColors.set([...(hollow ? [35, 37, 42] : colour), alpha], 4 * i);
    lineColors.set([...(hollow ? colour : [35, 37, 42]), alpha], 4 * i);
  }
  return {
    hollow,
    count,
    positions: new Float64Array(spaced),
    iconAngles: new Float32Array(count),
    sizes: new Float32Array(count),
    fillColors,
    lineColors,
    ids: undefined,
  };
}

const VIEW: BadgeView = { zoom: 12, theme: "dark", markPx: 10, opacity: 1 };

interface Props {
  readonly id: string;
  readonly data: unknown[];
  readonly getPosition: (item: unknown, info: { target: number[] }) => number[];
  readonly getColor: (item: unknown, info: { target: number[] }) => number[];
  readonly getBackgroundColor: (item: unknown, info: { target: number[] }) => number[];
  readonly getPixelOffset: unknown;
  readonly extensions: unknown;
  readonly parameters: Record<string, unknown>;
  readonly beforeId?: string;
  readonly updateTriggers: Record<string, unknown>;
  readonly sizeScale: number;
}

const propsOf = (layer: { props: unknown }) => layer.props as Props;
const read = (fn: (item: unknown, info: { target: number[] }) => number[], item: unknown) =>
  fn(item, { target: [0, 0, 0, 0] });

describe("labelItems", () => {
  it("lists the labelled trains of every group in order and skips empty texts", () => {
    const items = labelItems([["RE 1", "", "S 2"], ["ICE 5"]]);
    expect(items.map((item) => [item.n, item.group, item.index, item.text])).toEqual([
      [0, 0, 0, "RE 1"],
      [1, 0, 2, "S 2"],
      [2, 1, 0, "ICE 5"],
    ]);
  });

  it("skips groups without labels", () => {
    expect(labelItems([undefined, undefined])).toEqual([]);
  });
});

describe("selectedItem", () => {
  const items = labelItems([["A1", "B2", "C3"], ["N1"]]);
  const ids = [["a", "b", "c"], ["n"]];

  it("finds the selected train in either group", () => {
    expect(selectedItem(items, ids, "b")).toBe(1);
    expect(selectedItem(items, ids, "n")).toBe(3);
  });

  it("is -1 without a selection, for an unknown train, or one without a label", () => {
    expect(selectedItem(items, ids, null)).toBe(-1);
    expect(selectedItem(items, ids, "x")).toBe(-1);
    expect(selectedItem(labelItems([["A1", ""]]), [["a", "b"]], "b")).toBe(-1);
  });
});

describe("TrainBadges", () => {
  it("draws every labelled train, also two that stand on the same spot", () => {
    const items = labelItems([["S6", "S11", "RE1"]]);
    const badges = new TrainBadges();
    badges.frame(
      items,
      { groups: [group([7, 51, 7, 51, 7.00001, 51])], ids: [], tops: null },
      VIEW,
    );
    const props = propsOf(badges.stacked(VIEW, -1));
    for (const item of props.data) {
      expect(read(props.getBackgroundColor, item)[3]).toBe(255);
      expect(read(props.getColor, item)[3]).toBe(255);
    }
  });

  it("stands a pile up in a column over its train, shows three and names the rest on a chip", () => {
    const items = labelItems([["S1", "S2", "S3", "S4", "S5"]]);
    const badges = new TrainBadges();
    const pile = group([7, 51, 7, 51, 7, 51, 7, 51, 7, 51]);
    const project = (lon: number, lat: number) => ({ x: lon * 100, y: 900 - lat * 10 });
    const at = (now: number) => ({ project, screen: { width: 2000, height: 2000, now } });
    for (let now = 0; now <= 600; now += 16) {
      badges.frame(items, { groups: [pile], ids: [], tops: null, ...at(now) }, VIEW);
    }
    const props = propsOf(badges.stacked(VIEW, -1));
    const alphas = props.data.map((item) => read(props.getBackgroundColor, item)[3]);
    expect(alphas.filter((alpha) => alpha === 255)).toHaveLength(3);
    expect(alphas.filter((alpha) => alpha === 0)).toHaveLength(2);
    const offset = props.getPixelOffset as (item: unknown, info: { target: number[] }) => number[];
    const shown = props.data.filter((item) => (read(props.getBackgroundColor, item)[3] ?? 0) > 0);
    expect(shown.map((item) => offset(item, { target: [0, 0] })[0])).toEqual([0, 0, 0]);
    const lifts = shown
      .map((item) => -(offset(item, { target: [0, 0] })[1] as number))
      .sort((a, b) => a - b);
    const step = badgeBox(badgeTextPx(VIEW.zoom)).height + STACK_GAP_PX;
    expect((lifts[1] as number) - (lifts[0] as number)).toBeCloseTo(step, 1);
    expect((lifts[2] as number) - (lifts[1] as number)).toBeCloseTo(step, 1);
    const [chips] = badges.chipLayers(VIEW);
    const chipData = propsOf(chips as { props: unknown }).data as { text: string }[];
    expect(chipData.map((chip) => chip.text)).toEqual(["+2"]);
  });

  it("keeps every badge in every frame while two trains pass each other", () => {
    const items = labelItems([["S6", "S11"]]);
    const badges = new TrainBadges();
    for (let step = 0; step <= 40; step++) {
      const a = 7 + step * 0.0001;
      const b = 7.004 - step * 0.0001;
      badges.frame(items, { groups: [group([a, 51, b, 51.00001])], ids: [], tops: null }, VIEW);
      const props = propsOf(badges.stacked(VIEW, -1));
      const drawn = props.data.filter((item) => (read(props.getBackgroundColor, item)[3] ?? 0) > 0);
      expect(drawn).toHaveLength(2);
    }
  });

  it("fills an S-Bahn on the dark map with S-Bahn green and writes its line in white", () => {
    const items = labelItems([["S6"]]);
    const badges = new TrainBadges();
    badges.frame(items, { groups: [group([7, 51])], ids: [], tops: null }, VIEW);
    const props = propsOf(badges.stacked(VIEW, -1));
    expect(read(props.getBackgroundColor, props.data[0]).slice(0, 3)).toEqual([...SBAHN_LIGHT]);
    expect(read(props.getColor, props.data[0])).toEqual([255, 255, 255, 255]);
  });

  it("takes a hollow train's colour from its ring", () => {
    const items = labelItems([undefined, ["NJ 40490"]]);
    const badges = new TrainBadges();
    badges.frame(
      items,
      { groups: [group([]), group([7, 51], { hollow: true })], ids: [], tops: null },
      VIEW,
    );
    const props = propsOf(badges.stacked(VIEW, -1));
    expect(read(props.getBackgroundColor, props.data[0]).slice(0, 3)).toEqual([...SBAHN_LIGHT]);
  });

  it("fades with its train and gives a foreign train's lighter mark a solid badge", () => {
    const items = labelItems([["A", "B", "C"]]);
    const badges = new TrainBadges();
    const groups = [group([7, 51, 8, 51, 9, 51])];
    (groups[0] as FrameGroup).fillColors[3] = 0;
    (groups[0] as FrameGroup).fillColors[7] = 89;
    (groups[0] as FrameGroup).fillColors[11] = 178;
    badges.frame(items, { groups, ids: [], tops: null }, VIEW);
    const props = propsOf(badges.stacked(VIEW, -1));
    expect(props.data.map((item) => read(props.getBackgroundColor, item)[3])).toEqual([
      0, 128, 255,
    ]);
  });

  it("asks for new colours only when a colour changed, and for new positions in every frame", () => {
    const items = labelItems([["A", "B"]]);
    const badges = new TrainBadges();
    badges.frame(items, { groups: [group([7, 51, 8, 51])], ids: [], tops: null }, VIEW);
    const first = propsOf(badges.stacked(VIEW, -1)).updateTriggers;
    badges.frame(items, { groups: [group([7.1, 51, 8, 51])], ids: [], tops: null }, VIEW);
    const second = propsOf(badges.stacked(VIEW, -1)).updateTriggers;
    expect(second.getBackgroundColor).toEqual(first.getBackgroundColor);
    expect(second.getPosition).not.toEqual(first.getPosition);
    const red = group([7.1, 51, 8, 51], { colour: trainPalette("dark").delay?.major });
    badges.frame(items, { groups: [red], ids: [], tops: null }, VIEW);
    expect(propsOf(badges.stacked(VIEW, -1)).updateTriggers.getBackgroundColor).not.toEqual(
      first.getBackgroundColor,
    );
  });

  it("stands over the mark, and moves over the middle of the roof as the train turns into its cars", () => {
    const items = labelItems([["S6"]]);
    const ids = [["live:7"]];
    const badges = new TrainBadges();
    const top = (share: number): ReadonlyMap<number, TrainTop> =>
      new Map([[7, { lon: 7.002, lat: 51, z: 10, share }]]);
    const lift = VIEW.markPx + BADGE_GAP_PX + badgeBox(badgeTextPx(VIEW.zoom)).height / 2;
    badges.frame(items, { groups: [group([7, 51])], ids, tops: null }, VIEW);
    let props = propsOf(badges.stacked(VIEW, -1));
    expect(read(props.getPosition, props.data[0]).slice(0, 3)).toEqual([7, 51, 0]);
    expect(props.getPixelOffset).toEqual([0, -lift]);

    badges.frame(items, { groups: [group([7, 51])], ids, tops: top(0.5) }, VIEW);
    props = propsOf(badges.stacked(VIEW, -1));
    const half = read(props.getPosition, props.data[0]);
    expect(half[0]).toBeCloseTo(7.001, 6);
    expect(half[2]).toBeCloseTo((10 + BADGE_ROOF_M) / 2, 6);
    const offset = props.getPixelOffset as (item: unknown, info: { target: number[] }) => number[];
    expect(offset(props.data[0], { target: [0, 0] })[1]).toBeCloseTo(-(lift - VIEW.markPx / 2), 6);

    badges.frame(items, { groups: [group([7, 51])], ids, tops: top(1) }, VIEW);
    props = propsOf(badges.stacked(VIEW, -1));
    expect(read(props.getPosition, props.data[0]).slice(0, 3)).toEqual([
      7.002,
      51,
      10 + BADGE_ROOF_M,
    ]);
  });

  it("writes the lifts again only when a badge's lift moved", () => {
    const items = labelItems([["S6"]]);
    const ids = [["live:7"]];
    const badges = new TrainBadges();
    const tops = (share: number) => new Map([[7, { lon: 7.002, lat: 51, z: 10, share }]]);
    const trigger = () => propsOf(badges.stacked(VIEW, -1)).updateTriggers.getPixelOffset;
    badges.frame(items, { groups: [group([7, 51])], ids, tops: tops(1) }, VIEW);
    const settled = trigger();
    badges.frame(items, { groups: [group([7.001, 51])], ids, tops: tops(1) }, VIEW);
    expect(trigger()).toBe(settled);
    badges.frame(items, { groups: [group([7.001, 51])], ids, tops: tops(0.5) }, VIEW);
    expect(trigger()).not.toBe(settled);
  });

  it("stays solid while the mark gives way to the cars", () => {
    const items = labelItems([["S6"]]);
    const ids = [["live:7"]];
    const badges = new TrainBadges();
    for (const share of [0, 0.3, 0.7, 1]) {
      const train = group([7, 51], { alpha: Math.round(255 * (1 - share)) });
      const tops = new Map([[7, { lon: 7.002, lat: 51, z: 10, share }]]);
      badges.frame(items, { groups: [train], ids, tops }, VIEW);
      const props = propsOf(badges.stacked(VIEW, -1));
      expect(read(props.getBackgroundColor, props.data[0])[3], `share ${share}`).toBe(255);
    }
  });

  it("moves the selected train's badge to a layer of its own, with the selection keyline, drawn last", () => {
    const items = labelItems([["S6", "RE1"]]);
    const badges = new TrainBadges();
    badges.frame(items, { groups: [group([7, 51, 8, 51])], ids: [], tops: null }, VIEW);
    const under = propsOf(badges.stacked(VIEW, 1));
    expect(read(under.getBackgroundColor, under.data[1])[3]).toBe(0);
    expect(read(under.getBackgroundColor, under.data[0])[3]).toBe(255);
    expect(under.extensions).toBe(BADGE_STACKED);
    expect(under.beforeId, "above every label of the map").toBeUndefined();
    const [top] = badges.onTop(VIEW, 1);
    const onTop = propsOf(top as { props: unknown });
    expect(onTop.data).toEqual([items[1]]);
    expect(onTop.extensions).toBe(BADGE_ON_TOP);
    expect(onTop.parameters.depthCompare).toBe("always");
    expect(onTop.beforeId).toBeUndefined();
    expect(badges.onTop(VIEW, -1)).toEqual([]);
  });

  it("grows with the zoom", () => {
    const items = labelItems([["S6"]]);
    const badges = new TrainBadges();
    badges.frame(items, { groups: [group([7, 51])], ids: [], tops: null }, VIEW);
    const near = { ...VIEW, zoom: 17 };
    expect(propsOf(badges.stacked(near, -1)).sizeScale).toBeGreaterThan(
      propsOf(badges.stacked(VIEW, -1)).sizeScale,
    );
  });
});

describe("badgeOpacity", () => {
  it("fades the badges in over a third of a zoom above where labels start", () => {
    expect(badgeOpacity(10.5, 10.5)).toBe(0);
    expect(badgeOpacity(10.65, 10.5)).toBeCloseTo(0.5, 6);
    expect(badgeOpacity(11, 10.5)).toBe(1);
  });
});

/** The widest advance of an Overpass 800 letter in a line name (RE5, measured in Chromium), as a share of the text size. */
const MEASURED_GLYPH_SHARE = 0.65;
const STATION_VIEW: BadgeView = { zoom: 13.5, theme: "light", markPx: 10, opacity: 1 };

interface Plate {
  readonly text: string;
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

const project = (lon: number, lat: number) => ({
  x: (lon - 7) * 100_000,
  y: 1000 - (lat - 51) * 100_000,
});

/** Runs the badges until their places settled and returns the plates drawn on screen, from the layer's own props. */
function settledPlates(
  texts: string[],
  positions: number[],
  view: BadgeView = STATION_VIEW,
  reducedMotion = false,
): { plates: Plate[]; chips: Plate[]; badges: TrainBadges } {
  const items = labelItems([texts]);
  const badges = new TrainBadges();
  const pile = group(positions);
  for (let now = 0; now <= 2000; now += 16) {
    badges.frame(
      items,
      {
        groups: [pile],
        ids: [],
        tops: null,
        project,
        screen: { width: 2000, height: 2000, now },
      },
      { ...view, reducedMotion },
    );
  }
  const textPx = badgeTextPx(view.zoom);
  const box = badgeBox(textPx);
  const props = propsOf(badges.stacked(view, -1));
  const plates = props.data
    .filter((item) => (read(props.getBackgroundColor, item)[3] ?? 0) > 0)
    .map((item) => {
      const { text } = item as { text: string };
      const [lon, lat] = read(props.getPosition, item) as [number, number];
      const at = project(lon, lat);
      const [dx, dy] = offsetOf(props, item);
      const width = text.length * MEASURED_GLYPH_SHARE * textPx + 2 * box.padding[0];
      return {
        text,
        left: at.x + dx - width / 2,
        right: at.x + dx + width / 2,
        top: at.y + dy - box.height / 2,
        bottom: at.y + dy + box.height / 2,
      };
    });
  const chipLayer = badges.chipLayers(view)[0] as { props: unknown } | undefined;
  const chips = chipLayer ? chipPlates(chipLayer, view) : [];
  return { plates, chips, badges };
}

function chipPlates(layer: { props: unknown }, view: BadgeView): Plate[] {
  const props = layer.props as {
    data: { text: string }[];
    getPosition: (chip: unknown) => number[];
    getPixelOffset: (chip: unknown) => number[];
    getSize: number;
    backgroundPadding: readonly number[];
  };
  const height =
    props.getSize + (props.backgroundPadding[1] ?? 0) + (props.backgroundPadding[3] ?? 0);
  return props.data.map((chip) => {
    const [lon, lat] = props.getPosition(chip) as [number, number];
    const at = project(lon, lat);
    const [dx, dy] = props.getPixelOffset(chip) as [number, number];
    const width =
      chip.text.length * MEASURED_GLYPH_SHARE * props.getSize +
      2 * (props.backgroundPadding[0] ?? 0);
    void view;
    return {
      text: chip.text,
      left: at.x + dx - width / 2,
      right: at.x + dx + width / 2,
      top: at.y + dy - height / 2,
      bottom: at.y + dy + height / 2,
    };
  });
}

/** The largest overlap of two plates, the smaller of its width and height, pixels. */
function worstOverlap(plates: readonly Plate[]): number {
  let worst = 0;
  for (let i = 0; i < plates.length; i++) {
    for (let j = i + 1; j < plates.length; j++) {
      const a = plates[i] as Plate;
      const b = plates[j] as Plate;
      const across = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const down = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (across > 0 && down > 0) worst = Math.max(worst, Math.min(across, down));
    }
  }
  return worst;
}

const metres = (n: number) => n / 100_000;

function offsetOf(props: Props, item: unknown): [number, number] {
  const offset = props.getPixelOffset;
  const value =
    typeof offset === "function"
      ? (offset as (item: unknown, info: { target: number[] }) => number[])(item, {
          target: [0, 0],
        })
      : (offset as number[]);
  return [value[0] as number, value[1] as number];
}

describe("TrainBadges at a big station", () => {
  it("draws no layer while no train is labelled, so no empty glyph atlas reaches the GPU", () => {
    const badges = new TrainBadges();
    badges.frame([], { groups: [], ids: [], tops: null }, VIEW);
    expect(badges.layers(VIEW, -1)).toEqual([]);
    const items = labelItems([["RE8"]]);
    badges.frame(items, { groups: [group([7, 51])], ids: [], tops: null }, VIEW);
    expect(badges.layers(VIEW, -1).map((layer) => layer.id)).toEqual(["train-badges"]);
  });

  it("fans five badges at one point at zoom 13.5 out so no two overlap by more than 2 px, and counts the rest", () => {
    const texts = ["ICE 63", "RE8", "RB48", "S11", "RE1"];
    const { plates, chips } = settledPlates(
      texts,
      texts.flatMap(() => [7, 51]),
    );
    expect(plates).toHaveLength(STACK_SHOWN);
    expect(worstOverlap(plates)).toBeLessThanOrEqual(2);
    expect(chips.map((chip) => chip.text)).toEqual([`+${texts.length - STACK_SHOWN}`]);
    expect(worstOverlap([...plates, ...chips])).toBeLessThanOrEqual(2);
  });

  it("keeps an ICE badge whole when a badge beside it covers part of it", () => {
    const { plates } = settledPlates(
      ["ICE 63", "RE8", "RB48"],
      [7, 51, 7 + metres(14), 51 - metres(6), 7 - metres(4), 51 - metres(12)],
    );
    expect(plates.map((plate) => plate.text).sort()).toEqual(["ICE 63", "RB48", "RE8"]);
    expect(worstOverlap(plates)).toBeLessThanOrEqual(2);
  });

  it("leaves badges that do not touch where they are", () => {
    const { plates } = settledPlates(["RE6", "RE12"], [7, 51, 7 + metres(300), 51]);
    const lift = STATION_VIEW.markPx + BADGE_GAP_PX + badgeBox(badgeTextPx(13.5)).height / 2;
    for (const plate of plates) expect((plate.top + plate.bottom) / 2).toBeCloseTo(1000 - lift, 5);
  });

  it("slides a badge to its new place instead of jumping, and cuts under reduced motion", () => {
    const items = labelItems([["RE8", "S11"]]);
    const run = (reducedMotion: boolean) => {
      const badges = new TrainBadges();
      const lifts: number[] = [];
      for (let now = 0; now <= 800; now += 16) {
        const apart = now < 200 ? metres(300) : 0;
        badges.frame(
          items,
          {
            groups: [group([7, 51, 7 + apart, 51])],
            ids: [],
            tops: null,
            project,
            screen: { width: 2000, height: 2000, now },
          },
          { ...STATION_VIEW, reducedMotion },
        );
        const props = propsOf(badges.stacked(STATION_VIEW, -1));
        lifts.push(Math.min(...props.data.map((item) => offsetOf(props, item)[1])));
      }
      return lifts;
    };
    const steps = (lifts: number[]) =>
      lifts.slice(1).map((lift, i) => Math.abs(lift - (lifts[i] as number)));
    const smooth = run(false);
    const cut = run(true);
    expect(smooth.at(-1)).toBeCloseTo(cut.at(-1) as number, 1);
    const travel = Math.abs((smooth.at(-1) as number) - (smooth[0] as number));
    expect(travel).toBeGreaterThan(10);
    expect(Math.max(...steps(smooth))).toBeLessThan(travel / 3);
    expect(Math.max(...steps(cut))).toBeCloseTo(travel, 1);
  });

  it("lets a click on a badge pick its own train and on a chip the place of its pile", () => {
    const texts = ["ICE 63", "RE8", "RB48", "S11", "RE1"];
    const { badges } = settledPlates(
      texts,
      texts.flatMap(() => [7, 51]),
    );
    const layers = badges.layers(STATION_VIEW, -1);
    for (const layer of layers) expect((layer.props as { pickable?: boolean }).pickable).toBe(true);
    const stacked = propsOf(badges.stacked(STATION_VIEW, -1));
    const third = stacked.data[2];
    expect(badges.picked("train-badges", third)).toEqual({ kind: "train", group: 0, index: 2 });
    const chips = (badges.chipLayers(STATION_VIEW)[0] as { props: { data: unknown[] } }).props.data;
    expect(badges.picked("train-badge-more", chips[0])).toEqual({ kind: "chip", lon: 7, lat: 51 });
    expect(badges.picked("trains-day", third)).toBeNull();
  });

  it("keeps the selected train's badge in the place over it, also in a full pile", () => {
    const texts = ["ICE 63", "RE8", "RB48", "S11", "RE1"];
    const items = labelItems([texts]);
    const badges = new TrainBadges();
    const pile = group(texts.flatMap(() => [7, 51]));
    for (const [round, selected] of [4, 0, 3].entries()) {
      for (let now = round * 1000; now < (round + 1) * 1000; now += 16) {
        badges.frame(
          items,
          {
            groups: [pile],
            ids: [],
            tops: null,
            project,
            screen: { width: 2000, height: 2000, now },
            selected,
          },
          STATION_VIEW,
        );
      }
      const props = propsOf(badges.stacked(STATION_VIEW, -1));
      const item = props.data[selected];
      expect(read(props.getBackgroundColor, item)[3]).toBe(255);
      const lift = STATION_VIEW.markPx + BADGE_GAP_PX + badgeBox(badgeTextPx(13.5)).height / 2;
      expect(offsetOf(props, item)[1]).toBeCloseTo(-lift, 1);
    }
  });

  it("keeps a hidden badge's place while it is hidden", () => {
    const items = labelItems([["RE8", "S11"]]);
    const badges = new TrainBadges();
    const lifts: number[] = [];
    for (let now = 0; now <= 2400; now += 16) {
      const hidden = now > 800 && now < 1600;
      const pile = group([7, 51, 7, 51]);
      if (hidden) pile.fillColors[7] = 0;
      badges.frame(
        items,
        {
          groups: [pile],
          ids: [],
          tops: null,
          project,
          screen: { width: 2000, height: 2000, now },
        },
        STATION_VIEW,
      );
      const props = propsOf(badges.stacked(STATION_VIEW, -1));
      lifts.push(offsetOf(props, props.data[1])[1]);
    }
    const settled = lifts[48] as number;
    expect(Math.abs(settled - (lifts[0] as number))).toBeGreaterThan(10);
    for (const lift of lifts.slice(48)) expect(lift).toBeCloseTo(settled, 1);
  });

  it("keeps places, slides and chips when the same trains arrive in a new list", () => {
    const texts = ["ICE 63", "RE8", "RB48", "S11", "RE1"];
    const ids = [texts.map((_, i) => `live:${i + 1}`)];
    const badges = new TrainBadges();
    const pile = group(texts.flatMap(() => [7, 51]));
    let now = 0;
    const frame = (items: ReturnType<typeof labelItems>, step: number) => {
      now += step;
      badges.frame(
        items,
        { groups: [pile], ids, tops: null, project, screen: { width: 2000, height: 2000, now } },
        STATION_VIEW,
      );
    };
    const first = labelItems([texts]);
    for (let k = 0; k < 80; k++) frame(first, 16);
    const look = () => {
      const props = propsOf(badges.stacked(STATION_VIEW, -1));
      return props.data.map((item) => [
        read(props.getBackgroundColor, item)[3],
        Math.round(offsetOf(props, item)[1]),
      ]);
    };
    const settled = look();
    const chips = badges.chipLayers(STATION_VIEW).length;
    expect(chips).toBe(1);
    frame(labelItems([texts]), 16);
    expect(look()).toEqual(settled);
    expect(badges.chipLayers(STATION_VIEW)).toHaveLength(chips);
  });

  it("takes no click on a badge that waits behind a chip", () => {
    const texts = ["ICE 63", "RE8", "RB48", "S11", "RE1"];
    const { badges } = settledPlates(
      texts,
      texts.flatMap(() => [7, 51]),
    );
    const props = propsOf(badges.stacked(STATION_VIEW, -1));
    const hidden = props.data.filter((item) => read(props.getBackgroundColor, item)[3] === 0);
    expect(hidden.length).toBeGreaterThan(0);
    for (const item of hidden) expect(badges.picked("train-badges", item)).toBeNull();
  });

  it("keeps the drawn plate off a box it is told to leave clear, on screen where the badge stands", () => {
    const items = labelItems([["S12"]]);
    const badges = new TrainBadges();
    const lift = STATION_VIEW.markPx + BADGE_GAP_PX + badgeBox(badgeTextPx(13.5)).height / 2;
    const name = { left: -10, right: 100, top: 1000 - lift - 8, bottom: 1000 - lift + 8 };
    for (let now = 0; now <= 1200; now += 16) {
      badges.frame(
        items,
        {
          groups: [group([7, 51])],
          ids: [],
          tops: null,
          project,
          screen: { width: 2000, height: 2000, now },
          obstacles: () => [name],
        },
        STATION_VIEW,
      );
    }
    const props = propsOf(badges.stacked(STATION_VIEW, -1));
    const y = 1000 + offsetOf(props, props.data[0])[1];
    const half = badgeBox(badgeTextPx(13.5)).height / 2;
    expect(y + half).toBeLessThanOrEqual(name.top + STACK_TOUCH_PX);
  });
});
