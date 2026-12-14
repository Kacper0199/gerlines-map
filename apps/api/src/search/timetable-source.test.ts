import { describe, expect, it } from "vitest";
import {
  canonicalTrains,
  type LineRow,
  lineRecordOf,
  type TrainRow,
  tripProductRecordsOf,
  tripRunsOf,
} from "./timetable-source.ts";

const ROW: TrainRow = {
  trip_key: "3448680724",
  service_date: "2026-10-25",
  short_name: "000603",
  category_code: "hsr",
  is_foreign: false,
  line: "28",
  product: "ICE",
  product_source: "gtfsde-static-fv",
  operator_id: "db-fernverkehr-ag",
  operator_name: "DB Fernverkehr AG",
  first_departure_s: 51_480,
  last_arrival_s: 70_000,
  origin_id: "4eda9b92-2ddf-5610-b59b-ed665a8b2610",
  origin_name: "Hamburg-Altona",
  destination_id: "17d45fba-4bcb-58e1-8162-11a19164dbac",
  destination_name: "München Hbf",
};

describe("tripRunsOf", () => {
  it("maps every trip key of a day to the record of its run, a train filed twice included", () => {
    const twin = { ...ROW, trip_key: "3448680720" };
    const rows = [
      ROW,
      twin,
      { ...ROW, trip_key: "9", short_name: null, line: null, product: null },
    ];
    const [train] = canonicalTrains(rows);
    const product = { name: "ICE", sourceId: "gtfsde-static-fv" };
    const run = { serviceDate: "2026-10-25", trainId: train?.id, product, firstDepartureS: 51_480 };
    expect(tripRunsOf(rows)).toEqual([
      { ...run, tripKey: "3448680724" },
      { ...run, tripKey: "3448680720" },
    ]);
  });

  it("gives a trip the product of its route's name from the timetable, and none without one", () => {
    const named = { ...ROW, line: "IC", product: null, product_source: null, category_code: "ld" };
    const bare = { ...ROW, product: null, product_source: null };
    expect(tripRunsOf([named])[0]?.product).toEqual({ name: "IC", sourceId: "delfi-gtfs" });
    expect(tripRunsOf([bare])[0]?.product).toBeNull();
  });
});

describe("tripProductRecordsOf", () => {
  it("keys each long-distance trip's product by its trip key, with the number and first departure to confirm it by", () => {
    expect(
      tripProductRecordsOf([
        {
          trip_key: "3448681418",
          short_name: "001503",
          product: "ICE",
          source_id: "gtfsde-static-fv",
          first_departure_s: 26_760,
        },
        {
          trip_key: "3448681419",
          short_name: null,
          product: " ",
          source_id: "delfi-gtfs",
          first_departure_s: 0,
        },
      ]),
    ).toEqual([
      {
        tripKey: "3448681418",
        trainNumber: "1503",
        firstDepartureS: 26_760,
        product: { name: "ICE", sourceId: "gtfsde-static-fv" },
      },
    ]);
  });
});

describe("lineRecordOf", () => {
  const LINE: LineRow = {
    operator_id: "db-fernverkehr-ag",
    operator_name: "DB Fernverkehr AG",
    line: "11",
    product: "ICE",
    category_code: "hsr",
    trains: 22,
    west: 7.1,
    south: 47.9,
    east: 13.4,
    north: 52.6,
  };

  it("keeps a DB long-distance line named by a bare number, ICE 11", () => {
    expect(lineRecordOf(LINE)).toEqual({
      id: "db-fernverkehr-ag:11",
      line: "11",
      productName: "ICE",
      category: "hsr",
      operator: "DB Fernverkehr AG",
      trainsToday: 22,
      bbox: [7.1, 47.9, 13.4, 52.6],
    });
  });

  it("keeps a named line and drops a name without a digit, which is a product such as IC", () => {
    expect(lineRecordOf({ ...LINE, line: "RE1", category_code: "rfast" })?.line).toBe("RE1");
    expect(lineRecordOf({ ...LINE, line: "IC", category_code: "ld" })).toBeNull();
    expect(lineRecordOf({ ...LINE, line: "  " })).toBeNull();
  });
});
