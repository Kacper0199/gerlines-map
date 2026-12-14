import type { Layer } from "@deck.gl/core";
import { TextLayer } from "@deck.gl/layers";
import type { TrainTop } from "../cars/car-layers.ts";
import { liveKeyOf } from "../live/train-ids.ts";
import { type FrameGroup, POSITION_STRIDE, type Rgb } from "../motion/frame.ts";
import { colorValue, hexToRgb, type ThemeName } from "../theme/tokens.ts";
import {
  BADGE_GAP_PX,
  BADGE_KEYLINE,
  BADGE_KEYLINE_PX,
  BADGE_RIM,
  BADGE_ROOF_M,
  BADGE_SELECTED_KEYLINE_PX,
  badgeBox,
  badgeFill,
  badgeInk,
  badgeRgb,
  badgeTextPx,
} from "./badge-look.ts";
import { textShareMeter } from "./badge-measure.ts";
import { BADGE_ON_TOP, BADGE_STACKED } from "./badge-shape.ts";
import {
  BadgeStacker,
  CHIP_SHARE,
  type PlacedBadge,
  placeRise,
  type ScreenBox,
} from "./badge-stack.ts";
import { easeOutDesign } from "./easing.ts";

const FONT_PX = 12;
export const BADGE_FONT = "Overpass, system-ui, sans-serif";
export const BADGE_FONT_WEIGHT = 800;
/**
 * A train fading in or out draws its badge at its own opacity; a foreign train's lighter mark still gets a solid badge, and so
 * does a train whose mark gives way to its cars.
 */
const SOLID_FROM_ALPHA = 178;
/** How often the badges that cover each other are stacked again, milliseconds. */
const RESTACK_MS = 250;
/** A badge that changes its place in a column slides there in this long, with the design curve; a cut under reduced motion. */
export const BADGE_SLIDE_MS = 200;
/** The place of a badge not stacked yet, or not since it left the view: it has no place to keep. */
const UNPLACED = 127;
/** A badge's lift is written again only when it moved by more than this, so a settled view uploads no offsets. */
const OFFSET_STEP_PX = 0.01;
/** Zooms over which the badges fade in above the zoom where labels start. */
const FADE_IN_ZOOMS = 0.3;

/** One labelled train: where its position sits in the frame groups and what to write. Built once per id list. */
export interface LabelItem {
  /** Its place in the list, which every per-train array of the badges follows. */
  readonly n: number;
  readonly group: number;
  readonly index: number;
  readonly text: string;
}

export function labelItems(labels: readonly (readonly string[] | undefined)[]): LabelItem[] {
  const items: LabelItem[] = [];
  labels.forEach((texts, group) => {
    texts?.forEach((text, index) => {
      if (text) items.push({ n: items.length, group, index, text });
    });
  });
  return items;
}

/** The list position of the selected train's badge, or -1. `ids` holds the train ids of each frame group in frame order. */
export function selectedItem(
  items: readonly LabelItem[],
  ids: readonly (readonly string[] | undefined)[],
  selectedId: string | null,
): number {
  if (selectedId === null) return -1;
  const group = ids.findIndex((list) => list?.includes(selectedId));
  if (group < 0) return -1;
  const index = (ids[group] as readonly string[]).indexOf(selectedId);
  return items.find((item) => item.group === group && item.index === index)?.n ?? -1;
}

export interface BadgeFrame {
  readonly groups: readonly FrameGroup[];
  readonly ids: readonly (readonly string[] | undefined)[];
  /** Trains drawn as cars by key, from `trainTops`; null when none is. */
  readonly tops: ReadonlyMap<number, TrainTop> | null;
  /** Where a place lands on screen, for stacking the badges that cover each other; without it nothing stacks. */
  readonly project?: (lon: number, lat: number) => { readonly x: number; readonly y: number };
  /** The size of the view in pixels and the time now in milliseconds, for the same. */
  readonly screen?: { readonly width: number; readonly height: number; readonly now: number };
  /** The list place of the selected or followed train, whose badge always holds the place over it; -1 or absent for none. */
  readonly selected?: number;
  /** Boxes on screen no badge may cover, such as the names of the main stations; asked for only when the badges are stacked. */
  readonly obstacles?: () => readonly ScreenBox[];
}

/** What a click on a badge layer met: a badge's own train, by its frame group and index, or a chip and the place it names. */
export type BadgePick =
  | { readonly kind: "train"; readonly group: number; readonly index: number }
  | { readonly kind: "chip"; readonly lon: number; readonly lat: number }
  | null;

const BADGE_LAYER_IDS = new Set(["train-badges", "train-badge-selected"]);
const CHIP_LAYER_ID = "train-badge-more";

export interface BadgeView {
  readonly zoom: number;
  readonly theme: ThemeName;
  /** How far above a train's position its mark reaches on screen, pixels. */
  readonly markPx: number;
  /** Opacity of every badge: they fade in just above the zoom where labels start. */
  readonly opacity: number;
  /** A badge moving to another place in its column cuts there instead of sliding. */
  readonly reducedMotion?: boolean;
}

export function badgeOpacity(zoom: number, from: number): number {
  return Math.max(0, Math.min(1, (zoom - from) / FADE_IN_ZOOMS));
}

export interface DrawnBadge {
  readonly id: string;
  readonly text: string;
  readonly lon: number;
  readonly lat: number;
  readonly z: number;
  /** Pixels from the anchor up to the badge's middle, before the tilt's share of its size. */
  readonly liftPx: number;
  /** Pixels from the anchor to the right of the badge's middle. */
  readonly asidePx: number;
  /** Its place in its column, 0 over its train; -1 behind a chip, 127 not placed yet. */
  readonly place: number;
  readonly fill: number[];
  readonly ink: number[];
}

export interface BadgeChip {
  /** The badge the chip sits beside. */
  readonly n: number;
  readonly text: string;
  /** The chip's middle from that badge's middle, pixels. */
  readonly dx: number;
  readonly dy: number;
}

/** A badge's opacity: its mark's, solid for a foreign train's lighter mark, and solid as the mark gives way to the cars. */
function badgeAlpha(markAlpha: number, markShare: number): number {
  return Math.min(
    255,
    Math.round((markAlpha * 255) / SOLID_FROM_ALPHA) + Math.round(255 * (1 - markShare)),
  );
}

interface BadgeColours {
  readonly fill: Rgb;
  readonly ink: Rgb;
}

const same = (a: Uint8Array, b: Uint8Array): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};

/**
 * The badges of the labelled trains: a plate in the sign tone of the train's colour with its line in white or near black, a
 * dark rim and a light keyline, over the train's mark or over the roof of its cars. Every train keeps its badge; where badges
 * overlap they stack, the lowest on screen in front (`badge-shape.ts`), so two passing trains both keep theirs.
 */
export class TrainBadges {
  private items: LabelItem[] = [];
  private keys = new Int32Array(0);
  private keysFor: { items: LabelItem[]; ids: readonly (readonly string[] | undefined)[] } | null =
    null;
  private places = new Float64Array(0);
  private offsets = new Float32Array(0);
  private fills = new Uint8Array(0);
  private inks = new Uint8Array(0);
  private nextFills = new Uint8Array(0);
  private nextInks = new Uint8Array(0);
  private readonly looks = new Map<number, BadgeColours>();
  private looksTheme: ThemeName | null = null;
  private colourVersion = 0;
  private tick = 0;
  private offsetVersion = 0;
  private lifted = false;
  private rank = new Int8Array(0);
  private riseFrom = new Float32Array(0);
  private riseTo = new Float32Array(0);
  private riseSince = new Float64Array(0);
  private shares = new Float32Array(0);
  private stackedX = new Float32Array(0);
  private stackedY = new Float32Array(0);
  private chips: BadgeChip[] = [];
  private stackedAt = Number.NEGATIVE_INFINITY;
  private readonly stacker = new BadgeStacker();
  private textShare: ((text: string) => number) | null | undefined;

  /** Reads the frame into the per-train arrays; the arrays of colours change only when a colour does. */
  frame(items: LabelItem[], frame: BadgeFrame, view: BadgeView): void {
    this.tick += 1;
    if (items !== this.items) this.adopt(items, frame.ids);
    this.readKeys(frame.ids);
    const box = badgeBox(badgeTextPx(view.zoom));
    const [fills, inks] = this.scratch();
    this.placeAll(items, frame);
    this.restack(items, frame, view);
    let risen = false;
    let offsetsMoved = false;
    for (const item of items) {
      const group = frame.groups[item.group];
      const n = item.n;
      if (!(group && item.index < group.count)) continue;
      const markShare = this.shares[n] as number;
      const place = this.rank[n] as number;
      const rise = this.rise(n, placeRise(place === UNPLACED ? 0 : place, box.height), frame, view);
      if (rise > OFFSET_STEP_PX) risen = true;
      if (this.lift(n, view.markPx * markShare + BADGE_GAP_PX + box.height / 2 + rise)) {
        offsetsMoved = true;
      }
      this.paint(fills, inks, n, group, item.index, markShare, view.theme);
    }
    this.lifted = frame.tops !== null || risen || this.chips.length > 0;
    if (offsetsMoved) this.offsetVersion += 1;
    if (!(same(fills, this.fills) && same(inks, this.inks))) {
      this.nextFills = this.fills;
      this.nextInks = this.inks;
      this.fills = fills;
      this.inks = inks;
      this.colourVersion += 1;
    }
  }

  /** Writes every badge's anchor before the badges are stacked, so a stacking reads this frame's places. */
  private placeAll(items: readonly LabelItem[], frame: BadgeFrame): void {
    for (const item of items) {
      const group = frame.groups[item.group];
      const n = item.n;
      if (!(group && item.index < group.count)) {
        this.places.fill(0, 3 * n, 3 * n + 3);
        continue;
      }
      this.shares[n] = this.place(n, group, item.index, frame.tops);
    }
  }

  /** Writes the badge's fill and ink in the sign tone of its train's colour, hidden while it waits behind a chip. */
  private paint(
    fills: Uint8Array,
    inks: Uint8Array,
    n: number,
    group: FrameGroup,
    index: number,
    markShare: number,
    theme: ThemeName,
  ): void {
    const colours = group.hollow ? group.lineColors : group.fillColors;
    const c = 4 * index;
    const look = this.lookOf(
      ((colours[c] as number) << 16) |
        ((colours[c + 1] as number) << 8) |
        (colours[c + 2] as number),
      theme,
    );
    const shown =
      (this.rank[n] as number) < 0 ? 0 : badgeAlpha(group.fillColors[c + 3] as number, markShare);
    fills[4 * n] = look.fill[0];
    fills[4 * n + 1] = look.fill[1];
    fills[4 * n + 2] = look.fill[2];
    fills[4 * n + 3] = shown;
    inks[4 * n] = look.ink[0];
    inks[4 * n + 1] = look.ink[1];
    inks[4 * n + 2] = look.ink[2];
    inks[4 * n + 3] = shown;
  }

  /** The emptied pair of colour arrays the frame writes into; they swap with the drawn ones when a colour changed. */
  private scratch(): [Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>] {
    if (this.nextFills.length !== this.fills.length) {
      this.nextFills = new Uint8Array(this.fills.length);
      this.nextInks = new Uint8Array(this.inks.length);
    }
    this.nextFills.fill(0);
    this.nextInks.fill(0);
    return [this.nextFills, this.nextInks];
  }

  /**
   * Takes a new list of labelled trains. A train in both lists keeps its place, slide, offset, colours and chip, found by its
   * key: the worker sends a new list whenever any train starts, ends or changes its label, and a pile must not fall to the
   * place over its train or show what waits behind its chip until the next stacking.
   */
  private adopt(items: LabelItem[], ids: readonly (readonly string[] | undefined)[]): void {
    const before = {
      keys: this.keys,
      count: this.items.length,
      places: this.places,
      offsets: this.offsets,
      fills: this.fills,
      inks: this.inks,
      rank: this.rank,
      riseFrom: this.riseFrom,
      riseTo: this.riseTo,
      riseSince: this.riseSince,
      stackedX: this.stackedX,
      stackedY: this.stackedY,
      chips: this.chips,
    };
    const length = items.length;
    this.items = items;
    this.places = new Float64Array(3 * length);
    this.offsets = new Float32Array(2 * length);
    this.fills = new Uint8Array(4 * length);
    this.inks = new Uint8Array(4 * length);
    this.rank = new Int8Array(length).fill(UNPLACED);
    this.riseFrom = new Float32Array(length);
    this.riseTo = new Float32Array(length);
    this.riseSince = new Float64Array(length).fill(Number.NaN);
    this.shares = new Float32Array(length);
    this.stackedX = new Float32Array(length).fill(Number.NaN);
    this.stackedY = new Float32Array(length).fill(Number.NaN);
    this.colourVersion += 1;
    this.readKeys(ids);
    const was = new Map<number, number>();
    for (let n = 0; n < before.count && n < before.keys.length; n++) {
      const key = before.keys[n] as number;
      if (key >= 0) was.set(key, n);
    }
    const now = new Map<number, number>();
    for (let n = 0; n < length; n++) {
      const old = was.get(this.keys[n] as number);
      if (old === undefined) continue;
      now.set(old, n);
      this.places.set(before.places.subarray(3 * old, 3 * old + 3), 3 * n);
      this.offsets.set(before.offsets.subarray(2 * old, 2 * old + 2), 2 * n);
      this.fills.set(before.fills.subarray(4 * old, 4 * old + 4), 4 * n);
      this.inks.set(before.inks.subarray(4 * old, 4 * old + 4), 4 * n);
      this.rank[n] = before.rank[old] as number;
      this.riseFrom[n] = before.riseFrom[old] as number;
      this.riseTo[n] = before.riseTo[old] as number;
      this.riseSince[n] = before.riseSince[old] as number;
      this.stackedX[n] = before.stackedX[old] as number;
      this.stackedY[n] = before.stackedY[old] as number;
    }
    this.chips = before.chips.flatMap((chip) => {
      const n = now.get(chip.n);
      return n === undefined ? [] : [{ ...chip, n }];
    });
    if (now.size === 0) this.stackedAt = Number.NEGATIVE_INFINITY;
  }

  /** Writes the badge's anchor: the mark, or towards the middle of the roof by the cars' share; returns the mark's share. */
  private place(
    n: number,
    group: FrameGroup,
    index: number,
    tops: ReadonlyMap<number, TrainTop> | null,
  ): number {
    const at = POSITION_STRIDE * index;
    let lon = group.positions[at] as number;
    let lat = group.positions[at + 1] as number;
    let z = group.positions[at + 2] as number;
    const top = tops?.get(this.keys[n] as number);
    const s = top?.share ?? 0;
    if (top) {
      lon += (top.lon - lon) * s;
      lat += (top.lat - lat) * s;
      z += (top.z + BADGE_ROOF_M - z) * s;
    }
    this.places[3 * n] = lon;
    this.places[3 * n + 1] = lat;
    this.places[3 * n + 2] = z;
    return 1 - s;
  }

  /**
   * How far the badge stands above its place over the train, pixels: its place in the column, reached by a slide with the
   * design curve when the place changes, at once for a badge seen the first time, without a clock or under reduced motion.
   */
  private rise(n: number, target: number, frame: BadgeFrame, view: BadgeView): number {
    const now = frame.screen?.now;
    const since = this.riseSince[n] as number;
    const from = this.riseFrom[n] as number;
    const to = this.riseTo[n] as number;
    const t =
      now === undefined || Number.isNaN(since) ? 1 : Math.min(1, (now - since) / BADGE_SLIDE_MS);
    const current = t >= 1 ? to : from + (to - from) * easeOutDesign(Math.max(0, t));
    if (Math.abs(target - to) > OFFSET_STEP_PX) {
      const cut = now === undefined || Number.isNaN(since) || view.reducedMotion === true;
      this.riseFrom[n] = cut ? target : current;
      this.riseTo[n] = target;
      this.riseSince[n] = now ?? Number.NaN;
      return cut ? target : current;
    }
    if (Number.isNaN(since) && now !== undefined) this.riseSince[n] = now - BADGE_SLIDE_MS;
    return current;
  }

  /** Writes the badge's offset from its anchor; true when it moved. */
  private lift(n: number, abovePx: number): boolean {
    const lift = -abovePx;
    if (Math.abs((this.offsets[2 * n + 1] as number) - lift) <= OFFSET_STEP_PX) return false;
    this.offsets[2 * n] = 0;
    this.offsets[2 * n + 1] = lift;
    return true;
  }

  /** Stacks the badges that cover each other, a few times a second: the stacks change only as trains meet and part. */
  private restack(items: LabelItem[], frame: BadgeFrame, view: BadgeView): void {
    const { project, screen } = frame;
    if (!(project && screen) || screen.now - this.stackedAt < RESTACK_MS) return;
    this.stackedAt = screen.now;
    const textPx = badgeTextPx(view.zoom);
    const box = badgeBox(textPx);
    const placed: PlacedBadge[] = [];
    const margin = 2 * box.height;
    for (const item of items) {
      const n = item.n;
      if ((this.fills[4 * n + 3] as number) === 0 && (this.rank[n] as number) >= 0) continue;
      const at = project(this.places[3 * n] as number, this.places[3 * n + 1] as number);
      if (
        at.x < -margin ||
        at.y < -margin ||
        at.x > screen.width + margin ||
        at.y > screen.height + margin
      ) {
        this.rank[n] = UNPLACED;
        continue;
      }
      placed.push({
        n,
        x: at.x,
        y: at.y,
        letters: item.text.length,
        text: item.text,
        key: this.keys[n] as number,
      });
    }
    const { rank, stackedX, stackedY } = this;
    const restingLift = view.markPx + BADGE_GAP_PX + box.height / 2;
    const stacking = this.stacker.stack(placed, textPx, box.padding[0], box.height, {
      previous: (n) => (rank[n] === UNPLACED ? undefined : rank[n]),
      movedPx: (n, x, y) => Math.hypot(x - (stackedX[n] as number), y - (stackedY[n] as number)),
      obstacles: (frame.obstacles?.() ?? []).map((obstacle) => ({
        ...obstacle,
        top: obstacle.top + restingLift,
        bottom: obstacle.bottom + restingLift,
      })),
      ...(frame.selected !== undefined && frame.selected >= 0 ? { first: frame.selected } : {}),
      ...this.measured(),
    });
    for (const [n, place] of stacking.rank) this.rank[n] = place;
    for (const badge of placed) {
      this.stackedX[badge.n] = badge.x;
      this.stackedY[badge.n] = badge.y;
    }
    this.chips = stacking.chips.map((chip) => ({
      n: chip.n,
      text: `+${chip.more}`,
      dx: chip.dx,
      dy: chip.dy,
    }));
  }

  /** The drawn widths of the texts once the badge face has loaded; the stacker's estimate before. */
  private measured(): { textShare?: (text: string) => number } {
    if (this.textShare === undefined && fontLoad === "ready") {
      this.textShare = textShareMeter(BADGE_FONT, BADGE_FONT_WEIGHT);
    }
    return this.textShare ? { textShare: this.textShare } : {};
  }

  /** The train of a badge a click met, or the place of a chip; null for any other layer. */
  picked(layerId: string | undefined, object: unknown): BadgePick {
    if (!(layerId && object && typeof object === "object")) return null;
    if (BADGE_LAYER_IDS.has(layerId) && "group" in object) {
      const item = object as LabelItem;
      if (layerId !== "train-badge-selected" && (this.fills[4 * item.n + 3] ?? 0) === 0)
        return null;
      return { kind: "train", group: item.group, index: item.index };
    }
    if (layerId === CHIP_LAYER_ID && "n" in object) {
      const { n } = object as BadgeChip;
      return {
        kind: "chip",
        lon: this.places[3 * n] as number,
        lat: this.places[3 * n + 1] as number,
      };
    }
    return null;
  }

  /** Every badge but the selected one and the +N chips; nothing while no train is labelled. */
  layers(view: BadgeView, selected: number, beforeId?: string): Layer[] {
    if (this.items.length === 0) return [];
    return [this.stacked(view, selected, beforeId), ...this.chipLayers(view, beforeId)];
  }

  /** The +N chips beside the badges that hold the places of the badges waiting behind them. */
  chipLayers(view: BadgeView, beforeId?: string): Layer[] {
    if (this.chips.length === 0) return [];
    const textPx = badgeTextPx(view.zoom);
    const chipPx = textPx * CHIP_SHARE;
    const chipBox = badgeBox(chipPx);
    const { places, offsets, fills } = this;
    return [
      new TextLayer<BadgeChip>({
        id: CHIP_LAYER_ID,
        data: this.chips,
        getPosition: (chip: BadgeChip) => [
          places[3 * chip.n] as number,
          places[3 * chip.n + 1] as number,
          places[3 * chip.n + 2] as number,
        ],
        getText: (chip: BadgeChip) => chip.text,
        getSize: chipPx,
        sizeUnits: "pixels",
        getColor: [255, 255, 255, 255],
        getPixelOffset: (chip: BadgeChip) => [
          (offsets[2 * chip.n] as number) + chip.dx,
          (offsets[2 * chip.n + 1] as number) + chip.dy,
        ],
        getTextAnchor: "middle",
        getAlignmentBaseline: "center",
        fontFamily: BADGE_FONT,
        fontWeight: BADGE_FONT_WEIGHT,
        characterSet: "auto",
        fontSettings: { sdf: true },
        background: true,
        getBackgroundColor: (chip: BadgeChip) => [
          ...badgeRgb(BADGE_RIM),
          fills[4 * chip.n + 3] as number,
        ],
        getBorderColor: [...badgeRgb(BADGE_KEYLINE), 255],
        getBorderWidth: BADGE_KEYLINE_PX,
        backgroundPadding: chipBox.padding,
        backgroundBorderRadius: chipBox.height / 2,
        opacity: view.opacity,
        pickable: true,
        extensions: BADGE_STACKED,
        parameters: { depthCompare: "less-equal", depthWriteEnabled: true },
        ...(beforeId ? { beforeId } : {}),
        updateTriggers: {
          getPosition: this.tick,
          getPixelOffset: [this.offsetVersion, this.chips],
          getBackgroundColor: this.colourVersion,
        },
      } as never),
    ];
  }

  private lookOf(rgb: number, theme: ThemeName): BadgeColours {
    if (theme !== this.looksTheme) {
      this.looks.clear();
      this.looksTheme = theme;
    }
    const known = this.looks.get(rgb);
    if (known) return known;
    const fill = badgeFill([(rgb >> 16) & 255, (rgb >> 8) & 255, rgb & 255], theme);
    const look = { fill, ink: badgeInk(fill) };
    this.looks.set(rgb, look);
    return look;
  }

  private readKeys(ids: readonly (readonly string[] | undefined)[]): void {
    const known = this.keysFor;
    if (known && known.items === this.items && known.ids.every((list, g) => list === ids[g])) {
      return;
    }
    this.keysFor = { items: this.items, ids: [...ids] };
    this.keys = new Int32Array(this.items.length);
    for (const item of this.items) {
      this.keys[item.n] = liveKeyOf(ids[item.group]?.[item.index] ?? null) ?? -1;
    }
  }

  /** Development probe: every badge drawn in the last frame, with its anchor, lift on screen and colours. */
  drawn(ids: readonly (readonly string[] | undefined)[]): DrawnBadge[] {
    return this.items.flatMap((item) => {
      const n = item.n;
      const alpha = this.fills[4 * n + 3] as number;
      if (alpha === 0) return [];
      return [
        {
          id: ids[item.group]?.[item.index] ?? "",
          text: item.text,
          lon: this.places[3 * n] as number,
          lat: this.places[3 * n + 1] as number,
          z: this.places[3 * n + 2] as number,
          liftPx: -(this.offsets[2 * n + 1] as number),
          asidePx: this.offsets[2 * n] as number,
          place: this.rank[n] as number,
          fill: [...this.fills.subarray(4 * n, 4 * n + 4)],
          ink: [...this.inks.subarray(4 * n, 4 * n + 3)],
        },
      ];
    });
  }

  /**
   * The badges of every train but the selected one, above every label of the map: a street or place name never crosses a
   * badge. They draw after the whole style, so no name can, whatever its layer.
   */
  stacked(view: BadgeView, selected: number, beforeId?: string): Layer {
    return this.layer(this.items, view, selected, false, beforeId);
  }

  /** The selected train's badge with a keyline in the selection colour, above every other badge. */
  onTop(view: BadgeView, selected: number): Layer[] {
    const item = this.items[selected];
    return item ? [this.layer([item], view, -1, true)] : [];
  }

  private layer(
    data: LabelItem[],
    view: BadgeView,
    hidden: number,
    top: boolean,
    beforeId?: string,
  ): Layer {
    const textPx = badgeTextPx(view.zoom);
    const box = badgeBox(textPx);
    const { places, offsets, fills, inks } = this;
    const lifted = this.lifted;
    const keyline = top
      ? [...hexToRgb(colorValue("primary", view.theme)), 255]
      : [...hexToRgb(BADGE_KEYLINE), 255];
    const position = (item: LabelItem, { target }: { target: number[] }): number[] => {
      target[0] = places[3 * item.n] as number;
      target[1] = places[3 * item.n + 1] as number;
      target[2] = places[3 * item.n + 2] as number;
      return target;
    };
    const paint =
      (colours: Uint8Array) =>
      (item: LabelItem, { target }: { target: number[] }): number[] => {
        target[0] = colours[4 * item.n] as number;
        target[1] = colours[4 * item.n + 1] as number;
        target[2] = colours[4 * item.n + 2] as number;
        target[3] = item.n === hidden ? 0 : (colours[4 * item.n + 3] as number);
        return target;
      };
    const offset = (item: LabelItem, { target }: { target: number[] }): number[] => {
      target[0] = offsets[2 * item.n] as number;
      target[1] = offsets[2 * item.n + 1] as number;
      return target;
    };
    const restingOffset = [0, -(view.markPx + BADGE_GAP_PX + box.height / 2)];
    return new TextLayer<LabelItem>({
      id: top ? "train-badge-selected" : "train-badges",
      data,
      getPosition: position,
      getText: (item: LabelItem) => item.text,
      getSize: FONT_PX,
      sizeScale: textPx / FONT_PX,
      sizeUnits: "pixels",
      getColor: paint(inks),
      getPixelOffset: lifted ? offset : restingOffset,
      getTextAnchor: "middle",
      getAlignmentBaseline: "center",
      fontFamily: BADGE_FONT,
      fontWeight: BADGE_FONT_WEIGHT,
      characterSet: "auto",
      fontSettings: { sdf: true },
      background: true,
      getBackgroundColor: paint(fills),
      getBorderColor: keyline,
      getBorderWidth: top ? BADGE_SELECTED_KEYLINE_PX : BADGE_KEYLINE_PX,
      backgroundPadding: box.padding,
      backgroundBorderRadius: box.radius,
      opacity: view.opacity,
      pickable: true,
      extensions: top ? BADGE_ON_TOP : BADGE_STACKED,
      parameters: top
        ? { depthCompare: "always", depthWriteEnabled: false }
        : { depthCompare: "less-equal", depthWriteEnabled: true },
      ...(beforeId && !top ? { beforeId } : {}),
      updateTriggers: {
        getPosition: this.tick,
        getPixelOffset: lifted ? this.offsetVersion : 0,
        getColor: [this.colourVersion, hidden],
        getBackgroundColor: [this.colourVersion, hidden],
        getText: data,
      },
    } as never);
  }
}

let fontLoad: "idle" | "loading" | "ready" = "idle";

/**
 * Whether the badge face has loaded. The text layer draws its glyph atlas once per face, so a badge drawn before the face
 * arrives would keep the fallback letters; until then no badge is drawn. `loaded` runs once when it arrives.
 */
export function badgeFontReady(loaded: () => void): boolean {
  if (fontLoad === "ready") return true;
  if (typeof document === "undefined" || !document.fonts) {
    fontLoad = "ready";
    return true;
  }
  if (fontLoad === "idle") {
    fontLoad = "loading";
    void document.fonts
      .load(`${BADGE_FONT_WEIGHT} ${FONT_PX}px Overpass`)
      .catch(() => undefined)
      .then(() => {
        fontLoad = "ready";
        loaded();
      });
  }
  return false;
}
