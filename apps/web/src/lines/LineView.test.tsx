// @vitest-environment happy-dom
import { changeLocale } from "@gerlines/i18n";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetPanelStore, usePanelStore } from "../state/panel-store.ts";
import { initialState, useAppStore } from "../state/store.ts";
import { LineView } from "./LineView.tsx";
import { NO_LINE_DATA, useLineData } from "./line-data.ts";
import { openLine, resetLinesStore, useLinesStore } from "./store.ts";
import { LINE_FIXTURE } from "./test-fixtures.ts";

const { detail, profile, trips } = LINE_FIXTURE;
const clock = vi.hoisted(() => ({ now: 0 }));

vi.mock("./world-clock.ts", () => ({
  worldClock: { observe: () => undefined, read: () => clock.now },
  clockPinned: true,
  followMapClock: () => undefined,
}));

const retry = vi.fn();

function ready() {
  useLineData.setState({
    detail: { status: "ready", data: detail, retry },
    profile: { status: "ready", data: profile, retry },
    trips: { status: "ready", data: trips, retry },
    onMap: true,
  });
}

beforeEach(async () => {
  await changeLocale("en");
  clock.now = LINE_FIXTURE.nowMs;
  useAppStore.setState(initialState());
  resetPanelStore();
  resetLinesStore();
  useLineData.setState(NO_LINE_DATA);
  retry.mockClear();
  openLine(detail.line.id);
  for (const [name, value] of [
    ["clientWidth", 398],
    ["clientHeight", 520],
  ] as const) {
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get: () => value });
  }
});
afterEach(cleanup);

/** The left edge of a drawn section: its bar, or its flat line where it neither loses nor makes up time. */
function barLeft(section: Element): number {
  const shape = section.firstElementChild;
  return Number(shape?.getAttribute(shape.tagName === "line" ? "x1" : "x"));
}

describe("the line view", () => {
  it("names the line, where it runs and how much runs on it", () => {
    ready();
    render(<LineView />);
    const heading = screen.getByRole("heading", { level: 2 });
    expect(heading.textContent).toBe(detail.line.name);
    expect(
      screen.getByText(`${detail.line.termini[0].name} to ${detail.line.termini[1].name}`),
    ).toBeTruthy();
    expect(screen.getByText("Runs today", { selector: "dt" })).toBeTruthy();
    expect(screen.getByText(String(detail.line.tripsToday))).toBeTruthy();
  });

  it("names the ends of the direction shown, also of a direction that runs elsewhere than the line's ends", async () => {
    const user = userEvent.setup();
    const [out, back] = detail.directions;
    if (!out || !back) throw new Error("the example has two directions");
    const shortBack = { ...back, from: { ...back.from, name: "Köln Hbf" } };
    useLineData.setState({
      detail: { status: "ready", data: { ...detail, directions: [out, shortBack] }, retry },
      profile: { status: "ready", data: profile, retry },
      trips: { status: "ready", data: trips, retry },
      onMap: true,
    });
    render(<LineView />);
    expect(screen.getByText(`${out.from.name} to ${out.to.name}`)).toBeTruthy();
    const directions = within(screen.getByRole("radiogroup", { name: "Direction" }));
    await user.click(directions.getByRole("radio", { name: `To ${back.to.name}` }));
    expect(screen.getByText(`Köln Hbf to ${back.to.name}`)).toBeTruthy();
  });

  it("runs the strip's axis between the ends of the direction shown, as the head names them", async () => {
    const user = userEvent.setup();
    const [out, back] = detail.directions;
    const start = back?.stops[0];
    if (!out || !back || !start) throw new Error("the example has two directions");
    const shortBack = {
      ...back,
      from: { ...back.from, name: "Köln Hbf" },
      stops: [{ ...start, name: "Köln Hbf" }, ...back.stops.slice(1)],
    };
    useLineData.setState({
      detail: { status: "ready", data: { ...detail, directions: [out, shortBack] }, retry },
      profile: { status: "ready", data: profile, retry },
      trips: { status: "ready", data: trips, retry },
      onMap: true,
    });
    render(<LineView />);
    const directions = within(screen.getByRole("radiogroup", { name: "Direction" }));
    await user.click(directions.getByRole("radio", { name: `To ${back.to.name}` }));
    const strip = document.querySelector("[data-slot=along-line]") as HTMLElement;
    expect(within(strip).getByText("Köln Hbf")).toBeTruthy();
    expect(within(strip).getByText(back.to.name)).toBeTruthy();
  });

  it("takes the focus on its heading when the reader opens it", () => {
    ready();
    render(<LineView />);
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 2 }));
  });

  it("leaves the focus alone when it comes back from under a train card", () => {
    usePanelStore.getState().suspend();
    usePanelStore.getState().resume();
    ready();
    render(<LineView />);
    expect(document.activeElement).not.toBe(screen.getByRole("heading", { level: 2 }));
  });

  it("switches the direction and the measure", async () => {
    const user = userEvent.setup();
    ready();
    render(<LineView />);
    const directions = within(screen.getByRole("radiogroup", { name: "Direction" }));
    const back = detail.directions[1];
    if (!back) throw new Error("the example has two directions");
    await user.click(directions.getByRole("radio", { name: `To ${back.to.name}` }));
    expect(useLinesStore.getState().direction).toBe(1);
    const measures = within(screen.getByRole("radiogroup", { name: "Measure" }));
    expect(
      (measures.getByRole("radio", { name: "Lose or make up" }) as HTMLInputElement).checked,
    ).toBe(true);
    expect(screen.getByRole("button", { name: "How to read the bars" })).toBeTruthy();
    expect(screen.queryByText(/Height: the share of runs/)).toBeNull();
    await user.click(measures.getByRole("radio", { name: "Minutes" }));
    expect(useLinesStore.getState().metric).toBe("minutes");
    expect(document.querySelector("[data-slot=band-legend]")?.textContent).toMatch(
      /Full height: [125]\smin/,
    );
  });

  it("draws the bands along the line and no chart of the runs of the day", () => {
    ready();
    render(<LineView />);
    const skyline = screen.getByRole("img", { name: "Bands along the line, section by section" });
    expect(skyline.getAttribute("width")).toBe("398");
    expect(screen.queryByRole("img", { name: /Time and distance/ })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Runs today" })).toBeNull();
    expect(screen.queryByRole("radiogroup", { name: "Hours in view" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Jump to now" })).toBeNull();
    expect(document.querySelector("[data-slot=marey-scroller]")).toBeNull();
  });

  it("hangs the share making up time under the baseline and reads the tallest section until one is pointed at", () => {
    ready();
    render(<LineView />);
    const skyline = screen.getByRole("img", { name: "Bands along the line, section by section" });
    expect(skyline.querySelectorAll("rect[data-part=up]").length).toBeGreaterThan(0);
    expect(skyline.querySelectorAll("rect[data-part=down]").length).toBeGreaterThan(0);
    const ticks = skyline.querySelector("[data-slot=band-ticks]")?.textContent ?? "";
    expect(ticks).toContain("100");
    const ends = [...skyline.querySelectorAll("[data-slot=band-axis-end]")].map(
      (end) => end.textContent,
    );
    expect(ends).toEqual(["Time lost", "Time made up"]);
    const readout = document.querySelector("[data-slot=line-readout]") as HTMLElement;
    expect(readout.textContent).toContain("Stands out");
    expect(readout.textContent).toContain("Runs counted");
  });

  it("keeps a hidden readout of every section and of the one that stands out in the readout's cell, so its height holds", () => {
    ready();
    render(<LineView />);
    const cell = document.querySelector("[data-slot=line-readout-cell]") as HTMLElement;
    const sections = document.querySelectorAll("[data-slot=band-strip] [data-section]").length;
    const hidden = cell.querySelectorAll(":scope > p[aria-hidden=true].invisible");
    expect(sections).toBeGreaterThan(1);
    expect(hidden.length).toBeGreaterThan(sections);
    expect([...hidden].filter((entry) => entry.textContent?.includes("Stands out"))).toHaveLength(
      1,
    );
    expect(cell.lastElementChild?.getAttribute("data-slot")).toBe("line-readout");
  });

  it("turns the bars with the map when the line is looked at from the other side", () => {
    ready();
    render(<LineView />);
    const order = () =>
      [...document.querySelectorAll("g[data-section]")]
        .map((bar) => ({
          section: Number(bar.getAttribute("data-section")),
          x: barLeft(bar),
        }))
        .sort((a, b) => a.x - b.x)
        .map((bar) => bar.section);
    const before = order();
    expect(before.length).toBeGreaterThan(1);
    act(() => useLinesStore.getState().flip());
    expect(order()).toEqual([...before].reverse());
  });

  describe("pointing at the bars", () => {
    const strip = () => document.querySelector("[data-slot=band-strip]") as SVGSVGElement;
    const barX = (section: number) => {
      const bar = document.querySelector(`g[data-section="${section}"]`);
      return bar ? barLeft(bar) + 3 : Number.NaN;
    };
    const known = () =>
      [...document.querySelectorAll("g[data-section]")].map((bar) =>
        Number(bar.getAttribute("data-section")),
      );

    it("lights the section under the pointer, in the strip, the readout and for the map", () => {
      ready();
      render(<LineView />);
      const [first, second] = known();
      if (first === undefined || second === undefined) throw new Error("two sections drawn");
      fireEvent.pointerMove(strip(), { clientX: barX(second) });
      expect(useLinesStore.getState().hover).toEqual({ section: second, run: null });
      expect(document.querySelectorAll("[data-slot=band-lit]")).toHaveLength(1);
      expect(document.querySelector("[data-slot=line-readout]")?.textContent).not.toContain(
        "Stands out",
      );
      fireEvent.pointerMove(strip(), { clientX: barX(first) });
      expect(useLinesStore.getState().hover.section).toBe(first);
    });

    it("lets go when the pointer leaves the strip, and when a scroll takes over the touch", () => {
      ready();
      render(<LineView />);
      const [first] = known();
      fireEvent.pointerMove(strip(), { clientX: barX(first ?? 0) });
      fireEvent.pointerLeave(strip());
      expect(useLinesStore.getState().hover).toEqual({ section: null, run: null });
      expect(document.querySelector("[data-slot=band-lit]")).toBeNull();
      fireEvent.pointerMove(strip(), { clientX: barX(first ?? 0) });
      fireEvent.pointerCancel(strip());
      expect(useLinesStore.getState().hover).toEqual({ section: null, run: null });
    });

    it("lets go when the strip goes away under a still pointer", () => {
      ready();
      render(<LineView />);
      const [first] = known();
      fireEvent.pointerMove(strip(), { clientX: barX(first ?? 0) });
      expect(useLinesStore.getState().hover.section).toBe(first);
      act(() => useLineData.setState({ trips: { status: "loading", retry } }));
      expect(strip()).toBeNull();
      expect(useLinesStore.getState().hover).toEqual({ section: null, run: null });
    });

    it("leaves a run lit from the list alone when the pointer never was on the strip", () => {
      ready();
      render(<LineView />);
      const run = trips.trips[0]?.tripInstanceId ?? null;
      act(() => useLinesStore.getState().setHover({ section: null, run }));
      fireEvent.pointerLeave(strip());
      expect(useLinesStore.getState().hover.run).toBe(run);
    });

    it("starts afresh on the other direction and keeps the section across the measures", async () => {
      const user = userEvent.setup();
      ready();
      render(<LineView />);
      const [first] = known();
      fireEvent.pointerMove(strip(), { clientX: barX(first ?? 0) });
      const measures = within(screen.getByRole("radiogroup", { name: "Measure" }));
      await user.click(measures.getByRole("radio", { name: "Minutes" }));
      expect(useLinesStore.getState().hover.section).toBe(first);
      const back = detail.directions[1];
      if (!back) throw new Error("the example has two directions");
      const directions = within(screen.getByRole("radiogroup", { name: "Direction" }));
      await user.click(directions.getByRole("radio", { name: `To ${back.to.name}` }));
      expect(useLinesStore.getState().hover).toEqual({ section: null, run: null });
    });
  });

  it("lists the runs under way, lights one on focus and opens it on a click", async () => {
    const user = userEvent.setup();
    ready();
    render(<LineView />);
    const list = screen.getByRole("heading", { level: 3, name: /Running now/ }).parentElement;
    if (!list) throw new Error("no list");
    const rows = within(list).getAllByRole("button");
    expect(rows.length).toBeGreaterThan(0);
    const first = rows[0] as HTMLButtonElement;
    first.focus();
    const lit = useLinesStore.getState().hover.run;
    expect(trips.trips.some((trip) => trip.tripInstanceId === lit)).toBe(true);
    await user.click(first);
    expect(useAppStore.getState().selectedId).toBe(lit);
  });

  it("lets go of what was pointed at when a card covers the view", () => {
    ready();
    const { unmount } = render(<LineView />);
    act(() =>
      useLinesStore
        .getState()
        .setHover({ section: 2, run: trips.trips[0]?.tripInstanceId ?? null }),
    );
    unmount();
    expect(useLinesStore.getState().hover).toEqual({ section: null, run: null });
  });

  it("says in words what every section shows", async () => {
    const user = userEvent.setup();
    ready();
    render(<LineView />);
    const toggle = screen.getByRole("button", { name: "Show every section" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    await user.click(toggle);
    const sections = within(screen.getByRole("list", { name: "Sections of the line" }));
    const items = sections.getAllByRole("listitem");
    expect(items).toHaveLength(profile.directions[0]?.sections.length ?? 0);
    expect(sections.getAllByText(/too few for figures/).length).toBeGreaterThan(0);
  });

  it("names the sources of what it shows with their licences", () => {
    ready();
    render(<LineView />);
    const sources = document.querySelector("[data-slot=line-sources]");
    expect(sources?.textContent).toContain("DELFI e.V.");
    expect(sources?.textContent).toContain("CC-BY-4.0");
  });

  it("says so when the line has no measured track", () => {
    ready();
    useLineData.setState({ onMap: false });
    render(<LineView />);
    expect(screen.getByText(/The track of this line is not known/)).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "Show the whole line" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });

  it("says at the top of the panel why the map shows no line", () => {
    ready();
    useLineData.setState({ onMap: false });
    render(<LineView />);
    const notice = document.querySelector("[data-slot=line-view] [data-slot=notice]");
    const along = document.querySelector("[data-slot=along-line]");
    expect(notice?.textContent).toMatch(/The track of this line is not known/);
    expect(
      notice && along
        ? notice.compareDocumentPosition(along) & Node.DOCUMENT_POSITION_FOLLOWING
        : 0,
    ).toBeTruthy();
  });

  it("says in one sentence that a line has no figures, without the key and the empty bars", () => {
    ready();
    useLineData.setState({
      profile: { status: "ready", data: { ...profile, directions: [] }, retry },
    });
    render(<LineView />);
    const sentence = document.querySelector("[data-slot=line-no-figures]");
    expect(sentence?.textContent).toBe(
      `No section of this line has ${profile.minRuns} observed runs in these days, so it has no figures to show.`,
    );
    expect(document.querySelector("[data-slot=band-legend]")).toBeNull();
    expect(screen.queryByRole("radiogroup", { name: "Measure" })).toBeNull();
    expect(screen.queryByText(/A section shows figures from/)).toBeNull();
    expect(document.querySelector("[data-slot=band-strip]")).toBeNull();
    expect(screen.getByRole("heading", { level: 3, name: /Running now/ })).toBeTruthy();
  });

  it("keeps the measure and its key for a line that has figures", () => {
    ready();
    render(<LineView />);
    expect(document.querySelector("[data-slot=line-no-figures]")).toBeNull();
    expect(document.querySelector("[data-slot=band-legend]")).toBeTruthy();
    expect(document.querySelector("[data-slot=band-strip]")).toBeTruthy();
  });

  it("holds the room of the bars while the figures load", () => {
    ready();
    useLineData.setState({ profile: { status: "loading", retry } });
    render(<LineView />);
    expect(screen.getByRole("status", { name: "Loading the figures" })).toBeTruthy();
    expect(document.querySelector("[data-slot=band-strip]")).toBeNull();
  });

  it("shows a skeleton while the line loads", () => {
    useLineData.setState({ ...NO_LINE_DATA, detail: { status: "loading", retry } });
    render(<LineView />);
    expect(screen.getByRole("status", { name: "Loading the line" })).toBeTruthy();
  });

  it("says a line is not in the timetable and offers no retry for that", () => {
    useLineData.setState({
      ...NO_LINE_DATA,
      detail: { status: "failed", failure: "not-found", retry },
    });
    render(<LineView />);
    expect(screen.getByRole("alert").textContent).toContain("not in the timetable");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("offers a retry when the line could not be loaded", async () => {
    const user = userEvent.setup();
    useLineData.setState({
      ...NO_LINE_DATA,
      detail: { status: "failed", failure: "unavailable", retry },
    });
    render(<LineView />);
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("keeps the trains under way when only the figures fail", () => {
    ready();
    useLineData.setState({ profile: { status: "failed", failure: "unavailable", retry } });
    render(<LineView />);
    expect(screen.getByText("The figures along the line could not be loaded.")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 3, name: /Running now/ })).toBeTruthy();
  });

  it("closes on Escape", async () => {
    const user = userEvent.setup();
    ready();
    render(<LineView />);
    await user.keyboard("{Escape}");
    expect(useLinesStore.getState().lineId).toBeNull();
    expect(usePanelStore.getState().active).toBeNull();
  });
});
