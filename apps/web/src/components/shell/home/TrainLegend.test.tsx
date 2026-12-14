// @vitest-environment happy-dom
import { copyFor } from "@gerlines/i18n";
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DataStatus } from "../../../motion/protocol.ts";
import { legendEntries } from "./legend-model.ts";
import { LegendGrid } from "./TrainLegend.tsx";

const STATUS: DataStatus = {
  state: "recorded",
  dataTimeMs: 1_760_970_000_000,
  trips: 100,
  realtime: 40,
  untracked: 10,
  counts: { hsr: 190, ld: 72, night: 0, rfast: 679, reg: 1001, sbahn: 931, foreign: 164 },
  delayCounts: { ok: 60, minor: 10, major: 5, severe: 1, none: 19, foreign: 5 },
  error: undefined,
};

/** A list laid out `listPx` wide, each row 40 px around its name, each name 8 px a letter on one line. */
function laidOut(listPx: number) {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.dataset.slot === "train-legend" ? listPx : 0;
  });
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return 8 * (this.textContent ?? "").length;
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    const width = this.dataset.slot === "legend-name" ? 60 : 100;
    return { width, height: 20, top: 0, left: 0, right: width, bottom: 20, x: 0, y: 0 } as DOMRect;
  });
}

function legend(language: "de" | "en") {
  const entries = legendEntries(
    { colourMode: "category", status: STATUS, hiddenCategories: [], hiddenOperatorGroups: [] },
    copyFor(language),
  );
  render(<LegendGrid entries={entries} label="Legend" />);
  return document.querySelector("[data-slot=train-legend]") as HTMLElement;
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("LegendGrid", () => {
  it("stands in one column where two would break a German name, in two where they fit", () => {
    laidOut(342);
    const german = legend("de");
    expect(german.dataset.columns).toBe("1");
    expect(german.style.gridTemplateRows).toBe("repeat(7, auto)");
    cleanup();
    const english = legend("en");
    expect(english.dataset.columns).toBe("2");
    expect(english.style.gridTemplateRows).toBe("repeat(4, auto)");
  });

  it("keeps the German in two columns in a panel wide enough", () => {
    laidOut(384);
    expect(legend("de").dataset.columns).toBe("2");
  });
});
