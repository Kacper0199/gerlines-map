// @vitest-environment happy-dom
import { changeLocale } from "@gerlines/i18n";
import type { StatsSummary } from "@gerlines/schema/stats";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { keepLastWord, RankTable } from "./RankTable.tsx";

const summary = (punctual6: number, cancelledShare: number, meanDelayS: number) =>
  ({ punctual6, cancelledShare, meanDelayS }) as StatsSummary;

const ROWS = [
  { id: "a", name: "Aachen Hbf", summary: summary(0.9, 0.02, 60) },
  { id: "b", name: "Berlin Friedrichsfelde Ost", summary: summary(0.8, 0.12, 33) },
];

beforeEach(async () => {
  await changeLocale("en");
});
afterEach(cleanup);

function heads() {
  return screen.getAllByRole("columnheader").map((head) => ({
    sort: head.getAttribute("aria-sort"),
    marks: head.querySelectorAll("[data-slot=sort-mark]").length,
  }));
}

function names() {
  return screen
    .getAllByRole("rowheader")
    .map((head) => head.textContent?.replaceAll("\u00a0", " "));
}

describe("sorting", () => {
  it("keeps a mark in every head whichever column is sorted, so sorting adds nothing to a head", () => {
    render(<RankTable caption="Stations" nameHead="Station" rows={ROWS} onOpen={() => {}} />);
    expect(heads()).toEqual([
      { sort: "none", marks: 1 },
      { sort: "ascending", marks: 1 },
      { sort: "none", marks: 1 },
      { sort: "none", marks: 1 },
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Cancelled" }));
    expect(heads()).toEqual([
      { sort: "none", marks: 1 },
      { sort: "none", marks: 1 },
      { sort: "descending", marks: 1 },
      { sort: "none", marks: 1 },
    ]);
  });

  it("orders the rows by the head pressed, the worst first", () => {
    render(<RankTable caption="Stations" nameHead="Station" rows={ROWS} onOpen={() => {}} />);
    expect(names()).toEqual(["Berlin Friedrichsfelde Ost", "Aachen Hbf"]);
    fireEvent.click(screen.getByRole("button", { name: "Mean" }));
    expect(names()).toEqual(["Aachen Hbf", "Berlin Friedrichsfelde Ost"]);
  });

  it("names each head by its label alone and offers the sort as its description", () => {
    render(<RankTable caption="Stations" nameHead="Station" rows={ROWS} onOpen={() => {}} />);
    const cancelled = screen.getByRole("button", { name: "Cancelled" });
    expect(cancelled.getAttribute("title")).toBe("Sort by Cancelled");
  });

  it("marks station names as German, so a long one hyphenates by German rules", () => {
    render(
      <RankTable
        caption="Stations"
        nameHead="Station"
        nameLang="de"
        rows={ROWS}
        onOpen={() => {}}
      />,
    );
    expect(screen.getByRole("button", { name: "Aachen Hbf" }).getAttribute("lang")).toBe("de");
  });
});

describe("station names", () => {
  it("lets the name column take the free width, the numbers only as wide as they need", () => {
    render(<RankTable caption="Stations" nameHead="Station" rows={ROWS} onOpen={() => {}} />);
    const cols = [...document.querySelectorAll("col")].map((col) => col.className);
    expect(cols).toEqual(["", "w-px", "w-px", "w-px"]);
  });

  it("keeps a short last word such as Hbf or Ost with the word before when the name has another place to wrap", () => {
    expect(keepLastWord("Berlin Friedrichsfelde Ost")).toBe("Berlin Friedrichsfelde Ost");
    expect(keepLastWord("Frankfurt (Main) Hbf")).toBe("Frankfurt (Main) Hbf");
    expect(keepLastWord("Mönchengladbach Hbf")).toBe("Mönchengladbach Hbf");
    expect(keepLastWord("Köln Messe/Deutz")).toBe("Köln Messe/Deutz");
    expect(keepLastWord("Dresden Neustadt Bahnhof")).toBe("Dresden Neustadt Bahnhof");
    expect(keepLastWord("Mecklenburg-Western Pomerania")).toBe("Mecklenburg-Western Pomerania");
  });

  it("shows the name with the joined last word", () => {
    render(<RankTable caption="Stations" nameHead="Station" rows={ROWS} onOpen={() => {}} />);
    const button = screen.getByRole("button", { name: /^Berlin Friedrichsfelde.Ost$/ });
    expect(button.textContent).toBe("Berlin Friedrichsfelde Ost");
  });
});

describe("column widths", () => {
  it("sizes each number column by its widest value of all rows, folded ones too, so sorting never moves a column", () => {
    const many = Array.from({ length: 10 }, (_, index) => ({
      id: `s${index}`,
      name: `Station ${index}`,
      summary: summary(0.5 + index / 100, 0.01, index === 9 ? 5_400 : 60),
    }));
    render(<RankTable caption="Stations" nameHead="Station" rows={many} onOpen={() => {}} />);
    const keepers = [...document.querySelectorAll("[data-slot=width-keeper]")];
    expect(keepers.map((keeper) => keeper.getAttribute("aria-hidden"))).toEqual([
      "true",
      "true",
      "true",
    ]);
    expect(keepers[2]?.textContent?.replaceAll(" ", " ")).toBe("1 h 30 min");
    expect(screen.getAllByRole("row")).toHaveLength(9);
  });
});

describe("emphasis", () => {
  function strong() {
    return screen
      .getAllByRole("row")
      .slice(1)
      .map((row) =>
        [...row.querySelectorAll("td")].map(
          (cell) => cell.getAttribute("data-emphasis") === "true",
        ),
      );
  }

  it("sets the sorted column in bold ink and the others muted, On time when sorted by name", () => {
    render(<RankTable caption="Stations" nameHead="Station" rows={ROWS} onOpen={() => {}} />);
    expect(strong()).toEqual([
      [true, false, false],
      [true, false, false],
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Mean" }));
    expect(strong()).toEqual([
      [false, false, true],
      [false, false, true],
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Cancelled" }));
    expect(strong()[0]).toEqual([false, true, false]);
    fireEvent.click(screen.getByRole("button", { name: "Station" }));
    expect(strong()[0]).toEqual([true, false, false]);
  });
});
