import type { ForecastModel } from "@gerlines/schema/forecasts";

/** The producer of a late chance from the feed's own forecasts (docs/forecasting.md, E1). */
export const CHANCE_MODEL_ID = "e1";

export type ChanceState = Pick<ForecastModel, "state" | "window">;

/**
 * What the model registry says about the chances: the newest version of the table of the feed's forecast errors; null
 * while the registry was not read, where the card names no state.
 */
export function chanceState(models: readonly ForecastModel[] | null): ChanceState | null {
  return models?.find(({ id }) => id === CHANCE_MODEL_ID) ?? null;
}
