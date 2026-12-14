import { describe, expect, it } from "vitest";
import { boardUrl } from "./board/board-client.ts";
import { journeysUrl } from "./journeys/journeys-client.ts";
import { networkUrl } from "./outlook/network-url.ts";
import { dayRibbonUrl } from "./playback/ribbon/use-day-ribbon.ts";
import { searchUrl } from "./search/search-client.ts";
import { statsUrl } from "./stats/stats-client.ts";

const MAP_AT = Date.parse("2026-11-13T16:41:00Z");
const AT = "at=2026-11-13T16%3A41%3A00.000Z";

/**
 * Every read whose answer depends on the API's present carries the instant the map shows, so a playback or the local
 * world never gets the answer for the API's own clock. Reads left without it (measured over a walk of the world):
 * the train detail (live store, the map's own source; `at` switches it to the recorded store and goes only with a
 * recorded instant), the statistics of whole past days, the model figures of the outlook tabs, the data status.
 */
describe("reads that depend on the present", () => {
  it("carry the map's instant", () => {
    expect(searchUrl("ice 5", "en", MAP_AT)).toContain(AT);
    expect(
      statsUrl({ kind: "network" }, { from: "2026-11-13", to: "2026-11-13" }, true, MAP_AT),
    ).toContain(AT);
    expect(
      boardUrl({ stationId: "s", at: MAP_AT, back: 0, direction: "departures", minutes: 60 }, null),
    ).toContain(AT);
    expect(networkUrl(MAP_AT)).toContain(AT);
    expect(dayRibbonUrl("2026-11-13", MAP_AT)).toContain(AT);
    expect(
      journeysUrl({
        from: "a",
        to: "b",
        time: null,
        at: new Date(MAP_AT).toISOString(),
        arriveBy: false,
        categories: null,
        operator: null,
      }),
    ).toContain(AT);
  });
});
