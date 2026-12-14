import type { ForecastPoint, StationForecast } from "@gerlines/schema/signals";
import { sourceBlock } from "../signals/sources.ts";
import type { SignalStore } from "../signals/store.ts";
import type { MosmixClient } from "./mosmix-client.ts";
import { forecastPoint, type MosmixPoint } from "./mosmix-points.ts";

export const MOSMIX_SOURCE = "dwd-mosmix-l";

function sources(point: ForecastPoint | null, fetchedAt: string | null) {
  const block = point ? sourceBlock(MOSMIX_SOURCE, fetchedAt) : null;
  return block ? [block] : [];
}

/**
 * The MOSMIX_L forecast of a station's point (the band or nearest point within 30 km, by the rule of the observation
 * sites): the steps from the first at or after `now` on (its hour values cover the hour now runs in), at most `hours`, as of the run's issue time; null for an unknown station.
 */
export async function stationForecast(
  store: Pick<SignalStore, "station" | "stationPlace">,
  client: Pick<MosmixClient, "read">,
  id: string,
  hours: number,
  now: Date,
  points?: readonly MosmixPoint[],
): Promise<StationForecast | null> {
  const row = await store.station(id);
  const place = row ? await store.stationPlace(id) : null;
  if (!row) return null;
  const answer = {
    station: { id: row.stop_place_id, name: row.name, eva: row.eva },
    at: now.toISOString(),
  };
  if (place?.lat == null || place.lon == null) {
    return { ...answer, status: "no_position", point: null, run: null, hours: [], sources: [] };
  }
  const point = forecastPoint(place.lat, place.lon, place.height_m, points);
  if (!point) {
    return { ...answer, status: "no_point", point: null, run: null, hours: [], sources: [] };
  }
  const read = await client.read(point.id);
  if (read.status === "unavailable") {
    return {
      ...answer,
      status: "unavailable",
      point,
      run: null,
      hours: [],
      sources: sources(point, null),
    };
  }
  const fetchedAt = new Date(read.fetchedAt).toISOString();
  const from = now.getTime();
  return {
    ...answer,
    status: read.status,
    point,
    run: { product: "MOSMIX_L", issuedAt: read.forecast.issuedAt, fetchedAt },
    hours: read.forecast.hours.filter((hour) => Date.parse(hour.time) >= from).slice(0, hours),
    sources: sources(point, fetchedAt),
  };
}
