import { SectionFastest } from "@gerlines/schema/section-speed";
import { describe, expect, it } from "vitest";
import { sectionFastest, sectionSpan } from "./section-fastest.ts";

const SECTION = {
  from: "00000000-0000-4000-8000-000000000001",
  to: "00000000-0000-4000-8000-000000000002",
};
const AT = Date.parse("2026-11-13T16:00:00Z");

describe("sectionFastest", () => {
  const span = sectionSpan("2026-11-13");

  it("reads the 28 service days up to the shown one", () => {
    expect(span).toEqual({ from: "2026-10-17", to: "2026-11-13" });
  });

  it("serves the run time from 20 runs on", () => {
    const read = { runs: 20, days: 1, runSeconds: 720, sourceIds: [] };
    const answer = sectionFastest(SECTION, AT, span, read);
    expect(SectionFastest.parse(answer).runSeconds).toBe(720);
    const few = sectionFastest(SECTION, AT, span, { ...read, runs: 19 });
    expect(SectionFastest.parse(few)).toMatchObject({ runs: 19, runSeconds: null });
  });

  it("refuses a run time of too few runs in the contract", () => {
    const answer = sectionFastest(SECTION, AT, span, {
      runs: 20,
      days: 1,
      runSeconds: 720,
      sourceIds: [],
    });
    expect(SectionFastest.safeParse({ ...answer, runs: 4 }).success).toBe(false);
  });
});
