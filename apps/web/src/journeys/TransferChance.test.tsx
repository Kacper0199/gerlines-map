import type { TransferSuccess } from "@gerlines/schema/outlooks";
import { describe, expect, it } from "vitest";
import { shownChance, transferUrl } from "./TransferChance.tsx";

const QUESTION = {
  plannedMinutes: 9,
  from: "long_distance",
  to: "regional",
  stopId: "de:05315:11201",
} as const;

const answer = (over: object = {}): TransferSuccess =>
  ({
    available: true,
    reason: null,
    model: { state: "may_be_shown" },
    sources: [],
    artefact: null,
    table: { window: { firstDay: "2025-11-01", lastDay: "2026-10-31" } },
    lookup: { chance: 0.834, reason: null },
    ...over,
  }) as unknown as TransferSuccess;

describe("the transfer chance", () => {
  it("asks for the station by its stop id and nothing for a station without one", () => {
    expect(transferUrl(QUESTION)).toBe(
      "/api/v1/forecasts/transfer?planned=9&from=long_distance&to=regional&stop=de%3A05315%3A11201",
    );
    expect(transferUrl({ ...QUESTION, stopId: null })).toBeNull();
  });

  it("is shown in whole numbers of 100 with the days behind it", () => {
    expect(shownChance(answer())).toEqual({
      outOf100: 83,
      firstDay: "2025-11-01",
      lastDay: "2026-10-31",
      sources: [],
    });
  });

  it("is nothing for a cell, a producer or a file that may not be shown", () => {
    expect(shownChance(answer({ lookup: { chance: null, reason: "not_shown" } }))).toBeNull();
    expect(shownChance(answer({ lookup: null }))).toBeNull();
    expect(shownChance(answer({ model: { state: "collecting" } }))).toBeNull();
    expect(shownChance(answer({ available: false, table: null }))).toBeNull();
  });
});
