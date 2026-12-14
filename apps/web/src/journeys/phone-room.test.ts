import { describe, expect, it } from "vitest";
import { phoneRouteRoom } from "./phone-room.ts";

describe("phoneRouteRoom", () => {
  it("keeps the route under the quick entries and above the dock", () => {
    const room = phoneRouteRoom({ height: 844, pillBottom: 76, entriesBottom: 132, floatTop: 550 });
    expect(room).toMatchObject({ top: 144, bottom: 306 });
  });

  it("takes the row of the quick entries over a raised sheet, but never the dock's", () => {
    const room = phoneRouteRoom({ height: 844, pillBottom: 76, entriesBottom: 132, floatTop: 290 });
    expect(room).toMatchObject({ top: 88, bottom: 566 });
    expect(844 - room.bottom).toBeLessThan(290);
  });
});
