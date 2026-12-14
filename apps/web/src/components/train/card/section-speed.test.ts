import { describe, expect, it } from "vitest";
import type { SelectionStops } from "../../../motion/protocol.ts";
import type { ProfileCardSubject } from "../../../profile/subject.ts";
import { sectionMetres, sectionSpeed } from "./section-speed.ts";

const SUBJECT: ProfileCardSubject = {
  number: "693",
  category: "hsr",
  operatorId: null,
  stops: ["Leipzig Hbf", "Erfurt Hbf"].map((name, index) => ({
    stopPlaceId: `stop-${index}`,
    name,
    times: [1000 + index * 2400],
    cancelled: false,
  })),
};

const SELECTION: SelectionStops = {
  vertices: Float32Array.of(0, 40),
  metres: Float64Array.of(500, 120_500),
  firstStop: 0,
  arrivals: Float64Array.of(1000, 3400),
  departures: Float64Array.of(1000, 3400),
  cancelled: Uint8Array.of(0, 0),
};

describe("sectionMetres", () => {
  it("is the track between the two stops of the drawn route", () => {
    expect(sectionMetres(SUBJECT, SELECTION, 0)).toBe(120_000);
  });

  it("is null without a placed route, behind its end and for a route of other stops", () => {
    expect(sectionMetres(SUBJECT, null, 0)).toBeNull();
    expect(sectionMetres(SUBJECT, SELECTION, 1)).toBeNull();
    expect(
      sectionMetres(SUBJECT, { ...SELECTION, arrivals: Float64Array.of(1000, 9000) }, 0),
    ).toBeNull();
  });
});

describe("sectionSpeed", () => {
  it("counts a minute on top of the whole minutes and rounds down to 5 km/h", () => {
    expect(sectionSpeed({ runSeconds: 2400 }, 120_000)).toEqual({
      kind: "known",
      atLeastKmh: 175,
    });
  });

  it("says nothing about few runs or a run of less than three minutes", () => {
    expect(sectionSpeed({ runSeconds: null }, 120_000)).toEqual({ kind: "few" });
    expect(sectionSpeed({ runSeconds: 120 }, 2000)).toEqual({ kind: "short" });
  });
});
