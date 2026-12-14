// @vitest-environment happy-dom
import { changeLocale } from "@gerlines/i18n";
import type { DayRibbon } from "@gerlines/schema/day-ribbon";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { RibbonNotes } from "./DayRibbon.tsx";

const ribbon: DayRibbon = {
  date: "2026-11-13",
  at: "2026-11-13T00:40:00.000Z",
  start: "2026-11-12T23:00:00.000Z",
  stepSeconds: 900,
  quarters: new Array(96).fill(null),
  elapsed: 3,
  recorded: 3,
  marks: [],
  warningsRecorded: true,
  warningsCredit: "Quelle: Deutscher Wetterdienst",
};

afterEach(async () => {
  cleanup();
  await changeLocale("en", { persist: false });
});

const notes = () => document.querySelector("[data-slot=ribbon-notes]")?.textContent ?? "";

describe("the credit of the warnings under the ribbon", () => {
  it.each([
    ["en", "Source: Deutscher Wetterdienst"],
    ["pl", "Źródło: Deutscher Wetterdienst"],
    ["de", "Quelle: Deutscher Wetterdienst"],
  ] as const)("is in the language of the page (%s)", async (locale, line) => {
    await changeLocale(locale, { persist: false });
    render(<RibbonNotes held={{ phase: "ready", answer: ribbon }} hint={null} />);
    expect(notes()).toContain(line);
    if (locale !== "de") expect(notes()).not.toContain("Quelle");
  });
});

describe("the highest figures of the day", () => {
  it("sit in the info tip and say what they count", () => {
    const quarters = new Array(96).fill(null);
    quarters[0] = { running: 2100, measured: 2000, late: 200 };
    quarters[1] = { running: 2726, measured: 1000, late: 540 };
    render(<RibbonNotes held={{ phase: "ready", answer: { ...ribbon, quarters } }} hint={null} />);
    expect(notes()).not.toContain("2,726");
    fireEvent.click(screen.getByRole("button", { name: "About these figures" }));
    expect(document.querySelector("[data-slot=ribbon-about]")?.textContent).toContain(
      "Highest of the day: 2,726 trains at once, at most 54% late",
    );
  });
});
