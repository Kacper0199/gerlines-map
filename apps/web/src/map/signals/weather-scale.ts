import type { MapWeatherSite } from "@gerlines/schema/map-data";
import type { WeatherValue } from "../../layers/layer-state.ts";

export interface WeatherStep {
  /** The step holds values from here up to the next step. */
  readonly from: number;
  readonly fill: string;
  readonly text: string;
}

const DARK = "#17181A";
const WHITE = "#FFFFFF";
const step = (from: number, fill: string, text: string): WeatherStep => ({ from, fill, text });

/**
 * Colour steps per value. Temperature runs from violet and blue through green to red, without the amber of the
 * selection. Gusts follow the DWD's own warning thresholds (50, 65, 105 and 140 km per hour) with the colours of the
 * warning levels. Rain grows darker.
 */
export const WEATHER_SCALE: Readonly<Record<WeatherValue, readonly WeatherStep[]>> = {
  temperature: [
    step(Number.NEGATIVE_INFINITY, "#5B4FBF", WHITE),
    step(-5, "#3768C4", WHITE),
    step(0, "#6BB4E4", DARK),
    step(5, "#6CC5B4", DARK),
    step(10, "#8CCB7A", DARK),
    step(15, "#D6D57A", DARK),
    step(20, "#EBA58C", DARK),
    step(25, "#E07A6A", DARK),
    step(30, "#A82A44", WHITE),
  ],
  gust: [
    step(Number.NEGATIVE_INFINITY, "#A9B1BE", DARK),
    step(30, "#8FC0DB", DARK),
    step(50, "#E3C94A", DARK),
    step(65, "#F08A4B", DARK),
    step(105, "#C22B38", WHITE),
    step(140, "#7A3FC4", WHITE),
  ],
  precipitation: [
    step(0.1, "#B5DAF0", DARK),
    step(0.5, "#7DB6E4", DARK),
    step(2, "#2F6FB8", WHITE),
    step(5, "#27468F", WHITE),
    step(15, "#6A3FA0", WHITE),
  ],
};

const KMH_PER_MS = 3.6;

/** The value of a site as the map shows it (km per hour for gusts), null when the site gave none. */
export function siteValue(site: MapWeatherSite, value: WeatherValue): number | null {
  if (value === "temperature") return site[5];
  if (value === "precipitation") return site[7];
  return site[6] === null ? null : site[6] * KMH_PER_MS;
}

export function stepOf(value: WeatherValue, shown: number): WeatherStep | undefined {
  return WEATHER_SCALE[value].findLast((entry) => shown >= entry.from);
}

/** Whole degrees and km per hour; rain to a tenth. A rounded minus zero is zero. */
export function roundedValue(value: WeatherValue, shown: number): number {
  return value === "precipitation" ? Math.round(shown * 10) / 10 : Math.round(shown) + 0;
}
