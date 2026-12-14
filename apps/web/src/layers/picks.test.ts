import type { MapWarning, MapWork } from "@gerlines/schema/map-data";
import { describe, expect, it } from "vitest";
import { warningPickOf, worksPickOf } from "./picks.ts";

const warning = (id: string, level: number) => ({ id, level }) as unknown as MapWarning;
const work = (id: string, kind: "works" | "disruption", severe: boolean) =>
  ({ id, kind, severe }) as unknown as MapWork;

const PICK = { ids: ["a", "b"], lng: 8.8, lat: 53.1 };

describe("warningPickOf", () => {
  it("shows the pressed warnings as the answer of the moment has them, not as they were pressed", () => {
    const pressed = { warnings: [warning("a", 2), warning("b", 3), warning("c", 1)] };
    const later = { warnings: [warning("a", 4), warning("c", 1)] };
    expect(warningPickOf(PICK, pressed)?.warnings.map((entry) => entry.id)).toEqual(["a", "b"]);
    const shown = warningPickOf(PICK, later);
    expect(shown?.warnings).toEqual([later.warnings[0]]);
    expect(shown).toMatchObject({ lng: 8.8, lat: 53.1 });
  });

  it("has no card once none of the pressed warnings is left, or without an answer or a press", () => {
    expect(warningPickOf(PICK, { warnings: [warning("c", 1)] })).toBeNull();
    expect(warningPickOf(PICK, null)).toBeNull();
    expect(warningPickOf(null, { warnings: [warning("a", 1)] })).toBeNull();
  });
});

describe("worksPickOf", () => {
  it("lists what is left of the pressed notices, disruptions and severe ones first, up to the limit", () => {
    const answer = {
      notices: [
        work("a", "works", false),
        work("b", "disruption", false),
        work("c", "works", true),
        work("d", "disruption", true),
        work("z", "disruption", true),
      ],
    };
    const pick = { ids: ["a", "b", "c", "d", "gone"], lng: 1, lat: 2 };
    expect(worksPickOf(pick, answer, 12)?.notices.map((entry) => entry.id)).toEqual([
      "d",
      "b",
      "c",
      "a",
    ]);
    expect(worksPickOf(pick, answer, 2)?.notices.map((entry) => entry.id)).toEqual(["d", "b"]);
  });

  it("has no card when the notices are gone or the layer has no answer", () => {
    expect(worksPickOf(PICK, { notices: [] }, 12)).toBeNull();
    expect(worksPickOf(PICK, null, 12)).toBeNull();
    expect(worksPickOf(null, { notices: [work("a", "works", false)] }, 12)).toBeNull();
  });
});
