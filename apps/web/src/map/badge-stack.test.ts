import { describe, expect, it } from "vitest";
import {
  BadgeStacker,
  badgeWidth,
  CHIP_SHARE,
  type PlacedBadge,
  placeRise,
  STACK_SHOWN,
  STACK_TOUCH_PX,
  type Stacking,
  stackBadges,
} from "./badge-stack.ts";

const at = (n: number, x: number, y: number, letters = 3) => ({ n, x, y, letters });

describe("stackBadges", () => {
  it("leaves badges apart as they are", () => {
    const { rank, chips } = stackBadges([at(0, 100, 100), at(1, 300, 100)], 12, 5, 18);
    expect([...rank.values()]).toEqual([0, 0]);
    expect(chips).toEqual([]);
  });

  it("puts the lowest badge of a pile in front and the others behind it in order", () => {
    const { rank } = stackBadges([at(0, 100, 100), at(1, 101, 103), at(2, 99, 98)], 12, 5, 18);
    expect(rank.get(1)).toBe(0);
    expect(rank.get(0)).toBe(1);
    expect(rank.get(2)).toBe(2);
  });

  it("shows two passing trains both, whatever their distance", () => {
    for (const dx of [0, 3, 10, 20, 40]) {
      const { rank, chips } = stackBadges([at(0, 100, 100), at(1, 100 + dx, 100)], 12, 5, 18);
      expect([...rank.values()].every((place) => place >= 0)).toBe(true);
      expect(chips).toEqual([]);
    }
  });

  it("buries what a pile holds beyond its first badges and names them on a chip", () => {
    const pile = Array.from({ length: 6 }, (_, n) => at(n, 200, 200 - n * 0.5));
    const { rank, chips } = stackBadges(pile, 12, 5, 18);
    expect([...rank.values()].filter((place) => place >= 0)).toHaveLength(STACK_SHOWN);
    expect([...rank.values()].filter((place) => place < 0)).toHaveLength(6 - STACK_SHOWN);
    expect(chips.map(({ n, more }) => ({ n, more }))).toEqual([{ n: 0, more: 6 - STACK_SHOWN }]);
  });

  it("gives the same answer for the same badges in any order", () => {
    const pile = [at(0, 50, 60), at(1, 52, 61), at(2, 51, 59), at(3, 49, 60), at(4, 300, 60)];
    const a = stackBadges(pile, 12, 5, 18);
    const b = stackBadges([...pile].reverse(), 12, 5, 18);
    expect([...b.rank.entries()].sort()).toEqual([...a.rank.entries()].sort());
    expect(b.chips).toEqual(a.chips);
  });

  it("stands badges that cover each other in a column over their trains, each place a badge and a gap higher", () => {
    const { rank } = stackBadges([at(0, 100, 100), at(1, 108, 102), at(2, 96, 99)], 12, 5, 18);
    expect([...rank.entries()].sort()).toEqual([
      [0, 1],
      [1, 0],
      [2, 2],
    ]);
    expect(placeRise(2, 18) - placeRise(1, 18)).toBe(placeRise(1, 18));
  });

  it("keeps a badge over its own train when the place there is free", () => {
    const left = at(0, 100, 100, 6);
    const right = at(1, 100 + badgeWidth(6, 12, 5) / 2 + badgeWidth(3, 12, 5) / 2 + 1, 100);
    const { rank } = stackBadges([left, right], 12, 5, 18);
    expect([...rank.values()]).toEqual([0, 0]);
  });

  it("puts the chip on the left when a badge holds the right", () => {
    const pile = Array.from({ length: 4 }, (_, n) => at(n, 200, 200));
    const width = badgeWidth(3, 12, 5);
    const neighbour = at(9, 200 + width, 200 - STACK_TOUCH_PX);
    const { chips } = stackBadges([...pile, neighbour], 12, 5, 18);
    expect(chips).toHaveLength(1);
    expect((chips[0] as { dx: number }).dx).toBeLessThan(0);
  });
});

/** A seeded spread of badges: `count` three-letter badges over a `width` by `height` view. */
function layout(count: number, width: number, height: number, seed = 1): PlacedBadge[] {
  let state = seed;
  const next = () => {
    state = (state * 16807) % 2147483647;
    return state / 2147483647;
  };
  return Array.from({ length: count }, (_, n) => ({
    n,
    x: next() * width,
    y: next() * height,
    letters: 3,
  }));
}

function jittered(badges: readonly PlacedBadge[], seed: number): PlacedBadge[] {
  let state = seed;
  const next = () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647 - 0.5;
  };
  return badges.map((badge) => ({ ...badge, x: badge.x + 2 * next(), y: badge.y + 2 * next() }));
}

const TEXT = 13;
const SIDE = 5;
const HEIGHT = 20;

function plates(badges: readonly PlacedBadge[], stacking: Stacking) {
  const byN = new Map(badges.map((badge) => [badge.n, badge]));
  const shown = [...stacking.rank].flatMap(([n, place]) => {
    const badge = byN.get(n) as PlacedBadge;
    if (place < 0) return [];
    const half = badgeWidth(badge.letters, TEXT, SIDE) / 2;
    const y = badge.y - placeRise(place, HEIGHT);
    return [
      {
        left: badge.x - half,
        right: badge.x + half,
        top: y - HEIGHT / 2,
        bottom: y + HEIGHT / 2,
        middle: { x: badge.x, y },
      },
    ];
  });
  return shown;
}

const coverOf = (
  a: { left: number; right: number; top: number; bottom: number },
  b: { left: number; right: number; top: number; bottom: number },
) => {
  const across = Math.min(a.right, b.right) - Math.max(a.left, b.left);
  const down = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
  return across > 0 && down > 0 ? Math.min(across, down) : 0;
};

describe("BadgeStacker over time", () => {
  for (const [label, count, width, height] of [
    ["300 over a desktop view", 300, 1400, 900],
    ["a hub of 600", 600, 300, 200],
    ["3,000 over a desktop view", 3000, 1400, 900],
  ] as const) {
    it(`changes no place while ${label} jitter by a pixel over many stackings`, () => {
      const base = layout(count, width, height);
      const stacker = new BadgeStacker();
      const first = stacker.stack(base, TEXT, SIDE, HEIGHT);
      let last = first.rank;
      let changed = 0;
      for (let round = 1; round <= 40; round++) {
        const known = last;
        const next = stacker.stack(jittered(base, round), TEXT, SIDE, HEIGHT, {
          previous: (n) => known.get(n),
        });
        for (const [n, place] of next.rank) if (known.get(n) !== place) changed++;
        last = next.rank;
      }
      expect(changed).toBe(0);
    });
  }

  it("places 3,000 badges in less time than the stacking it replaced (30.9 ms)", () => {
    const base = layout(3000, 1400, 900);
    const stacker = new BadgeStacker();
    for (let round = 0; round < 3; round++) stacker.stack(base, TEXT, SIDE, HEIGHT);
    const start = performance.now();
    for (let round = 0; round < 10; round++) stacker.stack(base, TEXT, SIDE, HEIGHT);
    expect((performance.now() - start) / 10).toBeLessThan(30.9);
  });

  it("gives the selected train the place over it, also inside a full pile", () => {
    const pile = Array.from({ length: 6 }, (_, n) => at(n, 200, 200 - n * 0.5));
    const { rank } = stackBadges(pile, 12, 5, 18, { first: 5 });
    expect(rank.get(5)).toBe(0);
    const before = stackBadges(pile, 12, 5, 18);
    const { rank: kept } = stackBadges(pile, 12, 5, 18, {
      first: 4,
      previous: (n) => before.rank.get(n),
    });
    expect(kept.get(4)).toBe(0);
  });

  it("never puts a chip over a badge or another chip", () => {
    for (const [count, width, height] of [
      [600, 300, 200],
      [3000, 400, 300],
      [300, 1400, 900],
    ] as const) {
      const base = layout(count, width, height, 7);
      const stacking = stackBadges(base, TEXT, SIDE, HEIGHT);
      const shown = plates(base, stacking);
      const holders = new Map(
        shown.map((plate, i) => [[...stacking.rank].filter(([, p]) => p >= 0)[i]?.[0], plate]),
      );
      const chipHeight = HEIGHT * CHIP_SHARE;
      const chips = stacking.chips.map((chip) => {
        const holder = holders.get(chip.n) as { middle: { x: number; y: number } };
        const half =
          badgeWidth(String(chip.more).length + 1, TEXT * CHIP_SHARE, SIDE * CHIP_SHARE) / 2;
        const x = holder.middle.x + chip.dx;
        const y = holder.middle.y + chip.dy;
        return {
          left: x - half,
          right: x + half,
          top: y - chipHeight / 2,
          bottom: y + chipHeight / 2,
        };
      });
      expect(chips.length).toBeGreaterThan(0);
      for (const [i, chip] of chips.entries()) {
        for (const plate of shown) expect(coverOf(chip, plate)).toBeLessThanOrEqual(STACK_TOUCH_PX);
        for (const other of chips.slice(i + 1))
          expect(coverOf(chip, other)).toBeLessThanOrEqual(STACK_TOUCH_PX);
      }
    }
  });
});

describe("the +N chip", () => {
  const chipBoxes = (badges: readonly PlacedBadge[], stacking: Stacking) => {
    const shown = plates(badges, stacking);
    const placed = [...stacking.rank].filter(([, place]) => place >= 0).map(([n]) => n);
    const holders = new Map(shown.map((plate, i) => [placed[i], plate]));
    const chipHeight = HEIGHT * CHIP_SHARE;
    return {
      shown,
      chips: stacking.chips.map((chip) => {
        const holder = holders.get(chip.n) as { middle: { x: number; y: number } };
        const half =
          badgeWidth(String(chip.more).length + 1, TEXT * CHIP_SHARE, SIDE * CHIP_SHARE) / 2;
        const x = holder.middle.x + chip.dx;
        const y = holder.middle.y + chip.dy;
        return {
          left: x - half,
          right: x + half,
          top: y - chipHeight / 2,
          bottom: y + chipHeight / 2,
        };
      }),
    };
  };
  type Box = { left: number; right: number; top: number; bottom: number };
  const besideOrOn = (chip: Box, plate: Box) => {
    const across = Math.min(chip.right, plate.right) - Math.max(chip.left, plate.left);
    const down = Math.min(chip.bottom, plate.bottom) - Math.max(chip.top, plate.top);
    const sideGap = Math.max(plate.left - chip.right, chip.left - plate.right);
    const topGap = plate.top - chip.bottom;
    const beside =
      down >= (chip.bottom - chip.top) / 2 && sideGap >= -STACK_TOUCH_PX && sideGap <= 3;
    const on = across > 0 && topGap >= -STACK_TOUCH_PX && topGap <= 3;
    return beside || on;
  };

  it("always touches a plate, beside it or on top of the column, never stands apart", () => {
    for (const [count, width, height, seed] of [
      [600, 300, 200, 7],
      [3000, 400, 300, 7],
      [300, 1400, 900, 7],
      [900, 500, 400, 3],
    ] as const) {
      const base = layout(count, width, height, seed);
      const { shown, chips } = chipBoxes(base, stackBadges(base, TEXT, SIDE, HEIGHT));
      expect(chips.length).toBeGreaterThan(0);
      for (const chip of chips) expect(shown.some((plate) => besideOrOn(chip, plate))).toBe(true);
    }
  });

  it("gives up rather than float when nothing beside its column is free", () => {
    const pile = Array.from({ length: 4 }, (_, n) => at(n, 200, 200));
    const half = badgeWidth(3, TEXT, SIDE) / 2;
    const walls = [
      { left: 200 + half, right: 260, top: 100, bottom: 230 },
      { left: 140, right: 200 - half, top: 100, bottom: 230 },
      { left: 140, right: 260, top: 100, bottom: 200 - placeRise(2, HEIGHT) - HEIGHT / 2 },
    ];
    const { rank, chips } = stackBadges(pile, TEXT, SIDE, HEIGHT, { obstacles: walls });
    expect([...rank.values()].filter((place) => place < 0)).toHaveLength(1);
    expect(chips).toEqual([]);
  });

  it("sits against the plate as wide as its text is drawn, not as wide as the widest letters", () => {
    const share = (text: string) => 0.5 * text.length;
    const pile = Array.from({ length: 4 }, (_, n) => ({
      n,
      x: 200,
      y: 200,
      letters: 6,
      text: `ICE 8${n}`,
    }));
    const { chips } = stackBadges(pile, TEXT, SIDE, HEIGHT, { textShare: share });
    const plateHalf = (0.5 * 6 * TEXT) / 2 + SIDE;
    const chipHalf = (0.5 * 2 * TEXT * CHIP_SHARE) / 2 + SIDE * CHIP_SHARE;
    expect(chips).toHaveLength(1);
    expect(chips[0]?.dx).toBeCloseTo(plateHalf + 2 + chipHalf, 5);
    expect(chips[0]?.dy).toBe(0);
  });
});

describe("BadgeStacker at a station", () => {
  it("draws one sign for twins (one text at one spot) and counts the other on no chip, the selected one first", () => {
    const twins = [
      { n: 0, x: 200, y: 200, letters: 6, text: "ICE 10" },
      { n: 1, x: 201, y: 200, letters: 6, text: "ICE 10" },
      { n: 2, x: 200, y: 200, letters: 3, text: "RE1" },
    ];
    const plain = stackBadges(twins, 12, 5, 18);
    expect(plain.rank.get(1)).toBe(-1);
    expect(plain.rank.get(0)).toBeGreaterThanOrEqual(0);
    const keyed = stackBadges(
      twins.map((badge) => ({ ...badge, key: 100 + badge.n })),
      12,
      5,
      18,
    );
    expect(keyed.rank.get(0)).toBe(-1);
    expect(keyed.rank.get(1)).toBeGreaterThanOrEqual(0);
    expect(plain.chips).toEqual([]);
    const selected = stackBadges(twins, 12, 5, 18, { first: 1 });
    expect(selected.rank.get(1)).toBe(0);
    expect(selected.rank.get(0)).toBe(-1);
  });

  it("names the badges waiting behind one column on one chip", () => {
    const column = [
      ...Array.from({ length: 4 }, (_, n) => at(n, 200, 200)),
      ...Array.from({ length: 4 }, (_, n) => at(10 + n, 202, 200 - 19.5)),
    ];
    const { rank, chips } = stackBadges(column, 12, 5, 18);
    const waiting = [...rank.values()].filter((place) => place < 0).length;
    expect(waiting).toBeGreaterThan(1);
    expect(chips).toHaveLength(1);
    expect((chips[0] as { more: number }).more).toBe(waiting);
  });

  it("keeps badges off the boxes it is told to leave clear, such as a station's name", () => {
    const name = { left: 180, right: 320, top: 165, bottom: 195 };
    const { rank } = stackBadges([at(0, 200, 190), at(1, 260, 190)], 12, 5, 18, {
      obstacles: [name],
    });
    for (const [n, place] of rank) {
      const badge = n === 0 ? 200 : 260;
      const y = 190 - placeRise(place, 18);
      const plate = { left: badge - 15, right: badge + 15, top: y - 9, bottom: y + 9 };
      expect(place).toBeGreaterThanOrEqual(0);
      expect(coverOf(plate, name)).toBeLessThanOrEqual(STACK_TOUCH_PX);
    }
  });

  it("lets a moving train give way to the trains standing in a column", () => {
    const standing = [at(0, 200, 200), at(1, 200, 180.5), at(2, 200, 161)];
    const stacker = new BadgeStacker();
    const first = stacker.stack(standing, 12, 5, 18);
    const known = first.rank;
    const passing = { n: 9, x: 200, y: 201, letters: 3 };
    const next = stacker.stack([...standing, passing], 12, 5, 18, {
      previous: (n) => (n === 9 ? 0 : known.get(n)),
      movedPx: (n) => (n === 9 ? 12 : 0),
    });
    for (const badge of standing) expect(next.rank.get(badge.n)).toBe(known.get(badge.n));
  });
});
