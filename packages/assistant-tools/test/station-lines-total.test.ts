import { describe, expect, it } from "vitest";
import { IdLedger } from "../src/ledger.ts";
import { stationSummary } from "../src/tools/find.ts";

const station = {
  kind: "station" as const,
  id: "30a23232-6791-5f12-b051-9eeb831b14e8",
  name: "Beispielstadt Hbf",
  lon: 8.6,
  lat: 50.1,
  eva: 1234567,
  dhid: "de:06412:10",
  lines: Array.from({ length: 24 }, (_, n) => `RB${n + 1}`),
  trainsToday: 12,
};

describe("the lines of a station summary", () => {
  it("counts the lines the API left out in linesTotal", () => {
    const summary = stationSummary({ ...station, linesOmitted: 26 }, new IdLedger());
    expect(summary.linesTotal).toBe(50);
  });

  it("counts only the chips of an answer made before the field existed", () => {
    expect(stationSummary(station, new IdLedger()).linesTotal).toBe(24);
  });
});
