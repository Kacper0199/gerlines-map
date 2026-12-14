import { describe, expect, it } from "vitest";
import { TransitLeg } from "./journeys.ts";

const stop = {
  stopId: "de:11000:900003201",
  name: "Berlin Hbf",
  lat: 52.5251,
  lon: 13.3695,
  time: "2026-10-27T06:37:00Z",
  scheduledTime: "2026-10-27T06:37:00Z",
  track: "1",
  scheduledTrack: "1",
  cancelled: false,
};

const leg = {
  kind: "transit",
  category: "hsr",
  motisMode: "HIGHSPEED_RAIL",
  line: "29",
  tripNumber: "001503",
  headsign: "München Hbf",
  operator: "DB Fernverkehr AG",
  tripId: "20261027_07:26_de-DELFI_3448681418",
  realtime: false,
  cancelled: false,
  staySeated: false,
  from: stop,
  to: { ...stop, stopId: "de:09162:100", name: "München Hbf" },
  departure: "2026-10-27T06:37:00Z",
  arrival: "2026-10-27T10:41:00Z",
  scheduledDeparture: "2026-10-27T06:37:00Z",
  scheduledArrival: "2026-10-27T10:41:00Z",
  durationS: 14_640,
};

describe("TransitLeg", () => {
  it("carries the product of the leg's train, null when none is known, and reads an older leg without it", () => {
    expect(TransitLeg.parse({ ...leg, product: "ICE" }).product).toBe("ICE");
    expect(TransitLeg.parse({ ...leg, product: null }).product).toBeNull();
    expect(TransitLeg.parse(leg)).not.toHaveProperty("product");
  });

  it("refuses an empty product", () => {
    expect(TransitLeg.safeParse({ ...leg, product: " " }).success).toBe(false);
  });
});
