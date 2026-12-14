import { type Formatters, LOCALE_TAGS, type Locale } from "@gerlines/i18n";
import type { LinesCopy } from "@gerlines/i18n/lines";
import { wholeDelayMinutes } from "../modes/delay.ts";
import type { Band, BandMetric, BandSet } from "./bands.ts";

const MINUS = "−";

/** Whole minutes with their sign: +2, 0, −1. */
export function signedMinutes(seconds: number): string {
  const minutes = wholeDelayMinutes(seconds);
  if (minutes === 0) return "0";
  return minutes < 0 ? `${MINUS}${-minutes}` : `+${minutes}`;
}

export function percentOf(share: number): string {
  return String(Math.round(share * 100));
}

export interface LineFormat {
  readonly copy: LinesCopy;
  readonly formatters: Formatters;
  readonly locale: Locale;
}

/** Minutes with one decimal and their sign, from seconds: +1.3, 0.0, −0.4 in the language's decimal mark. */
export function signedDecimalMinutes(seconds: number, locale: Locale): string {
  const tenths = Math.round(seconds / 6);
  const text = new Intl.NumberFormat(LOCALE_TAGS[locale], {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  }).format(Math.abs(tenths) / 10);
  if (tenths === 0) return text;
  return tenths < 0 ? `${MINUS}${text}` : `+${text}`;
}

function meanText(seconds: number, { copy, locale }: LineFormat): string {
  return copy.minutes(signedDecimalMinutes(seconds, locale));
}

function shareText(share: number, { copy }: LineFormat): string {
  return copy.percent(percentOf(share));
}

/** What a full bar stands for, as the legend says it. */
export function ceilingText(set: BandSet, format: LineFormat): string {
  if (set.metric === "shares") return format.copy.percent(percentOf(set.ceiling));
  return format.copy.minutes(String(set.ceiling / 60));
}

function valueText(band: Band, metric: BandMetric, format: LineFormat): string {
  const value = band.value as number;
  if (metric === "minutes") return format.copy.bands.mean(meanText(value, format));
  if (band.gaining === null) return format.copy.bands.losing(shareText(value, format));
  return format.copy.bands.shares(shareText(value, format), shareText(band.gaining, format));
}

/** The figures of one section in words, or why it has none. */
export function bandText(band: Band, metric: BandMetric, format: LineFormat): string {
  const count = format.formatters.count(band.runs);
  if (band.value === null) {
    if (band.status === "no_runs" || band.runs === 0) return format.copy.bands.noRuns;
    return format.copy.bands.tooFew(count);
  }
  return valueText(band, metric, format);
}

/** The short figure beside a section in a list: 52 % losing, or +1.3 min on average. */
export function bandShort(band: Band, metric: BandMetric, format: LineFormat): string {
  if (band.value === null) return format.copy.bands.legend.missing;
  return metric === "shares" ? shareText(band.value, format) : meanText(band.value, format);
}
