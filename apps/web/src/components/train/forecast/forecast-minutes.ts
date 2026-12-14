export interface ForecastMinuteWords {
  readonly minutes: string;
  readonly early: string;
}

export interface ForecastMinuteParts {
  readonly value: string;
  readonly unit: string;
}

/**
 * A forecast delay in whole minutes with its unit, in the words the card and the board use for the same minute: +5 min
 * late, 1 min early, and 0 min without a sign, since a forecast of 0 is neither late nor early.
 */
export function forecastMinuteParts(
  minutes: number,
  words: ForecastMinuteWords,
): ForecastMinuteParts {
  if (minutes < 0) return { value: String(-minutes), unit: words.early };
  return { value: minutes === 0 ? "0" : `+${minutes}`, unit: words.minutes };
}

export function forecastMinutesText(minutes: number, words: ForecastMinuteWords): string {
  const { value, unit } = forecastMinuteParts(minutes, words);
  return `${value} ${unit}`;
}
