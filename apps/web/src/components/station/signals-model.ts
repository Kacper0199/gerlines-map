import type {
  FacilityState,
  ForecastHour,
  SignalCoverage,
  SignalNotice,
  StationWarning,
  StationWeather,
  WarningText,
} from "@gerlines/schema/signals";
import type { StatsStation } from "@gerlines/schema/stats";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** CAP severity as the level the warning services number it by; null where the issuer gives none. */
const LEVELS: Readonly<Record<string, 1 | 2 | 3 | 4>> = {
  minor: 1,
  moderate: 2,
  severe: 3,
  extreme: 4,
};

export function warningLevel({ severity }: Pick<StationWarning, "severity">): 1 | 2 | 3 | 4 | null {
  return LEVELS[severity?.toLowerCase() ?? ""] ?? null;
}

export function warningTextOf(
  { texts }: Pick<StationWarning, "texts">,
  locale: string,
): WarningText | undefined {
  const find = (language: string) =>
    texts.find((text) => text.language.toLowerCase().startsWith(language));
  return find(locale) ?? find("en") ?? texts[0];
}

/** A day without any recorded row around `at` is a gap in the recording, not a quiet day. */
export function recordedAt(coverage: SignalCoverage, at: string): boolean {
  if (!coverage.covered || coverage.from === null || coverage.to === null) return false;
  const time = Date.parse(at);
  return time >= Date.parse(coverage.from) && time <= Date.parse(coverage.to) + 2 * DAY_MS;
}

export interface CauseCount {
  readonly code: string;
  readonly trains: number;
}

/**
 * The reported causes at the station with the trains that have them, most first. The neutral class is left out before
 * anything is counted: a cause that may involve persons is never counted by place (D-086).
 */
export function causeCounts(notices: readonly SignalNotice[]): CauseCount[] {
  const trains = new Map<string, Set<string>>();
  for (const notice of notices) {
    if (notice.neutral || notice.causeCode === null || notice.endedAt !== null) continue;
    if (notice.causeCode.startsWith("quality")) continue;
    const { category, number, line } = notice.train;
    const train = [category, number ?? line, notice.scheduledAt].join("|");
    const held = trains.get(notice.causeCode) ?? new Set();
    trains.set(notice.causeCode, held.add(train));
  }
  return [...trains]
    .map(([code, held]) => ({ code, trains: held.size }))
    .sort((a, b) => b.trains - a.trains || (a.code < b.code ? -1 : 1));
}

export function trainsWithCause(notices: readonly SignalNotice[]): number {
  const trains = new Set<string>();
  for (const notice of notices) {
    if (notice.neutral || notice.causeCode === null || notice.endedAt !== null) continue;
    if (notice.causeCode.startsWith("quality")) continue;
    const { category, number, line } = notice.train;
    trains.add([category, number ?? line, notice.scheduledAt].join("|"));
  }
  return trains.size;
}

export interface FacilityCount {
  readonly all: number;
  readonly working: number;
}

export function facilityCount(
  facilities: readonly FacilityState[],
  type: FacilityState["type"] | null,
): FacilityCount {
  const of = facilities.filter((facility) => type === null || facility.type === type);
  return { all: of.length, working: of.filter(({ state }) => state === "ACTIVE").length };
}

export interface Reading {
  readonly parameter: StationWeather["values"][number]["parameter"];
  readonly value: number;
}

/** The measured values of the hour, wind in km per hour as people know it; a value that is not plain is left out. */
export function readingsOf({ values }: Pick<StationWeather, "values">): Reading[] {
  return values.flatMap(({ parameter, status, value }) => {
    if (status !== "value" || value === null) return [];
    if (parameter === "snow_depth_cm" && value === 0) return [];
    return [{ parameter, value: parameter === "gust_m_s" ? value * 3.6 : value }];
  });
}

export interface ForecastSummary {
  readonly low: number;
  readonly high: number;
  readonly rainMm: number;
  readonly gustKmh: number | null;
}

export function forecastSummary(hours: readonly ForecastHour[]): ForecastSummary | null {
  const degrees = hours.flatMap(({ temperatureC }) => temperatureC ?? []);
  if (degrees.length === 0) return null;
  const gusts = hours.flatMap(({ gustMS }) => gustMS ?? []);
  return {
    low: Math.min(...degrees),
    high: Math.max(...degrees),
    rainMm: hours.reduce((sum, { precipitationMm }) => sum + (precipitationMm ?? 0), 0),
    gustKmh: gusts.length === 0 ? null : Math.max(...gusts) * 3.6,
  };
}

export interface PunctualityDay {
  readonly day: string;
  /** 24 hours; null where no arrival was observed. */
  readonly hours: readonly ({ readonly share: number; readonly arrivals: number } | null)[];
}

/** The hours of one day; null when the recording holds only a part of it, which would stand for the whole day. */
export function punctualityDay(
  stats: Pick<StatsStation, "byDay" | "byHour" | "period">,
): PunctualityDay | null {
  if (stats.byDay.some((day) => day.partial)) return null;
  const hours = Array.from({ length: 24 }, (_, hour) => {
    const found = stats.byHour.find((entry) => entry.hour === hour);
    if (!found || found.punctual6 === null || found.observedArrivals === 0) return null;
    return { share: found.punctual6, arrivals: found.observedArrivals };
  });
  return { day: stats.period.from, hours };
}

export function shareOfAll(days: readonly PunctualityDay[]): number | null {
  let arrivals = 0;
  let onTime = 0;
  for (const cell of days.flatMap(({ hours }) => hours)) {
    if (cell === null) continue;
    arrivals += cell.arrivals;
    onTime += cell.share * cell.arrivals;
  }
  return arrivals === 0 ? null : onTime / arrivals;
}

/** The seven finished service days before the day of `at`: the running day would show trains still to come. */
export function lastDays(today: string, count = 7): string[] {
  const start = Date.parse(`${today}T00:00:00Z`);
  return Array.from({ length: count }, (_, index) =>
    new Date(start - (count - index) * DAY_MS).toISOString().slice(0, 10),
  );
}
