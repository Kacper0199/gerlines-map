/** Clear space between two badges of one column, pixels. */
export const STACK_GAP_PX = 2;
/** Places a column offers above a train: its own and the ones over it. What finds none waits behind a +N chip. */
export const STACK_SHOWN = 3;
/** How far two plates may still cover each other, pixels: a keyline's width, which reads as touching. */
export const STACK_TOUCH_PX = 2;
/**
 * Advance of an Overpass 800 letter, as a share of the text size: the widest line name measured in Chromium (RE5) is 0.647,
 * most are 0.48 to 0.54, so a plate is never wider than this says.
 */
const GLYPH_SHARE = 0.66;
/** The chip's text size as a share of the badges'. */
export const CHIP_SHARE = 0.8;
/**
 * A badge keeps the place it had until a plate covers it by more than this, pixels, and takes a place it did not have only
 * when that place is clear by `STACK_CLEAR_PX`: a train that moves a pixel or two never changes a place.
 */
export const STACK_KEEP_PX = STACK_TOUCH_PX + 4;
const STACK_CLEAR_PX = 4;
/** Plates up a column a chip may look beside for room before it gives up. */
const CHIP_REACH = 8;
/**
 * Two badges with one text this close together, pixels, are one sign: the trains of a coupled pair, or one trip in two
 * records. Only one of them is drawn (the selected one if either is), and it counts on no chip.
 */
const TWIN_PX = 3;
/** The owner of a box that is no badge: an obstacle or a chip. */
const NO_BADGE = -1;

export interface ScreenBox {
  readonly left: number;
  readonly right: number;
  readonly top: number;
  readonly bottom: number;
}

export interface PlacedBadge {
  /** The badge's place in the list of labelled trains. */
  readonly n: number;
  readonly x: number;
  readonly y: number;
  readonly letters: number;
  /** The badge's text, to find twins; a badge without one has none. */
  readonly text?: string;
  /** The train's key, which picks the twin that shows the same way whatever list the trains arrive in. */
  readonly key?: number;
}

export interface StackChip {
  /** The badge the chip sits beside: the one that holds the place of the badges it names. */
  readonly n: number;
  readonly more: number;
  /** The chip's middle from the middle of that badge, pixels. */
  readonly dx: number;
  readonly dy: number;
}

export interface StackOptions {
  /** The place each badge had in the last stacking, by its place in the list; -1 behind a chip. */
  readonly previous?: (n: number) => number | undefined;
  /** The badge that holds the place over its train whatever covers it: the selected or followed train. */
  readonly first?: number;
  /**
   * How far the badge moved on screen since the last stacking, pixels (NaN when unknown). Steady badges keep their places
   * first, so a moving train gives way and a column of trains standing at a platform does not reorder as another passes.
   */
  readonly movedPx?: (n: number, x: number, y: number) => number;
  /** Boxes no badge may cover, such as the names of the main stations. */
  readonly obstacles?: readonly ScreenBox[];
  /**
   * How wide a text is drawn, as a share of the text size; without it a badge is as wide as `GLYPH_SHARE` says for its
   * letters, which is never narrower than it is drawn but may be wider, and leaves a chip standing off its plate.
   */
  readonly textShare?: (text: string) => number;
}

export interface Stacking {
  /** Place of each listed badge in its column, 0 over its train, 1 above that; -1 for a badge waiting behind a chip. */
  readonly rank: ReadonlyMap<number, number>;
  readonly chips: readonly StackChip[];
}

const lettersShare = (text: string): number => text.length * GLYPH_SHARE;

/** Width of a badge on screen for its letter count, text size and side padding, pixels. */
export function badgeWidth(letters: number, textPx: number, sidePx: number): number {
  return letters * GLYPH_SHARE * textPx + 2 * sidePx;
}

/** How far a badge in `place` of its column stands above the one over its train, pixels. */
export function placeRise(place: number, heightPx: number): number {
  return Math.max(0, place) * (heightPx + STACK_GAP_PX);
}

/** A box per placed plate or chip in flat arrays and a uniform grid over them, reused from one stacking to the next. */
class PlateGrid {
  private edges = new Float64Array(4 * 256);
  private owners = new Int32Array(256);
  count = 0;
  private cellPx = 1;
  private readonly cells = new Map<number, number[]>();
  private readonly spare: number[][] = [];

  reset(cellPx: number): void {
    this.count = 0;
    this.cellPx = cellPx;
    for (const list of this.cells.values()) {
      list.length = 0;
      this.spare.push(list);
    }
    this.cells.clear();
  }

  private cellsOf(
    left: number,
    right: number,
    top: number,
    bottom: number,
    visit: (key: number) => boolean,
  ): boolean {
    const c = this.cellPx;
    const x0 = Math.floor(left / c);
    const x1 = Math.floor(right / c);
    const y0 = Math.floor(top / c);
    const y1 = Math.floor(bottom / c);
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) {
        if (visit((x + 32768) * 65536 + (y + 32768))) return true;
      }
    }
    return false;
  }

  add(owner: number, left: number, right: number, top: number, bottom: number): number {
    if (this.count === this.owners.length) {
      const edges = new Float64Array(this.edges.length * 2);
      edges.set(this.edges);
      this.edges = edges;
      const owners = new Int32Array(this.owners.length * 2);
      owners.set(this.owners);
      this.owners = owners;
    }
    const at = this.count++;
    this.owners[at] = owner;
    this.move(at, left, right, top, bottom);
    return at;
  }

  /** Gives box `at` new edges; the cells it left keep it listed, which only costs a cover test. */
  move(at: number, left: number, right: number, top: number, bottom: number): void {
    this.edges[4 * at] = left;
    this.edges[4 * at + 1] = right;
    this.edges[4 * at + 2] = top;
    this.edges[4 * at + 3] = bottom;
    this.cellsOf(left, right, top, bottom, (key) => {
      let list = this.cells.get(key);
      if (!list) {
        list = this.spare.pop() ?? [];
        this.cells.set(key, list);
      }
      list.push(at);
      return false;
    });
  }

  private coverOf(at: number, left: number, right: number, top: number, bottom: number): number {
    const e = this.edges;
    const across = Math.min(right, e[4 * at + 1] as number) - Math.max(left, e[4 * at] as number);
    const down = Math.min(bottom, e[4 * at + 3] as number) - Math.max(top, e[4 * at + 2] as number);
    return across > 0 && down > 0 ? Math.min(across, down) : 0;
  }

  /** Whether no box but `skip` covers this one by more than `tolerance` pixels. */
  free(
    left: number,
    right: number,
    top: number,
    bottom: number,
    tolerance: number,
    skip = -1,
  ): boolean {
    return !this.cellsOf(left, right, top, bottom, (key) => {
      const list = this.cells.get(key);
      if (!list) return false;
      for (const at of list) {
        if (at !== skip && this.coverOf(at, left, right, top, bottom) > tolerance) return true;
      }
      return false;
    });
  }

  /** The badge's plate that covers this box most, as its index, or -1; obstacles and chips do not count. */
  most(left: number, right: number, top: number, bottom: number): number {
    let best = -1;
    let bestCover = 0;
    this.cellsOf(left, right, top, bottom, (key) => {
      for (const at of this.cells.get(key) ?? []) {
        if ((this.owners[at] as number) < 0) continue;
        const cover = this.coverOf(at, left, right, top, bottom);
        if (cover > bestCover) {
          bestCover = cover;
          best = at;
        }
      }
      return false;
    });
    return best;
  }

  owner(at: number): number {
    return this.owners[at] as number;
  }

  middle(at: number): { x: number; y: number; halfWidth: number; top: number } {
    const e = this.edges;
    const left = e[4 * at] as number;
    const right = e[4 * at + 1] as number;
    return {
      x: (left + right) / 2,
      y: ((e[4 * at + 2] as number) + (e[4 * at + 3] as number)) / 2,
      halfWidth: (right - left) / 2,
      top: e[4 * at + 2] as number,
    };
  }
}

interface Geometry {
  readonly textPx: number;
  readonly sidePx: number;
  readonly textShare: (text: string) => number;
  readonly heightPx: number;
}

/**
 * Places the badges so none covers another, and keeps each where it was, in three rounds. First every badge that had a place
 * keeps it unless a plate kept before covers it by more than `STACK_KEEP_PX` (the selected or followed train keeps the place
 * over its train whatever covers it); then a badge high in a column moves down to a place clear by `STACK_CLEAR_PX`; then the
 * rest, lowest on screen first, take the first free place of the column over their train, one that waited behind a chip only
 * a place clear by `STACK_CLEAR_PX`. A badge with no place of `STACK_SHOWN` waits behind a +N chip
 * beside the badge that covers most of its own place: right, left, or above that badge's column, never over a badge.
 */
export class BadgeStacker {
  private readonly grid = new PlateGrid();
  private readonly holders = new Map<number, number>();
  private readonly waiting = new Map<number, number>();

  stack(
    badges: readonly PlacedBadge[],
    textPx: number,
    sidePx: number,
    heightPx: number,
    options: StackOptions = {},
  ): Stacking {
    const { previous, first, movedPx, obstacles = [] } = options;
    const textShare = options.textShare ?? lettersShare;
    const grid = this.grid;
    grid.reset(2 * heightPx);
    this.holders.clear();
    this.waiting.clear();
    for (const box of obstacles) grid.add(NO_BADGE, box.left, box.right, box.top, box.bottom);
    const rank = new Map<number, number>();
    const signs = this.withoutTwins(badges, rank, first, previous);
    const order = [...signs].sort(
      (a, b) =>
        Number(b.n === first) - Number(a.n === first) || b.y - a.y || a.x - b.x || a.n - b.n,
    );
    const moved = (badge: PlacedBadge): number => {
      const px = movedPx?.(badge.n, badge.x, badge.y) ?? 0;
      return Number.isNaN(px) ? 0 : px;
    };
    const steadyFirst = [...order].sort(
      (a, b) => Number(b.n === first) - Number(a.n === first) || moved(a) - moved(b),
    );
    const geometry = { textPx, sidePx, heightPx, textShare };
    for (const badge of steadyFirst) this.keep(badge, geometry, rank, first, previous);
    for (const badge of order) this.settle(badge, geometry, rank);
    for (const badge of order) {
      if (!rank.has(badge.n)) this.take(badge, geometry, rank, previous?.(badge.n) === -1);
    }
    return { rank, chips: this.chips(geometry) };
  }

  /**
   * Leaves out all but one badge of each group of twins (one text within `TWIN_PX`): the selected one, else one that had a
   * place, else the one with the highest train key, the same in every list. The others get place -1 and count on no chip.
   */
  private withoutTwins(
    badges: readonly PlacedBadge[],
    rank: Map<number, number>,
    first: number | undefined,
    previous: StackOptions["previous"],
  ): PlacedBadge[] {
    const had = (badge: PlacedBadge) => (previous?.(badge.n) ?? -1) >= 0;
    const byPriority = [...badges].sort(
      (a, b) =>
        Number(b.n === first) - Number(a.n === first) ||
        Number(had(b)) - Number(had(a)) ||
        (b.key ?? -1) - (a.key ?? -1) ||
        a.n - b.n,
    );
    const shown = new Map<string, PlacedBadge[]>();
    const signs: PlacedBadge[] = [];
    for (const badge of byPriority) {
      if (badge.text === undefined) {
        signs.push(badge);
        continue;
      }
      const same = shown.get(badge.text) ?? [];
      if (
        same.some(
          (other) =>
            Math.abs(other.x - badge.x) <= TWIN_PX && Math.abs(other.y - badge.y) <= TWIN_PX,
        )
      ) {
        rank.set(badge.n, -1);
        continue;
      }
      same.push(badge);
      shown.set(badge.text, same);
      signs.push(badge);
    }
    return signs;
  }

  /**
   * One chip per column: the badges waiting behind the plates of one column (plates over each other, sharing most of their
   * width) are counted together on one chip beside the lowest plate of the column.
   */
  private chips(geometry: Geometry): StackChip[] {
    const { heightPx } = geometry;
    const grid = this.grid;
    const columns: {
      holder: number;
      x: number;
      halfWidth: number;
      top: number;
      bottom: number;
      more: number;
    }[] = [];
    const holders = [...this.waiting.entries()]
      .map(([n, more]) => ({ at: this.holders.get(n) as number, more }))
      .map((entry) => ({ ...entry, ...grid.middle(entry.at) }))
      .sort((a, b) => b.y - a.y);
    const reachPx = STACK_SHOWN * (heightPx + STACK_GAP_PX);
    for (const entry of holders) {
      const column = columns.find(
        (c) =>
          Math.min(c.x + c.halfWidth, entry.x + entry.halfWidth) -
            Math.max(c.x - c.halfWidth, entry.x - entry.halfWidth) >
            Math.min(c.halfWidth, entry.halfWidth) &&
          c.top - entry.y <= reachPx &&
          entry.y <= c.bottom,
      );
      if (column) {
        column.more += entry.more;
        column.top = Math.min(column.top, entry.y);
      } else {
        columns.push({
          holder: entry.at,
          x: entry.x,
          halfWidth: entry.halfWidth,
          top: entry.y,
          bottom: entry.y + heightPx,
          more: entry.more,
        });
      }
    }
    return columns.flatMap((column) => {
      const chip = this.chipBeside(column.holder, column.more, geometry);
      return chip ? [chip] : [];
    });
  }

  private span(
    badge: PlacedBadge,
    { textPx, sidePx, textShare }: Geometry,
  ): { left: number; right: number } {
    const share = badge.text === undefined ? badge.letters * GLYPH_SHARE : textShare(badge.text);
    const half = (share * textPx) / 2 + sidePx;
    return { left: badge.x - half, right: badge.x + half };
  }

  /** Whether `place` of the badge's column is covered by no plate but its own by more than `tolerance`, grown by `inflate`. */
  private fits(
    badge: PlacedBadge,
    place: number,
    geometry: Geometry,
    tolerance: number,
    inflate: number,
  ): boolean {
    const { left, right } = this.span(badge, geometry);
    const y = badge.y - placeRise(place, geometry.heightPx);
    const half = geometry.heightPx / 2;
    return this.grid.free(
      left - inflate,
      right + inflate,
      y - half - inflate,
      y + half + inflate,
      tolerance,
      this.holders.get(badge.n) ?? -1,
    );
  }

  private hold(badge: PlacedBadge, place: number, geometry: Geometry): void {
    const { left, right } = this.span(badge, geometry);
    const y = badge.y - placeRise(place, geometry.heightPx);
    const half = geometry.heightPx / 2;
    const known = this.holders.get(badge.n);
    if (known === undefined) {
      this.holders.set(badge.n, this.grid.add(badge.n, left, right, y - half, y + half));
    } else {
      this.grid.move(known, left, right, y - half, y + half);
    }
  }

  /** A badge keeps the place it had unless a plate kept before covers it past `STACK_KEEP_PX`; the first train always does. */
  private keep(
    badge: PlacedBadge,
    geometry: Geometry,
    rank: Map<number, number>,
    first: number | undefined,
    previous: StackOptions["previous"],
  ): void {
    const isFirst = badge.n === first;
    const before = isFirst ? 0 : previous?.(badge.n);
    if (before === undefined || before < 0) return;
    if (!this.fits(badge, before, geometry, isFirst ? Infinity : STACK_KEEP_PX, 0)) return;
    rank.set(badge.n, before);
    this.hold(badge, before, geometry);
  }

  /** A badge without a place takes the first free one of its column, or waits behind the chip of the badge over its train. */
  private take(
    badge: PlacedBadge,
    geometry: Geometry,
    rank: Map<number, number>,
    waited: boolean,
  ): void {
    const inflate = waited ? STACK_CLEAR_PX : 0;
    for (let place = 0; place < STACK_SHOWN; place++) {
      if (this.fits(badge, place, geometry, STACK_TOUCH_PX, inflate)) {
        rank.set(badge.n, place);
        this.hold(badge, place, geometry);
        return;
      }
    }
    rank.set(badge.n, -1);
    const { left, right } = this.span(badge, geometry);
    const half = geometry.heightPx / 2;
    const holder = this.grid.most(left, right, badge.y - half, badge.y + half);
    if (holder < 0) return;
    const n = this.grid.owner(holder);
    this.waiting.set(n, (this.waiting.get(n) ?? 0) + 1);
  }

  /** A badge that kept a place above its train moves down to the lowest place clear by `STACK_CLEAR_PX`, if any. */
  private settle(badge: PlacedBadge, geometry: Geometry, rank: Map<number, number>): void {
    const place = rank.get(badge.n) ?? 0;
    for (let lower = 0; lower < place; lower++) {
      if (this.fits(badge, lower, geometry, STACK_TOUCH_PX, STACK_CLEAR_PX)) {
        rank.set(badge.n, lower);
        this.hold(badge, lower, geometry);
        return;
      }
    }
  }

  /**
   * A chip stands against its column: beside the lowest plate, else beside the next plate up, and so on, else on top of the
   * column; never apart from it. Null when none of those places is free.
   */
  private chipBeside(holder: number, more: number, geometry: Geometry): StackChip | null {
    const { textPx, sidePx, heightPx, textShare } = geometry;
    const grid = this.grid;
    const n = grid.owner(holder);
    const width = textShare(`+${more}`) * textPx * CHIP_SHARE + 2 * sidePx * CHIP_SHARE;
    const height = heightPx * CHIP_SHARE;
    const base = grid.middle(holder);
    const tryAt = (x: number, y: number): StackChip | null => {
      const left = x - width / 2;
      const right = x + width / 2;
      const top = y - height / 2;
      const bottom = y + height / 2;
      if (!grid.free(left, right, top, bottom, STACK_TOUCH_PX)) return null;
      grid.add(NO_BADGE, left, right, top, bottom);
      return { n, more, dx: x - base.x, dy: y - base.y };
    };
    let plate = base;
    for (let k = 0; k <= CHIP_REACH; k++) {
      const reach = plate.halfWidth + STACK_GAP_PX + width / 2;
      const beside = tryAt(plate.x + reach, plate.y) ?? tryAt(plate.x - reach, plate.y);
      if (beside) return beside;
      const above = this.plateAbove(plate, heightPx);
      if (above === null) {
        return tryAt(plate.x, plate.y - heightPx / 2 - STACK_GAP_PX - height / 2);
      }
      plate = above;
    }
    return null;
  }

  /** The plate standing on this one in its column: over most of its width, a place higher. */
  private plateAbove(
    plate: { x: number; y: number; halfWidth: number },
    heightPx: number,
  ): { x: number; y: number; halfWidth: number; top: number } | null {
    const grid = this.grid;
    const y = plate.y - heightPx - STACK_GAP_PX;
    const at = grid.most(
      plate.x - plate.halfWidth,
      plate.x + plate.halfWidth,
      y - heightPx / 4,
      y + heightPx / 4,
    );
    if (at < 0) return null;
    const above = grid.middle(at);
    const shared =
      Math.min(above.x + above.halfWidth, plate.x + plate.halfWidth) -
      Math.max(above.x - above.halfWidth, plate.x - plate.halfWidth);
    return shared > Math.min(above.halfWidth, plate.halfWidth) ? above : null;
  }
}

/** One stacking with a stacker of its own; `TrainBadges` keeps one stacker and its arrays between stackings. */
export function stackBadges(
  badges: readonly PlacedBadge[],
  textPx: number,
  sidePx: number,
  heightPx: number,
  options: StackOptions = {},
): Stacking {
  return new BadgeStacker().stack(badges, textPx, sidePx, heightPx, options);
}
