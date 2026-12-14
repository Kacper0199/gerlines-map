import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { z } from "zod";
import { LineProfile, LineTrips } from "./line-runs.ts";
import { LineDetail, LinesAnswer } from "./lines.ts";
import { RunningTrains, StationsAnswer } from "./pickers.ts";
import { NEUTRAL_CAUSE_CODE } from "./signals.ts";
import { StationBoard } from "./station-board.ts";

const EXAMPLES: Readonly<Record<string, z.ZodType>> = {
  "line-profile.json": LineProfile,
  "line-trips.json": LineTrips,
  "line.json": LineDetail,
  "lines.json": LinesAnswer,
  "running-trains.json": RunningTrains,
  "station-board-arrivals.json": StationBoard,
  "station-board.json": StationBoard,
  "stations.json": StationsAnswer,
};
const folder = new URL("../examples/", import.meta.url);
const textOf = (name: string) => readFileSync(new URL(name, folder), "utf8");

describe("example answers", () => {
  it("are the ones listed here", () => {
    expect(readdirSync(folder).sort()).toEqual(Object.keys(EXAMPLES).sort());
  });

  it.each(Object.entries(EXAMPLES))(
    "%s keeps its contract and holds no other field",
    (name, contract) => {
      const example: unknown = JSON.parse(textOf(name));
      expect(contract.parse(example)).toEqual(example);
    },
  );

  it("hold no cause that involves persons", () => {
    for (const name of Object.keys(EXAMPLES))
      expect(textOf(name)).not.toContain(NEUTRAL_CAUSE_CODE);
  });
});
