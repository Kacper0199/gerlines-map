import { foldText } from "./fold.ts";
import { type SurvivorFacts, samePlaceGroups, survivorFirst } from "./same-place.ts";
import type { StationRow } from "./timetable-source.ts";

/** The stop places one station of `station_tier` is made of, the station's own among them. */
export interface StationMembers {
  readonly stationId: string;
  readonly memberIds: readonly string[];
}

export interface FoldedStations {
  readonly rows: readonly StationRow[];
  /** Left out stop places by id, each with the station that stands for it. */
  readonly sameAs: ReadonlyMap<string, string>;
  /** The rows a station's stop id is chosen among: `rows` and the stop places of one name joined into them. */
  readonly stopIdRows: readonly StationRow[];
}

function survivorFacts(row: StationRow, stations: ReadonlySet<string>): SurvivorFacts {
  return {
    id: row.stop_place_id,
    tierStation: stations.has(row.stop_place_id),
    trains: row.trains,
    inNewestFeed: row.in_newest_feed,
  };
}

/** Each station of `station_tier` counted over its stop places; a member of the station's own name goes to `sameAs`. */
function foldTiers(
  rows: readonly StationRow[],
  stations: readonly StationMembers[],
  sameAs: Map<string, string>,
): StationRow[] {
  const byId = new Map(rows.map((row) => [row.stop_place_id, row]));
  const folded = new Map<string, StationRow>();
  for (const { stationId, memberIds } of stations) {
    const station = byId.get(stationId);
    if (station === undefined) continue;
    const others = memberIds.flatMap((id) => (id === stationId ? [] : (byId.get(id) ?? [])));
    if (others.length === 0) continue;
    folded.set(stationId, {
      ...station,
      trains: others.reduce((sum, member) => sum + member.trains, station.trains),
      lines: [station, ...others].flatMap((member) => member.lines ?? []),
    });
    for (const member of others) {
      if (foldText(member.name) === foldText(station.name)) {
        sameAs.set(member.stop_place_id, stationId);
      }
    }
  }
  return rows.flatMap((row) =>
    sameAs.has(row.stop_place_id) ? [] : [folded.get(row.stop_place_id) ?? row],
  );
}

/** Stop places of one display name within 250 m as one row; the others go to `sameAs`. */
function foldSamePlaces(
  rows: readonly StationRow[],
  tierStations: ReadonlySet<string>,
  sameAs: Map<string, string>,
): StationRow[] {
  const joined = new Map<string, StationRow>();
  for (const group of samePlaceGroups(rows)) {
    const [first, ...others] = group.sort((a, b) =>
      survivorFirst(survivorFacts(a, tierStations), survivorFacts(b, tierStations)),
    );
    if (first === undefined || others.length === 0) continue;
    joined.set(first.stop_place_id, {
      ...first,
      trains: others.reduce((sum, other) => sum + other.trains, first.trains),
      lines: group.flatMap((member) => member.lines ?? []),
    });
    const gone = new Set(others.map((other) => other.stop_place_id));
    for (const [member, station] of sameAs) {
      if (gone.has(station)) sameAs.set(member, first.stop_place_id);
    }
    for (const id of gone) sameAs.set(id, first.stop_place_id);
  }
  return rows.flatMap((row) =>
    sameAs.has(row.stop_place_id) ? [] : [joined.get(row.stop_place_id) ?? row],
  );
}

/**
 * Counts a station over all its stop places, as its board and the station list do: Berlin Hbf is filed as two, one
 * with 1,682 trains and one with 21. A member shown with the station's own name is left out, so search names the
 * station once; a member with a name of its own (Frankfurt (Main) Hbf tief) stays. Stop places of one display name
 * within 250 m are one station too, members or not (Duisburg Hbf, whose second row runs no train of the reference day
 * `station_tier` is built from).
 */
export function foldStationMembers(
  rows: readonly StationRow[],
  stations: readonly StationMembers[],
): FoldedStations {
  const sameAs = new Map<string, string>();
  const kept = foldTiers(rows, stations, sameAs);
  const tierStations = new Set(stations.map(({ stationId }) => stationId));
  return { rows: foldSamePlaces(kept, tierStations, sameAs), sameAs, stopIdRows: kept };
}
