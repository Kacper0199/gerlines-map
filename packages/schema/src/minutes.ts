/**
 * The whole minutes of a delay as DB's punctuality rule and the scorer count them (D-092): seconds truncated
 * toward zero, so 359 s is 5, 360 s is 6 and minus 30 s is 0, never minus 0. Every delay shown or sent in whole
 * minutes is read through it, so a train shown as +5 is never counted late by 6 and a board, a card and a
 * forecast show the same minute.
 */
export function wholeDelayMinutes(seconds: number): number {
  return Math.trunc(seconds / 60) + 0;
}

/** As `wholeDelayMinutes`, with a missing delay kept missing. */
export function wholeDelayMinutesOrNull(seconds: number | null | undefined): number | null {
  return seconds === null || seconds === undefined ? null : wholeDelayMinutes(seconds);
}

/**
 * The minute of a delay as the forecast table was trained on it: seconds rounded down, as IRIS gives them.
 * Only the table's delay band lookup reads it (D-145); the change is added to the shown minute, and nothing
 * shows this one.
 */
export function trainedDelayMinutes(seconds: number): number {
  return Math.floor(seconds / 60) + 0;
}
