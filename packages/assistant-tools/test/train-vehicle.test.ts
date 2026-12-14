import { readFileSync } from "node:fs";
import { TrainDetail } from "@gerlines/schema";
import { describe, expect, it } from "vitest";
import { IdLedger } from "../src/ledger.ts";
import { trainData } from "../src/tools/train-status.ts";

const RECORDED = JSON.parse(
  readFileSync(new URL("./fixtures/train-typical.json", import.meta.url), "utf-8"),
) as { exchanges: { body: unknown }[] };
const DETAIL = TrainDetail.parse(RECORDED.exchanges[0]?.body);

const VEHICLE = {
  seriesId: "db-412",
  seriesName: "ICE 4",
  br: "412",
  variant: null,
  units: null,
  cars: null,
  lengthMetres: null,
  layer: "L2" as const,
  confidence: 0.7,
  source: "wikipedia-de-ice-linien",
  sourceName: "Wikipedia (de), Liste der Intercity-Express-Linien",
};

function vehicleOf(vehicle: TrainDetail["vehicle"]) {
  return trainData({ ...DETAIL, vehicle }, new IdLedger(), { limit: 5 }).vehicle;
}

describe("train_status vehicle", () => {
  it("tells the model when the fleet rule is carried over from the timetable that ended", () => {
    expect(vehicleOf({ ...VEHICLE, ruleEnded: "2026-12-12" })).toMatchObject({
      series: "ICE 4",
      layer: "L2",
      confidencePercent: 70,
      ruleEnded: "2026-12-12",
    });
  });

  it("leaves the field out while the rule is in force", () => {
    expect(vehicleOf({ ...VEHICLE, confidence: 0.8 })).not.toHaveProperty("ruleEnded");
  });
});
