// @vitest-environment happy-dom
import { changeLocale } from "@gerlines/i18n";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { currentSection } from "../components/train/card/DepthSections.tsx";
import { buildCardModel } from "../components/train/model.ts";
import { MINUTE, T0, testDetail } from "../components/train/test-detail.ts";
import type { Figures, ProfileLeg } from "./model.ts";
import { ProfileStrip } from "./ProfileStrip.tsx";

const known = (meanGainS: number): Figures => ({
  status: "known",
  runs: 30,
  medianGainS: 0,
  p80GainS: 0,
  meanGainS,
  losing: 0,
  gaining: 0,
});
const MISSING: Figures = { status: "missing", runs: 1, reason: "too_few_runs" };
const NAMES = ["Berlin Hbf", "Berlin-Spandau", "Stendal Hbf", "Wolfsburg Hbf", "Hannover Hbf"];

function legs(train: readonly Figures[]): ProfileLeg[] {
  return train.map((figures, index) => ({
    index,
    from: NAMES[index] as string,
    to: NAMES[index + 1] as string,
    fromVertex: null,
    toVertex: null,
    train: figures,
    all: known(0),
  }));
}

function strip(train: readonly Figures[], current: number | null = 1) {
  return render(
    <ProfileStrip
      legs={legs(train)}
      quantile="minutes"
      theme="dark"
      current={current}
      unit="min"
      locale="en-GB"
    />,
  );
}

afterEach(async () => {
  cleanup();
  await changeLocale("en", { persist: false });
});

describe("ProfileStrip", () => {
  it("draws one bar a section, up for time lost, down for time made up, all trains where this one has too few runs", () => {
    strip([known(60), known(180), known(-120), MISSING]);
    const bars = [...document.querySelectorAll("[data-leg]")].map((cell) =>
      cell.querySelector("[data-bar]")?.getAttribute("data-bar"),
    );
    expect(bars).toEqual(["up", "up", "down", "up"]);
    const last = document.querySelector('[data-leg="3"] [data-bar]');
    expect(last?.getAttribute("data-basis")).toBe("all");
  });

  it("names the strip after all trains when this train has runs enough on no section", () => {
    strip([MISSING, MISSING, MISSING, MISSING]);
    expect(
      screen.getByRole("figure", { name: "All trains, minutes lost or made up" }),
    ).toBeTruthy();
    cleanup();
    strip([known(60), MISSING, MISSING, MISSING]);
    expect(
      screen.getByRole("figure", { name: "Time lost and made up along the line, in minutes" }),
    ).toBeTruthy();
  });

  it("marks the section the train is on and mutes the ones behind it", () => {
    strip([known(60), known(180), known(-120), known(0)], 2);
    const cells = [...document.querySelectorAll<HTMLElement>("[data-leg]")];
    expect(cells.map((cell) => cell.dataset.current ?? "")).toEqual(["", "", "true", ""]);
    expect(cells.map((cell) => cell.className.includes("opacity-45"))).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });

  it("says in words where the train loses the most and where it makes up the most", () => {
    strip([known(60), known(180), known(-120), known(0)]);
    const figure = screen.getByRole("figure", {
      name: "Time lost and made up along the line, in minutes",
    });
    expect(figure.textContent).toContain(
      "Loses most between Berlin-Spandau and Stendal Hbf: 3 min",
    );
    expect(figure.textContent).toContain(
      "Makes up most between Stendal Hbf and Wolfsburg Hbf: 2 min",
    );
    expect(figure.textContent).toContain("Berlin Hbf");
    expect(figure.textContent).toContain("Hannover Hbf");
  });

  it("says so when no section stands out, and words it in German and Polish", async () => {
    strip([known(20), known(-30), MISSING, known(0)]);
    expect(
      screen.getByText(/No section where it typically loses or makes up a minute/),
    ).toBeTruthy();
    cleanup();
    await changeLocale("de", { persist: false });
    strip([known(60), known(180), known(-120), known(0)]);
    expect(
      screen.getByText("Verliert am meisten zwischen Berlin-Spandau und Stendal Hbf: 3 min"),
    ).toBeTruthy();
    cleanup();
    await changeLocale("pl", { persist: false });
    strip([known(60), known(180), known(-120), known(0)]);
    expect(
      screen.getByText("Najwięcej odrabia między Stendal Hbf a Wolfsburg Hbf: 2 min"),
    ).toBeTruthy();
  });
});

describe("ProfileStrip axis", () => {
  it("names the top of the axis time lost and the bottom time made up, in both measures", () => {
    for (const quantile of ["shares", "minutes"] as const) {
      render(
        <ProfileStrip
          legs={legs([known(60), known(-120)])}
          quantile={quantile}
          theme="dark"
          current={null}
          unit="min"
          locale="en-GB"
        />,
      );
      const ends = [...document.querySelectorAll("[data-slot=profile-axis-end]")].map(
        (end) => end.textContent,
      );
      expect(ends).toEqual(["Time lost", "Time made up"]);
      cleanup();
    }
  });
});

describe("currentSection", () => {
  it("is the place of the stop the train left, the stop it stands at, and nothing once it has arrived", () => {
    expect(currentSection(buildCardModel(testDetail(), T0 + 30 * MINUTE))).toBe(1);
    const standing = testDetail({ progress: { lastPassedIndex: null, nextIndex: 0 } });
    expect(currentSection(buildCardModel(standing, T0 - 5 * MINUTE))).toBe(0);
    const arrived = testDetail({ progress: { lastPassedIndex: 4, nextIndex: null } });
    expect(currentSection(buildCardModel(arrived, T0 + 110 * MINUTE))).toBeNull();
    expect(currentSection(buildCardModel(testDetail({ cancelled: true }), T0))).toBeNull();
  });
});
