/** The made-up places, times and credit every invented answer of the tests shares. */
export const INVENTED_STATION = {
  id: "00000000-0000-4000-8000-00000000e2e1",
  name: "Musterstadt Hbf",
  lon: 8.76,
  lat: 50.16,
} as const;

export const BEISPIELHEIM = {
  stopPlaceId: "00000000-0000-4000-8000-00000000e2e2",
  name: "Beispielheim",
};
export const TESTHAUSEN = {
  stopPlaceId: "00000000-0000-4000-8000-00000000e2e3",
  name: "Testhausen",
};

/** The recorded regional train, the one part of the lists that is not invented: a click on it opens its card. */
export const RECORDED_TRAIN = "92cf83d1-72c1-5728-ba4c-90d2306f4ff7";
export const DAY = "2026-10-25";
export const VERSION = "invented";
export const MADE_AT = "2026-10-25T15:00:00Z";
export const CREDIT = "Invented test data";

export const iso = (ms: number) => new Date(ms).toISOString();

export function atOf(url: URL): number {
  const asked = Date.parse(url.searchParams.get("at") ?? MADE_AT);
  return Number.isNaN(asked) ? Date.parse(MADE_AT) : asked;
}

/**
 * Names as long as the longest real ones (60 characters for a station, 61 for an operator), for the flows that must
 * fit them: a station with the board, signals and figures of Musterstadt Hbf, whose trains run to a place as long,
 * and a line RE 98 of a long-named operator through it.
 */
export const LONG_STATION = {
  stopPlaceId: "00000000-0000-4000-8000-00000000e2e6",
  name: "Oberbeispielbach-Testfelden Nord (Kreis Musterstadt) Bahnhof",
};
export const LONG_END = {
  stopPlaceId: "00000000-0000-4000-8000-00000000e2e7",
  name: "Unterwiesenbach-Musterhausen Gewerbegebiet Süd (Kr Testheim)",
};
export const LONG_OPERATOR = {
  id: "musterlaendische-evg",
  name: "Musterländische Eisenbahnverkehrsgesellschaft Beispieltal mbH",
};

/** The same answer with every string that names one thing of the map named as the other, at any depth. */
export function renamed<T>(value: T, names: ReadonlyMap<string, string>): T {
  return JSON.parse(JSON.stringify(value), (_key, field: unknown) =>
    typeof field === "string" ? (names.get(field) ?? field) : field,
  ) as T;
}
