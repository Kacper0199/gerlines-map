import type { DayRibbon, RibbonQuarter } from "@gerlines/schema/day-ribbon";
import { RIBBON_STEP_SECONDS } from "@gerlines/schema/day-ribbon";
import { addDays, localDate } from "@gerlines/schema/service-day";
import type { Background } from "../boards/background.ts";
import { Memo, type TimetableReader } from "../boards/timetable.ts";
import { monotonicNow } from "../monotonic.ts";
import { NoTimetableError, TIMETABLE_SOURCE } from "../search/timetable-source.ts";
import { SIGNAL_SOURCES } from "../signals/sources.ts";
import { gated, READ_WAIT_MS, type ReadGate, readGate } from "../stats/reads.ts";
import type { SourceCatalog, SourceUse } from "../stats/source-catalog.ts";
import { throttledLog } from "../throttled-log.ts";
import { berlinMidnight, quartersOf, risesOf, type WarningSpan, warningMarks } from "./ribbon.ts";
import type { DaySpan, RibbonStore } from "./store.ts";

const DAYS_MAX = 14;
const SETTLED_TTL_MS = 60 * 60_000;
const RECENT_TTL_MS = 5 * 60_000;
/** A day read at most this long ago answers at once while it is read again: a quarter hour, the step of the ribbon. */
const SERVED_STALE_MS = 15 * 60_000;
const WARM_EVERY_MS = 10 * 60_000;
const WARM_RETRY_MS = 30_000;
/** An opened day's neighbours are read this long after it, so the visitor's own reads go first. */
const NEIGHBOUR_DELAY_MS = 5_000;
const NEIGHBOURS_QUEUED_MAX = 4;
/** The days before today are first read this long after the start, so the start's own reads go first. */
const PAST_WARM_AFTER_MS = 30_000;
/** And again once their reads expired: a settled day is held `SETTLED_TTL_MS`, a day not settled `RECENT_TTL_MS`. */
const PAST_WARM_EVERY_MS = SETTLED_TTL_MS + 60_000;
const PAST_WARM_RECENT_MS = RECENT_TTL_MS + 30_000;
/** Between two days, so a visitor's read that came meanwhile goes first. */
const PAST_WARM_GAP_MS = 1_000;
/** Whole days read at once in this process: each runs about seven queries, the measured one with 32 MB to sort. */
export const RIBBON_READS_MAX = 2;
/** Trains of a day and the last files about them are in by then. */
const SETTLES_AFTER_MS = 12 * 3_600_000;
const DWD_LINE = SIGNAL_SOURCES["dwd-cap-warnings"]?.attribution ?? "Deutscher Wetterdienst";

interface HeldDay {
  readonly quarters: readonly (RibbonQuarter | null)[];
  readonly warnings: readonly WarningSpan[];
  readonly firstWarningFile: number | null;
  readonly uses: readonly SourceUse[];
}

interface LastRead {
  readonly at: number;
  /** The quarter hour of the wall clock the read fell in, as `quarterBefore` names it. */
  readonly quarter: number;
  readonly day: HeldDay;
}

/** The last quarter hour of the day that began at or before `at`; 0 before the day. */
function quarterBefore(date: string, at: number): number {
  return quartersOf(date).findLast((instant) => instant <= at) ?? 0;
}

type Store = Pick<
  RibbonStore,
  "measured" | "unmeasured" | "recorded" | "warnings" | "firstWarningFile" | "sourceIds"
>;

/**
 * The ribbon of a day. The whole day is read once and kept; an answer is the part of it that lies at or before `at`,
 * so a clock that moves on costs no new read.
 */
export class RibbonService {
  private readonly store: Store;
  private readonly timetable: Pick<TimetableReader, "version">;
  private readonly catalog: Pick<SourceCatalog, "block">;
  private readonly days: Memo<HeldDay>;
  private readonly last = new Map<string, LastRead>();
  private readonly warming = new Set<string>();
  private readonly background: Background | undefined;
  private readonly idle: () => boolean;
  private readonly reads: ReadGate;
  private readonly elapsed: () => number;
  private readonly now: () => number;
  private readonly log: (line: string) => void;

  constructor(deps: {
    readonly store: Store;
    readonly timetable: Pick<TimetableReader, "version">;
    readonly catalog: Pick<SourceCatalog, "block">;
    readonly logger: { error(line: string): void };
    readonly now?: () => number;
    readonly elapsed?: () => number;
    /** Where neighbouring days are read, in a place of the board gate; without it they are not read ahead. */
    readonly background?: Background;
    /** Whether the board gate has nothing running or waiting: only then are neighbouring days read ahead. */
    readonly idle?: () => boolean;
    readonly reads?: ReadGate;
  }) {
    this.background = deps.background;
    this.idle = deps.idle ?? (() => true);
    this.reads = deps.reads ?? readGate(RIBBON_READS_MAX, { waitMs: READ_WAIT_MS });
    this.store = deps.store;
    this.timetable = deps.timetable;
    this.catalog = deps.catalog;
    this.now = deps.now ?? Date.now;
    this.elapsed = deps.elapsed ?? monotonicNow;
    this.days = new Memo(DAYS_MAX, this.elapsed);
    this.log = throttledLog((line) => deps.logger.error(line), deps.elapsed);
  }

  holds(date: string, at = this.now()): boolean {
    return this.fresh(date) || this.servable(date, at) !== null;
  }

  /** Whether a read of the day that knows its last quarter hour so far is held unexpired or running. */
  private fresh(date: string): boolean {
    const current = `${date} ${quarterBefore(date, this.now())}`;
    return this.days.holds((key) => key === current);
  }

  /** The held day, unless a quarter hour began between its read and `at`, which it then does not know. */
  private servable(date: string, at: number): HeldDay | null {
    const held = this.last.get(date);
    if (!held || this.elapsed() - held.at >= SERVED_STALE_MS) return null;
    return quarterBefore(date, Math.min(at, this.now())) <= held.quarter ? held.day : null;
  }

  /** The day at once when a read of it knows `at`, else as soon as it is read. */
  private async day(
    date: string,
    shownAt: number,
    ttlMs: number,
    read: () => Promise<HeldDay>,
  ): Promise<HeldDay> {
    const quarter = quarterBefore(date, this.now());
    const fresh = this.days.get(`${date} ${quarter}`, ttlMs, async () => {
      const at = this.elapsed();
      const day = await read();
      this.last.delete(date);
      this.last.set(date, { at, quarter, day });
      const oldest = this.last.keys().next().value;
      if (this.last.size > DAYS_MAX && oldest !== undefined) this.last.delete(oldest);
      return day;
    });
    const held = this.servable(date, shownAt);
    if (held === null) return fresh;
    fresh.catch((error: unknown) => this.log(`ribbon refresh failed: ${String(error)}`));
    return held;
  }

  /**
   * Reads the day the map shows at start and again every ten minutes, so its first opening does not wait. The instant
   * moves on from `startAt` with the time since the start, as the map's clock does. A read that fails, as under the
   * load of the start, is tried again for the same instant after half a minute.
   */
  keepWarm(startAt: number): void {
    const started = this.elapsed();
    const shown = () => startAt + this.elapsed() - started;
    const next = (delayMs: number, at?: number) =>
      setTimeout(() => void warm(at ?? shown()), delayMs).unref();
    const warm = async (at: number) => {
      try {
        await this.ribbon(localDate(at), at);
        next(WARM_EVERY_MS);
      } catch (error) {
        this.log(
          `ribbon warm up failed: ${error instanceof Error ? error.message : String(error)}`,
        );
        next(WARM_RETRY_MS, at);
      }
    };
    void warm(startAt);
  }

  /**
   * Reads the day before and the day after an opened day a few seconds later, in the background (one at a time, in a
   * place of the board gate), so stepping to a neighbouring day in History does not wait. Only when the board gate is
   * idle then, and each day only when `charge` (the new-day budget of the client who opened the day) allows it. Days
   * after today and days held are left alone.
   */
  warmAround(date: string, charge: () => boolean): void {
    const background = this.background;
    if (!background) return;
    const today = localDate(this.now());
    const neighbours = [addDays(date, -1), addDays(date, 1)]
      .filter((day) => day <= today && !this.warming.has(day) && !this.holds(day))
      .slice(0, Math.max(0, NEIGHBOURS_QUEUED_MAX - this.warming.size));
    if (neighbours.length === 0) return;
    for (const day of neighbours) this.warming.add(day);
    const drop = (day: string) => this.warming.delete(day);
    setTimeout(() => {
      if (!this.idle()) {
        neighbours.forEach(drop);
        return;
      }
      for (const [index, day] of neighbours.entries()) {
        if (this.holds(day)) {
          drop(day);
          continue;
        }
        if (!charge()) {
          neighbours.slice(index).forEach(drop);
          return;
        }
        const taken = background.run(`ribbon ${day}`, () =>
          this.ribbon(day, this.now()).finally(() => drop(day)),
        );
        if (!taken) drop(day);
      }
    }, NEIGHBOUR_DELAY_MS).unref();
  }

  /**
   * Reads the `count` days before today in the background, one at a time in a place of the board gate and only while
   * no request uses it, and again once their reads expired, so opening a day of the last week in History does not wait.
   */
  keepPastWarm(count: number): () => void {
    const background = this.background;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    if (!background) return () => undefined;
    const later = (delayMs: number) => {
      if (stopped) return;
      timer = setTimeout(() => void warm(), delayMs);
      timer.unref?.();
    };
    const pause = (delayMs: number) =>
      new Promise<void>((resolve) => setTimeout(resolve, delayMs).unref?.());
    const readOne = (day: string) =>
      new Promise<void>((resolve) => {
        const taken = background.run(`ribbon ${day}`, () =>
          this.ribbon(day, this.now()).finally(resolve),
        );
        if (!taken) resolve();
      });
    const warm = async () => {
      const today = localDate(this.now());
      const days = Array.from({ length: count }, (_, index) => addDays(today, -1 - index));
      for (const day of days) {
        if (this.fresh(day)) continue;
        if (stopped) return;
        if (!this.idle()) return later(WARM_RETRY_MS);
        await readOne(day);
        await pause(PAST_WARM_GAP_MS);
      }
      later(days.every((day) => this.settled(day)) ? PAST_WARM_EVERY_MS : PAST_WARM_RECENT_MS);
    };
    later(PAST_WARM_AFTER_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }

  private settled(date: string): boolean {
    return this.now() - berlinMidnight(addDays(date, 1)) > SETTLES_AFTER_MS;
  }

  async ribbon(date: string, at: number): Promise<DayRibbon> {
    const instants = quartersOf(date);
    const day = { start: berlinMidnight(date), end: berlinMidnight(addDays(date, 1)) };
    const settled = this.settled(date);
    const held = await this.day(date, at, settled ? SETTLED_TTL_MS : RECENT_TTL_MS, () =>
      this.read(date, day, instants.length),
    );
    const elapsed = instants.filter((instant) => instant <= at).length;
    const quarters = held.quarters.map((quarter, index) => (index < elapsed ? quarter : null));
    return {
      date,
      at: new Date(at).toISOString(),
      start: new Date(day.start).toISOString(),
      stepSeconds: RIBBON_STEP_SECONDS,
      quarters,
      elapsed,
      recorded: quarters.filter((quarter) => quarter !== null).length,
      marks: [...risesOf(quarters, day.start), ...warningMarks(held.warnings, day, at)].sort(
        (a, b) => Date.parse(a.at) - Date.parse(b.at),
      ),
      warningsRecorded: held.firstWarningFile !== null && held.firstWarningFile <= at,
      warningsCredit: DWD_LINE,
      ...(await this.sources(held.uses)),
    };
  }

  private async read(date: string, day: DaySpan, count: number): Promise<HeldDay> {
    const services = [addDays(date, -1), date];
    const [measured, unmeasured, recorded, warnings, firstWarningFile, sourceIds] =
      await this.inGate(() =>
        Promise.all([
          this.store.measured(day, services),
          Promise.all(services.map((service) => this.unmeasured(day, service))),
          this.store.recorded(day),
          this.store.warnings(day),
          this.store.firstWarningFile(day),
          this.store.sourceIds(services),
        ]),
      );
    const byQuarter = new Map(measured.map((row) => [row.quarter, row]));
    const planned = new Array<number>(count).fill(0);
    for (const { quarter, running } of unmeasured.flatMap(({ rows }) => rows)) {
      planned[quarter] = (planned[quarter] ?? 0) + running;
    }
    const quarters = planned.map((extra, quarter) => {
      if (!recorded.has(quarter)) return null;
      const { running = 0, late = 0 } = byQuarter.get(quarter) ?? {};
      return { running: running + extra, measured: running, late };
    });
    const uses: SourceUse[] = [
      ...unmeasured.flatMap(({ version, service }) =>
        version === null
          ? []
          : [
              {
                id: TIMETABLE_SOURCE,
                role: "timetable" as const,
                version,
                from: service,
                to: service,
              },
            ],
      ),
      ...sourceIds.map((id) => ({
        id,
        role: "observations" as const,
        from: services[0] ?? date,
        to: date,
      })),
    ];
    return { quarters, warnings, firstWarningFile, uses };
  }

  /** Runs `read` in the ribbon gate, at once when it has room, so the reads start in the same turn. */
  private async inGate<T>(read: () => Promise<T>): Promise<T> {
    if (!this.reads.tryEnter()) return gated(this.reads, read);
    try {
      return await read();
    } finally {
      this.reads.leave();
    }
  }

  private async unmeasured(day: DaySpan, service: string) {
    try {
      const version = await this.timetable.version(service);
      const rows = await this.store.unmeasured(day, service, version.id);
      return { service, version: version.label, rows };
    } catch (error) {
      if (!(error instanceof NoTimetableError)) throw error;
      return { service, version: null, rows: [] };
    }
  }

  private async sources(uses: readonly SourceUse[]): Promise<Pick<DayRibbon, "sources">> {
    try {
      return { sources: await this.catalog.block(uses) };
    } catch (error) {
      this.log(`ribbon sources failed: ${error instanceof Error ? error.message : String(error)}`);
      return {};
    }
  }
}
