import { describe, expect, it } from "vitest";
import {
  CI_SECONDS,
  dealParts,
  parsePart,
  partSeconds,
  viewportsInPart,
} from "../e2e/support/parts.ts";
import { VIEWPORTS, type Viewport } from "../e2e/support/viewports.ts";

/** The step that runs the suite in CI stops after 32 minutes; a part is planned well inside it. */
const PART_BUDGET_SECONDS = 20 * 60;
const CI_PARTS = 4;

const runsOf = (viewports: readonly Viewport[]) =>
  viewports.flatMap((viewport) => viewport.specs.map((spec) => `${viewport.name} ${spec}`));

describe("the end-to-end parts", () => {
  it.each([1, 2, 3, 4])("deal every spec of every viewport to exactly one of %i parts", (total) => {
    const dealt = Array.from({ length: total }, (_, i) =>
      runsOf(viewportsInPart(VIEWPORTS, { index: i + 1, total })),
    );
    expect(dealt.flat().sort()).toEqual(runsOf(VIEWPORTS).sort());
    for (const part of dealt) expect(part.length).toBeGreaterThan(0);
  });

  it("keeps each CI part well inside the step's 32 minutes, and the parts within a spec of each other", () => {
    const loads = partSeconds(VIEWPORTS, CI_PARTS);
    const longestSpec = Math.max(
      ...Object.values(CI_SECONDS).flatMap((specs) => Object.values(specs)),
    );
    for (const load of loads) expect(load).toBeLessThan(PART_BUDGET_SECONDS);
    expect(Math.max(...loads) - Math.min(...loads)).toBeLessThanOrEqual(longestSpec);
  });

  it("keeps the longest CI part within 1.3 times the shortest", () => {
    const loads = partSeconds(VIEWPORTS, CI_PARTS);
    expect(Math.max(...loads) / Math.min(...loads)).toBeLessThanOrEqual(1.3);
  });

  it("times every spec the viewports run, so no part is dealt on a guess", () => {
    const untimed = runsOf(VIEWPORTS).filter((run) => {
      const [project, spec] = run.split(" ") as [string, string];
      return CI_SECONDS[project]?.[spec] === undefined;
    });
    expect(untimed).toEqual([]);
  });

  it("times only specs the viewports run", () => {
    const runs = new Set(runsOf(VIEWPORTS));
    const timed = Object.entries(CI_SECONDS).flatMap(([project, specs]) =>
      Object.keys(specs).map((spec) => `${project} ${spec}`),
    );
    expect(timed.filter((run) => !runs.has(run))).toEqual([]);
  });

  it("deals the same way every time, so each runner takes its own share", () => {
    expect([...dealParts(VIEWPORTS, CI_PARTS)]).toEqual([...dealParts([...VIEWPORTS], CI_PARTS)]);
  });

  it("reads the part as index over total and refuses anything else", () => {
    expect(parsePart(undefined)).toBeUndefined();
    expect(parsePart("")).toBeUndefined();
    expect(parsePart("2/3")).toEqual({ index: 2, total: 3 });
    for (const wrong of ["0/3", "4/3", "3", "a/b", "1/0", "1/3/4"]) {
      expect(() => parsePart(wrong)).toThrow(/E2E_PART/);
    }
  });
});
