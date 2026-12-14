// @vitest-environment happy-dom
import { changeLocale } from "@gerlines/i18n";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import linesExample from "../../../../packages/schema/examples/lines.json" with { type: "json" };
import trainsExample from "../../../../packages/schema/examples/running-trains.json" with {
  type: "json",
};
import stationsExample from "../../../../packages/schema/examples/stations.json" with {
  type: "json",
};
import { resetPanelStore, usePanelStore } from "../state/panel-store.ts";
import { resetPlaceStore, usePlaceStore } from "../state/place-store.ts";
import { initialState, useAppStore } from "../state/store.ts";
import { runTitle } from "./LineLists.tsx";
import { LinesExplorer } from "./LinesExplorer.tsx";
import { FIRST_ROWS, StationPicker, TrainPicker } from "./Pickers.tsx";
import { resetLinesStore, useLinesStore } from "./store.ts";

vi.mock("../stats/use-laender.ts", () => ({ useLaender: () => [] }));
vi.mock("./world-clock.ts", () => ({
  worldClock: { observe: () => undefined, read: () => Date.parse("2026-11-07T10:00:00Z") },
  clockPinned: true,
  followMapClock: () => undefined,
}));

let asked: URL[];

function answer(url: URL): unknown {
  if (url.pathname === "/api/v1/lines") {
    const category = url.searchParams.get("category");
    const q = url.searchParams.get("q");
    const lines = linesExample.lines.filter(
      (line) =>
        (category === null || line.category === category) &&
        (q === null || line.name.toLowerCase().includes(q.toLowerCase())),
    );
    return { ...linesExample, total: lines.length, lines, nextCursor: null };
  }
  if (url.pathname === "/api/v1/trains/running") return trainsExample;
  return stationsExample;
}

beforeEach(async () => {
  await changeLocale("en");
  useAppStore.setState(initialState());
  resetPanelStore();
  resetPlaceStore();
  resetLinesStore();
  asked = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => {
      const url = new URL(input, "http://localhost");
      asked.push(url);
      return new Response(JSON.stringify(answer(url)), { status: 200 });
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.unstubAllGlobals();
});

describe("the lines explorer", () => {
  it("closes on Escape from its panel, while the compact copy of the home drawer leaves the key alone", async () => {
    usePanelStore.getState().open("lines");
    const { unmount } = render(<LinesExplorer compact />);
    await screen.findByRole("searchbox", { name: "Search lines" });
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(usePanelStore.getState().active).toBe("lines");
    unmount();
    render(<LinesExplorer />);
    const field = await screen.findByRole("searchbox", { name: "Search lines" });
    fireEvent.change(field, { target: { value: "RE" } });
    fireEvent.keyDown(field, { key: "Escape" });
    expect(usePanelStore.getState().active).toBe("lines");
    fireEvent.change(field, { target: { value: "" } });
    fireEvent.keyDown(field, { key: "Escape" });
    expect(usePanelStore.getState().active).toBeNull();
  });

  it("opens as sections by category, each with its count, at the instant of the map", async () => {
    render(<LinesExplorer />);
    const first = linesExample.facets.categories[0];
    if (!first) throw new Error("the example has categories");
    await waitFor(() =>
      expect(screen.getAllByRole("heading", { level: 3 }).length).toBeGreaterThan(0),
    );
    expect(screen.getByRole("button", { name: `Show all ${first.lines}` })).toBeTruthy();
    expect(asked.every((url) => url.searchParams.get("at") === "2026-11-07T10:00:00.000Z")).toBe(
      true,
    );
  });

  it("opens a line from a row, with Back leading to the explorer", async () => {
    const user = userEvent.setup();
    render(<LinesExplorer />);
    const rows = await screen.findAllByRole("button", { name: /^Open line / });
    await user.click(rows[0] as HTMLElement);
    expect(usePanelStore.getState().active).toBe("line");
    expect(useLinesStore.getState()).toMatchObject({ fromExplorer: true });
    expect(useLinesStore.getState().lineId).not.toBeNull();
  });

  it("names each line row with its visible text in the order it is read", async () => {
    render(<LinesExplorer />);
    const named = new Map<Element, string>();
    await waitFor(() =>
      expect(
        screen.getAllByRole("button", {
          name: (name, element) => {
            if (element.matches("[data-slot=line-row]")) named.set(element, name);
            return name.startsWith("Open line ");
          },
        }).length,
      ).toBeGreaterThan(0),
    );
    expect(named.size).toBeGreaterThan(0);
    const plain = (text: string) =>
      text
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, " ")
        .trim();
    for (const [row, name] of named) {
      expect(row.hasAttribute("aria-label")).toBe(false);
      const seen = [...row.querySelectorAll("span")]
        .filter((span) => span.children.length === 0 && !span.closest(".sr-only"))
        .map((span) => plain(span.textContent ?? ""))
        .filter((text) => text !== "");
      let from = 0;
      for (const text of seen) {
        const at = plain(name).indexOf(text, from);
        expect(at, `${text} in ${name}`).toBeGreaterThanOrEqual(0);
        from = at + text.length;
      }
    }
  });

  it("lists one category flat when its chip is chosen", async () => {
    const user = userEvent.setup();
    render(<LinesExplorer />);
    const chips = within(await screen.findByRole("radiogroup", { name: "Category" }));
    const chip = (await waitFor(() => chips.getAllByRole("radio")))[1] as HTMLInputElement;
    await user.click(chip);
    expect(useLinesStore.getState().filter.category).not.toBeNull();
    await waitFor(() => expect(screen.queryAllByRole("heading", { level: 3 })).toHaveLength(0));
    expect(screen.getByRole("status").textContent).toMatch(/^Lines: \d+/);
  });

  it("searches as the reader types, after a pause", async () => {
    render(<LinesExplorer />);
    const box = screen.getByRole("searchbox", { name: "Search lines" });
    const searched = () => asked.flatMap((url) => url.searchParams.get("q") ?? []);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    for (const typed of ["z", "zz", "zzz"]) {
      await act(() => vi.advanceTimersByTimeAsync(typed === "z" ? 0 : 200));
      fireEvent.change(box, { target: { value: typed } });
    }
    await act(() => vi.advanceTimersByTimeAsync(249));
    expect(searched()).toEqual([]);
    await act(() => vi.advanceTimersByTimeAsync(1));
    vi.useRealTimers();
    await waitFor(() => expect(screen.getByText("No line matches.")).toBeTruthy());
    expect(searched()).toEqual(["zzz"]);
  });

  it("says so and offers a retry when the lines cannot be loaded", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: "unavailable" }), { status: 503 })),
    );
    render(<LinesExplorer />);
    expect((await screen.findByRole("alert")).textContent).toContain("could not be loaded");
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});

describe("the train picker", () => {
  it("lists the running trains and opens one", async () => {
    const user = userEvent.setup();
    render(<TrainPicker />);
    const rows = await screen.findAllByRole("button", { name: /^Open / });
    expect(rows).toHaveLength(FIRST_ROWS);
    await user.click(rows[0] as HTMLElement);
    expect(useAppStore.getState().selectedId).toBe(trainsExample.trains[0]?.train.tripInstanceId);
  });

  it("opens with the first rows and shows the rest of the page it holds before asking for more", async () => {
    const user = userEvent.setup();
    render(<TrainPicker />);
    await screen.findAllByRole("button", { name: /^Open / });
    const requests = asked.length;
    await user.click(screen.getByRole("button", { name: "Show more" }));
    const rows = screen.getAllByRole("button", { name: /^Open / });
    expect(rows).toHaveLength(trainsExample.trains.length);
    expect(document.activeElement).toBe(rows[FIRST_ROWS]);
    expect(screen.getByText(`${trainsExample.trains.length} shown`)).toBeTruthy();
    expect(asked).toHaveLength(requests);
    await user.click(screen.getByRole("button", { name: "Show more" }));
    await waitFor(() => expect(asked.length).toBeGreaterThan(requests));
  });

  it("says in one line with Try again that the trains could not be read", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: "unavailable" }), { status: 503 })),
    );
    render(<TrainPicker />);
    const alert = await screen.findByRole("alert");
    expect(alert.getAttribute("data-slot")).toBe("state-message");
    expect(within(alert).getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("marks a train the map cannot draw, explains why behind an info button, and still opens it", async () => {
    const [first, ...rest] = trainsExample.trains;
    if (!first) throw new Error("the example has trains");
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ ...trainsExample, trains: [{ ...first, onMap: false }, ...rest] }),
            { status: 200 },
          ),
      ),
    );
    const user = userEvent.setup();
    render(<TrainPicker />);
    const rows = await screen.findAllByRole("button", { name: /^Open / });
    expect(rows[0]?.textContent).toContain("Not on the map");
    expect(rows[1]?.textContent).not.toContain("Not on the map");
    expect(document.querySelectorAll("[data-slot=pick-train-off-map]")).toHaveLength(1);
    const tip = screen.getByRole("button", { name: /^Why is .+ not on the map\?$/ });
    await user.click(tip);
    expect(await screen.findByText(/not matched to the rails well enough/)).toBeTruthy();
    expect(useAppStore.getState().selectedId).toBeNull();
    await user.keyboard("{Escape}");
    await user.click(rows[0] as HTMLElement);
    expect(useAppStore.getState().selectedId).toBe(first.train.tripInstanceId);
  });

  it("asks again in the order the reader chooses", async () => {
    const user = userEvent.setup();
    render(<TrainPicker />);
    await screen.findAllByRole("button", { name: /^Open / });
    await user.selectOptions(screen.getByRole("combobox", { name: "Sort by" }), "Most delayed");
    await waitFor(() => expect(asked.at(-1)?.searchParams.get("sort")).toBe("delay"));
  });
});

describe("the names of trains in the lists", () => {
  const naming = {
    line: (line: string) => `Line ${line}`,
    trainNumber: (number: string) => `Train ${number}`,
  };

  it("never shows a run of a line as a bare number", () => {
    expect(runTitle({ title: "84", trainNumber: "1234" }, naming)).toBe("Line 84");
    expect(runTitle({ title: "9580", trainNumber: "9580" }, naming)).toBe("Train 9580");
    expect(runTitle({ title: "84", trainNumber: null }, naming)).toBe("Line 84");
    expect(runTitle({ title: "ICE 1103", trainNumber: "1103" }, naming)).toBe("ICE 1103");
  });

  it("names a running train whose title is its line's bare number with the word Line", async () => {
    const [first, ...rest] = trainsExample.trains;
    if (!first) throw new Error("the example has trains");
    const bare = {
      ...first,
      train: { ...first.train, title: "84", line: "84", trainNumber: "1234" },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ ...trainsExample, trains: [bare, ...rest] }), {
            status: 200,
          }),
      ),
    );
    render(<TrainPicker />);
    const row = await waitFor(() => {
      const found = document.querySelector("[data-slot=pick-train-row]");
      if (!found) throw new Error("no row yet");
      return found;
    });
    expect(row.textContent).toContain("Line 84");
    expect(screen.getByRole("button", { name: /Line 84 1234/ })).toBe(row);
  });
});

describe("the destination of a running train", () => {
  it("is written in full and wraps to the next line instead of being cut", async () => {
    const [first, ...rest] = trainsExample.trains;
    if (!first) throw new Error("the example has trains");
    const far = {
      ...first,
      destination: {
        ...first.destination,
        name: "Strasbourg Frankfurt (Main) Flughafen Fernbahnhof",
      },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ ...trainsExample, trains: [far, ...rest] }), {
            status: 200,
          }),
      ),
    );
    render(<TrainPicker />);
    const destination = await waitFor(() => {
      const found = document.querySelector("[data-slot=pick-train-destination]");
      if (!found) throw new Error("no row yet");
      return found;
    });
    expect(destination.textContent).toContain("Strasbourg Frankfurt (Main) Flughafen Fernbahnhof");
    expect(destination.className).not.toMatch(/\btruncate\b|\bline-clamp/);
    expect(destination.closest("[class*=whitespace-nowrap]")).toBeNull();
  });
});

describe("the station picker", () => {
  it("lists the stations, the biggest first, and opens one by its id", async () => {
    const user = userEvent.setup();
    render(<StationPicker />);
    const rows = await screen.findAllByRole("button", { name: /^Open station / });
    expect(asked[0]?.searchParams.get("sort")).toBe("size");
    await user.click(rows[0] as HTMLElement);
    const id = stationsExample.stations[0]?.id ?? "";
    const place = usePlaceStore.getState();
    expect(place.pendingStationId ?? place.missingStation?.id ?? place.station?.id).toBe(id);
    expect(asked.some((url) => url.pathname.includes(id))).toBe(true);
  });

  it("orders from A to Z on request and remembers it for the drawer's summary", async () => {
    const user = userEvent.setup();
    render(<StationPicker />);
    await screen.findAllByRole("button", { name: /^Open station / });
    await user.selectOptions(screen.getByRole("combobox", { name: "Sort by" }), "A to Z");
    expect(useLinesStore.getState().stationSort).toBe("name");
    await waitFor(() => expect(asked.at(-1)?.searchParams.get("sort")).toBe("name"));
  });
});
