import type { Locale } from "@gerlines/i18n";
import type { OutlookCopy } from "@gerlines/i18n/outlook";
import type { WeatherDelayStatement } from "@gerlines/schema/forecasts";

/** A class of weather with the statements that share it, one per kind of train. */
export interface WeatherClass {
  readonly key: string;
  readonly first: WeatherDelayStatement;
  readonly statements: readonly WeatherDelayStatement[];
}

export function weatherClasses(statements: readonly WeatherDelayStatement[]): WeatherClass[] {
  const classes = new Map<string, WeatherDelayStatement[]>();
  for (const statement of statements) {
    const key = `${statement.variable}.${statement.bin.index}`;
    classes.set(key, [...(classes.get(key) ?? []), statement]);
  }
  return [...classes].flatMap(([key, own]) => {
    const [first] = own;
    return first === undefined ? [] : [{ key, first, statements: own }];
  });
}

const NUMBER = "(-?\\d+(?:\\.\\d+)?)";
const ABOVE = new RegExp(`^${NUMBER} and above$`);
const BELOW = new RegExp(`^below ${NUMBER}$`);
const BETWEEN = new RegExp(`^${NUMBER} to ${NUMBER}$`);

/** The artefact's English bin label in the reader's language; a form this page does not know stays as it is. */
export function binText(
  label: string,
  unit: string,
  copy: OutlookCopy["weather"],
  locale: Locale,
): string {
  const number = (value: string | undefined) =>
    new Intl.NumberFormat(locale).format(Number(value)).replace("-", "−");
  if (label === "dry") return copy.dry;
  if (label === "none") return copy.noSnow;
  const above = ABOVE.exec(label);
  if (above) return copy.above(number(above[1]), unit);
  const below = BELOW.exec(label);
  if (below) return copy.below(number(below[1]), unit);
  const between = BETWEEN.exec(label);
  if (between) return copy.between(number(between[1]), number(between[2]), unit);
  return `${label} ${unit}`;
}

/** The end of the points axis: the widest interval opened to the next even number. */
export function pointsMax(statements: readonly WeatherDelayStatement[]): number {
  return Math.max(2, Math.ceil(Math.max(0, ...statements.map((s) => s.difference.high)) / 2) * 2);
}
