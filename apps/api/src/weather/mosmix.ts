import type { ForecastHour } from "@gerlines/schema/signals";

/**
 * A MOSMIX_L single-station KML (opendata.dwd.de/weather/local_forecasts/mos/MOSMIX_L/single_stations/<id>/kml/), as
 * described by DWD's `pointforecast_dwd_extension_V1_0.xsd`: one run (`IssueTime`), the time steps of the run, and one
 * placemark whose `Forecast` elements hold one value per step, `-` where DWD gives none.
 */
export interface MosmixForecast {
  readonly issuedAt: string;
  readonly pointId: string;
  readonly pointName: string;
  readonly longitude: number;
  readonly latitude: number;
  readonly heightM: number | null;
  readonly hours: readonly ForecastHour[];
}

export class MosmixError extends Error {
  override readonly name = "MosmixError";
}

const KELVIN = 273.15;

type Convert = (value: number) => number | null;

const round = (digits: number) => (value: number) => {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
};
const between = (low: number, high: number, then: Convert): Convert => {
  return (value) => (value < low || value > high ? null : then(value));
};

/** The elements served, each with DWD's unit turned into the contract's and a range outside which the value is dropped. */
const ELEMENTS = {
  TTT: ["temperatureC", between(173, 343, (k) => round(1)(k - KELVIN))],
  RR1c: ["precipitationMm", between(0, 500, round(2))],
  R101: ["precipitationProbabilityPct", between(0, 100, round(0))],
  FF: ["windMS", between(0, 150, round(1))],
  DD: ["windDirectionDeg", between(0, 360, round(0))],
  FX1: ["gustMS", between(0, 150, round(1))],
  N: ["cloudCoverPct", between(0, 100, round(0))],
  VV: ["visibilityM", between(0, 1_000_000, round(0))],
  SunD1: ["sunshineS", between(0, 3_600, round(0))],
  ww: ["weatherCode", between(0, 99, Math.round)],
} as const satisfies Record<string, readonly [Exclude<keyof ForecastHour, "time">, Convert]>;

type ElementName = keyof typeof ELEMENTS;

const STEPS_MAX = 400;

function one(kml: string, pattern: RegExp, what: string): string {
  const match = pattern.exec(kml);
  if (!match?.[1]) throw new MosmixError(`no ${what}`);
  return match[1].trim();
}

/** At most 40 characters of DWD's text for a log line, anything but printable ASCII as `?`. */
export function printable(text: string): string {
  return text.slice(0, 40).replace(/[^\x20-\x7e]/g, "?");
}

function instant(text: string, what: string): string {
  const ms = Date.parse(text);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(text) || Number.isNaN(ms)) {
    throw new MosmixError(`${what} is not an instant: ${printable(text)}`);
  }
  return new Date(ms).toISOString();
}

function number(text: string): number | null {
  if (text === "-") return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

function timeSteps(kml: string): string[] {
  const steps = [...kml.matchAll(/<dwd:TimeStep>([^<]*)<\/dwd:TimeStep>/g)].map((match) =>
    instant((match[1] ?? "").trim(), "TimeStep"),
  );
  if (steps.length === 0 || steps.length > STEPS_MAX) {
    throw new MosmixError(`${steps.length} time steps`);
  }
  for (let index = 1; index < steps.length; index += 1) {
    if (Date.parse(steps[index] ?? "") <= Date.parse(steps[index - 1] ?? "")) {
      throw new MosmixError("time steps do not increase");
    }
  }
  return steps;
}

function placemark(kml: string) {
  const placemarks = kml.split("<kml:Placemark>").length - 1;
  if (placemarks !== 1) throw new MosmixError(`${placemarks} placemarks`);
  const pointId = one(kml, /<kml:name>([^<]*)<\/kml:name>/, "point id");
  if (!/^[0-9A-Z]{3,5}$/.test(pointId)) throw new MosmixError("point id of an unknown form");
  const pointName = one(kml, /<kml:description>([^<]*)<\/kml:description>/, "point name");
  const coordinates = one(kml, /<kml:coordinates>([^<]*)<\/kml:coordinates>/, "coordinates")
    .split(",")
    .map(Number);
  const [longitude = Number.NaN, latitude = Number.NaN, height = Number.NaN] = coordinates;
  const valid = coordinates.length === 3 && Math.abs(longitude) <= 180 && Math.abs(latitude) <= 90;
  if (!valid) throw new MosmixError("coordinates of an unknown form");
  return {
    pointId,
    pointName,
    longitude,
    latitude,
    heightM: Number.isFinite(height) ? height : null,
  };
}

function elementValues(kml: string, steps: number): Map<ElementName, (number | null)[]> {
  const values = new Map<ElementName, (number | null)[]>();
  for (const match of kml.matchAll(
    /<dwd:Forecast dwd:elementName="([^"]+)">\s*<dwd:value>([^<]*)<\/dwd:value>/g,
  )) {
    const name = match[1] as ElementName;
    if (!Object.hasOwn(ELEMENTS, name)) continue;
    if (values.has(name)) throw new MosmixError(`element ${name} twice`);
    const row = (match[2] ?? "").trim().split(/\s+/).map(number);
    if (row.length !== steps) {
      throw new MosmixError(`element ${name} has ${row.length} values for ${steps} steps`);
    }
    values.set(name, row);
  }
  if (!values.has("TTT")) throw new MosmixError("no TTT element: the file's form has changed");
  return values;
}

/** Parses the KML text of one MOSMIX_L single-station file into the served hours; throws `MosmixError` on any other shape. */
export function parseMosmix(kml: string): MosmixForecast {
  if (one(kml, /<dwd:ProductID>([^<]*)<\/dwd:ProductID>/, "product id") !== "MOSMIX") {
    throw new MosmixError("not a MOSMIX product");
  }
  const issuedAt = instant(
    one(kml, /<dwd:IssueTime>([^<]*)<\/dwd:IssueTime>/, "issue time"),
    "IssueTime",
  );
  const steps = timeSteps(kml);
  const point = placemark(kml);
  const values = elementValues(kml, steps.length);
  const hours = steps.map((time, index) => {
    const hour: Record<string, number | string | null> = { time };
    for (const [name, [field, convert]] of Object.entries(ELEMENTS)) {
      const raw = values.get(name as ElementName)?.[index] ?? null;
      hour[field] = raw === null ? null : convert(raw);
    }
    return hour as unknown as ForecastHour;
  });
  return { issuedAt, ...point, hours };
}
