// @vitest-environment happy-dom
import { changeLocale, locales } from "@gerlines/i18n";
import { TrainIcon } from "@gerlines/ui/icons";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DataStatus } from "../../../motion/protocol.ts";
import { usePlaybackStore } from "../../../playback/store.ts";
import { resetPanelStore } from "../../../state/panel-store.ts";
import { initialState, useAppStore } from "../../../state/store.ts";
import { Drawer, DrawerGroup } from "./Drawer.tsx";
import { HomeView } from "./HomeView.tsx";
import { NowInGermany, SETTLE_MS } from "./NowInGermany.tsx";
import { onRoomAsked } from "./room.ts";
import { HOME_DRAWERS } from "./slots.ts";
import { resetCountUp } from "./use-count-up.ts";

const STATUS: DataStatus = {
  state: "recorded",
  dataTimeMs: 1_760_970_000_000,
  trips: 2497,
  realtime: 1200,
  untracked: 197,
  counts: { hsr: 170, ld: 55, night: 0, rfast: 645, reg: 934, sbahn: 877, foreign: 13 },
  error: undefined,
};

function stubMotion(reduced: boolean) {
  vi.stubGlobal(
    "matchMedia",
    (query: string) =>
      ({
        matches: reduced && query.includes("reduced-motion"),
        media: query,
        addEventListener() {},
        removeEventListener() {},
      }) as never,
  );
}

beforeEach(async () => {
  await changeLocale("en", { persist: false });
  resetPanelStore();
  resetCountUp();
  useAppStore.setState(initialState());
  stubMotion(true);
  vi.stubGlobal("fetch", async () => new Response("{}", { status: 503 }));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  for (const key of Object.keys(HOME_DRAWERS))
    delete HOME_DRAWERS[key as keyof typeof HOME_DRAWERS];
});

/** Renders the block and lets the count of trains without a track stand still long enough to be said. */
function renderSettled() {
  vi.useFakeTimers();
  try {
    render(<NowInGermany />);
    act(() => {
      vi.advanceTimersByTime(SETTLE_MS);
    });
  } finally {
    vi.useRealTimers();
  }
}

/** Opens the info button beside the count and reads what it explains. */
async function infoText(): Promise<string> {
  await userEvent.setup().click(screen.getByRole("button", { name: "About this count" }));
  const popup = await screen.findByRole("dialog");
  return popup.querySelector("[data-slot=now-counted]")?.textContent ?? "";
}

describe("NowInGermany", () => {
  it("names the moment of a playback in its heading instead of saying now", () => {
    useAppStore.setState({ status: STATUS });
    usePlaybackStore.setState({ state: {} as never });
    try {
      render(<NowInGermany />);
      const heading = screen.getByRole("heading", { level: 2 });
      expect(heading.textContent).toMatch(/^In Germany at \d\d:\d\d$/);
    } finally {
      usePlaybackStore.setState({ state: null });
    }
  });

  it("says Loading trains and shows no number and no zero counts before the first frame", () => {
    render(<NowInGermany />);
    expect(screen.getByText("Loading trains")).toBeTruthy();
    expect(document.querySelector("[data-slot=now-total]")).toBeNull();
    expect(screen.getAllByTestId("count-missing")).toHaveLength(7);
    expect(screen.queryByRole("button", { name: "About this count" })).toBeNull();
  });

  it("shows the counts as missing, without the loading pulse, when the live data is out from the first load", () => {
    useAppStore.setState({
      status: { ...initialState().status, state: "error", error: "upstream_unavailable" },
    });
    render(<NowInGermany />);
    expect(screen.queryAllByTestId("count-missing")).toHaveLength(0);
    const missing = screen.getAllByTestId("count-unknown");
    expect(missing).toHaveLength(7);
    for (const mark of missing) {
      expect(mark.textContent).toBe("\u2013");
      expect(mark.className).not.toContain("animate-pulse");
    }
  });

  it("says in an outage what time the count is from instead of calling the trains running", () => {
    const frameTimeMs = Date.parse("2026-11-13T16:10:00Z");
    useAppStore.setState({
      status: { ...STATUS, state: "error", error: "upstream_unavailable", frameTimeMs },
    });
    render(<NowInGermany />);
    const total = document.querySelector("[data-slot=now-total]");
    expect(total?.textContent).toContain("as of 17:10");
    expect(total?.textContent).not.toContain("running");
    expect(document.querySelector("[data-slot=now-held]")?.textContent).toBe(
      "The data source does not answer. Trains on the map move by their last known times.",
    );
  });

  it("shows the number of running trains with its unit and the count of each category", () => {
    useAppStore.setState({ status: STATUS });
    render(<NowInGermany />);
    const total = document.querySelector("[data-slot=now-total]") as HTMLElement;
    expect(total.textContent).toBe("2,694trains running");
    const legend = screen.getByRole("list", { name: "Trains on the map" });
    const rows = within(legend).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual([
      "High speed170",
      "IC, EC, FLX55",
      "Night trains0",
      "RE, IRE, MEX645",
      "RB934",
      "S-Bahn877",
      "Foreign trains13",
    ]);
  });

  it("prints no paragraph under the legend: the explanation sits behind the info button beside the count", () => {
    useAppStore.setState({ status: STATUS });
    renderSettled();
    const block = document.querySelector("[data-slot=now-in-germany]") as HTMLElement;
    expect(block.querySelectorAll("p")).toHaveLength(1);
    const total = document.querySelector("[data-slot=now-total]") as HTMLElement;
    expect(within(total).getByRole("button", { name: "About this count" })).toBeTruthy();
  });

  it("holds the figures back while tracks still load, never a negative or a half-loaded figure", async () => {
    vi.useFakeTimers();
    try {
      useAppStore.setState({ status: { ...STATUS, trips: 600, untracked: 2094 } });
      render(<NowInGermany />);
      act(() => {
        vi.advanceTimersByTime(SETTLE_MS - 500);
        useAppStore.setState({ status: { ...STATUS, trips: 1900, untracked: 794 } });
      });
      act(() => {
        vi.advanceTimersByTime(SETTLE_MS - 500);
      });
    } finally {
      vi.useRealTimers();
    }
    expect(await infoText()).toBe("Trains on the map count from 10 minutes before departure.");
    vi.useFakeTimers();
    try {
      act(() => {
        useAppStore.setState({ status: STATUS });
      });
      act(() => {
        vi.advanceTimersByTime(SETTLE_MS);
      });
    } finally {
      vi.useRealTimers();
    }
    expect(document.querySelector("[data-slot=now-counted]")?.textContent).toBe(
      "On the map: 2,497. Only counted, track not known: 197. With realtime data: 1,200. Trains on the map count from 10 minutes before departure.",
    );
    expect(document.querySelector("[data-slot=now-total]")?.textContent).toContain("2,694");
  });

  it("says plainly how many trains are drawn, how many are only counted and how many have realtime data", async () => {
    useAppStore.setState({ status: STATUS });
    renderSettled();
    expect(await infoText()).toBe(
      "On the map: 2,497. Only counted, track not known: 197. With realtime data: 1,200. Trains on the map count from 10 minutes before departure.",
    );
  });

  it("leaves the realtime count out while no train has realtime data", async () => {
    useAppStore.setState({ status: { ...STATUS, realtime: 0 } });
    renderSettled();
    expect(await infoText()).toBe(
      "On the map: 2,497. Only counted, track not known: 197. Trains on the map count from 10 minutes before departure.",
    );
  });

  it("claims only the trains with a known track, as the frames leave out those without one", async () => {
    useAppStore.setState({ status: { ...STATUS, untracked: 0 } });
    renderSettled();
    expect(await infoText()).toContain(
      "Every train with a known track is drawn. The others are not counted.",
    );
  });
  it("hides and shows a category from its row, which stays in the legend with its count", async () => {
    const user = userEvent.setup();
    useAppStore.setState({ status: STATUS });
    render(<NowInGermany />);
    const row = screen.getByRole("button", { name: /S-Bahn/ });
    expect(row.getAttribute("aria-pressed")).toBe("true");
    await user.click(row);
    expect(useAppStore.getState().hiddenCategories).toEqual(["sbahn"]);
    expect(row.getAttribute("aria-pressed")).toBe("false");
    expect(row.textContent).toBe("S-Bahn877");
    await user.click(row);
    expect(useAppStore.getState().hiddenCategories).toEqual([]);
  });

  it("draws one bar segment per category with trains and dims a hidden one", () => {
    useAppStore.setState({ status: STATUS, hiddenCategories: ["reg"] });
    render(<NowInGermany />);
    const segments = [...document.querySelectorAll("[data-slot=legend-bar] > span")];
    expect(segments.map((segment) => segment.getAttribute("data-entry"))).toEqual([
      "hsr",
      "ld",
      "rfast",
      "reg",
      "sbahn",
      "foreign",
    ]);
    const reg = segments[3] as HTMLElement;
    expect(Number(reg.style.opacity)).toBeLessThan(1);
  });

  it("follows the colour mode: delay classes as plain rows in the delay mode", () => {
    useAppStore.setState({
      status: {
        ...STATUS,
        delayCounts: { ok: 2000, minor: 300, major: 150, severe: 34, none: 197, foreign: 13 },
      },
      colourMode: "delay",
    });
    render(<NowInGermany />);
    const legend = screen.getByRole("list", { name: "Trains on the map" });
    expect(within(legend).queryAllByRole("button")).toHaveLength(0);
    expect(within(legend).getAllByRole("listitem")[0]?.textContent).toMatch(
      /^On time, under 3\smin2,000$/,
    );
  });

  it("keeps the failure in words when the source fails before any data arrived", () => {
    useAppStore.setState({
      status: { ...initialState().status, state: "error", error: "unreachable" },
    });
    render(<NowInGermany />);
    expect(screen.getByText("Could not reach the server")).toBeTruthy();
  });

  it("uses the plural of the language for the unit", async () => {
    await changeLocale("pl", { persist: false });
    useAppStore.setState({ status: { ...STATUS, trips: 22, untracked: 0 } });
    render(<NowInGermany />);
    expect(document.querySelector("[data-slot=now-total]")?.textContent).toBe("22pociągi w trasie");
  });

  it("counts up from zero to the first known number when motion is allowed", () => {
    stubMotion(false);
    vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"] });
    try {
      render(<NowInGermany />);
      act(() => useAppStore.setState({ status: STATUS }));
      const shown = () =>
        Number(
          document.querySelector("[data-slot=now-total] .num")?.textContent?.replaceAll(",", "") ??
            Number.NaN,
        );
      expect(shown()).toBe(0);
      act(() => {
        vi.advanceTimersByTime(400);
      });
      expect(shown()).toBeGreaterThan(0);
      expect(shown()).toBeLessThan(2694);
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(shown()).toBe(2694);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("Drawer", () => {
  it("opens and closes its body and takes a closed body out of reach", async () => {
    const user = userEvent.setup();
    render(
      <DrawerGroup>
        <Drawer id="demo" icon={TrainIcon} title="Pick a train" summary="2,694 running">
          <button type="button">Inside</button>
        </Drawer>
      </DrawerGroup>,
    );
    const head = screen.getByRole("button", { name: /Pick a train/ });
    expect(head.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("button", { name: "Inside" })).toBeNull();
    await user.click(head);
    expect(head.getAttribute("aria-expanded")).toBe("true");
    const body = document.getElementById(head.getAttribute("aria-controls") ?? "") as HTMLElement;
    expect(body.inert).toBe(false);
    expect(screen.getByText("Inside")).toBeTruthy();
    await user.click(head);
    expect(body.inert).toBe(true);
    expect(screen.getByText("Inside")).toBeTruthy();
  });

  it("mounts its closed body when the pointer or the focus comes to the head, so the content is ready on press", async () => {
    const user = userEvent.setup();
    render(
      <Drawer id="demo" icon={TrainIcon} title="Pick a train">
        <button type="button">Inside</button>
      </Drawer>,
    );
    const head = screen.getByRole("button", { name: /Pick a train/ });
    expect(screen.queryByText("Inside")).toBeNull();
    await user.hover(head);
    expect(head.getAttribute("aria-expanded")).toBe("false");
    const body = document.getElementById(head.getAttribute("aria-controls") ?? "") as HTMLElement;
    expect(body.inert).toBe(true);
    expect(screen.getByText("Inside")).toBeTruthy();
  });

  it("opens its body with the height of its content and a fade in one transition, never with a measured height", async () => {
    const user = userEvent.setup();
    render(
      <Drawer id="demo" icon={TrainIcon} title="Pick a train">
        <p>Inside</p>
      </Drawer>,
    );
    const head = screen.getByRole("button", { name: /Pick a train/ });
    const body = document.getElementById(head.getAttribute("aria-controls") ?? "") as HTMLElement;
    expect(body.classList.contains("section-reveal")).toBe(true);
    expect(body.getAttribute("data-open")).toBe("false");
    await user.click(head);
    expect(body.getAttribute("data-open")).toBe("true");
    expect(body.style.height).toBe("");
  });

  it("is shown as not available yet, with the Soon tag, while it has no body", () => {
    render(<Drawer id="demo" icon={TrainIcon} title="Pick a train" />);
    const head = screen.getByRole("button", { name: /Pick a train/ }) as HTMLButtonElement;
    expect(head.disabled).toBe(true);
    expect(head.textContent).toContain("Soon");
    expect(head.textContent).toContain("Not available yet");
  });
});

describe("HomeView", () => {
  it("offers the search, the five quick entries and the drawers in the order of the panel", () => {
    render(<HomeView />);
    expect(screen.getByRole("combobox", { name: "Search" })).toBeTruthy();
    const quick = screen.getByRole("navigation", { name: "Quick entries" });
    expect(
      within(quick)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Journey", "Departures", "Lines", "Statistics", "History"]);
    const drawers = [...document.querySelectorAll("[data-slot=drawer]")];
    expect(drawers.map((drawer) => drawer.getAttribute("data-drawer"))).toEqual([
      "colours",
      "pickTrain",
      "pickStation",
      "lines",
    ]);
  });

  it("switches the colour mode from the Train colours drawer, with no caption repeating the choice", async () => {
    const user = userEvent.setup();
    render(<HomeView />);
    const group = screen.getByRole("radiogroup", { name: "Train colours" });
    expect(within(group).getAllByRole("radio")).toHaveLength(3);
    await user.click(within(group).getByRole("radio", { name: "Delay" }));
    expect(useAppStore.getState().colourMode).toBe("delay");
    const drawer = document.querySelector("[data-drawer=colours]") as HTMLElement;
    expect(drawer.querySelector("p")).toBeNull();
  });

  it("asks the phone sheet for room when a section opens, not when it closes", async () => {
    const user = userEvent.setup();
    const asked = vi.fn();
    const stop = onRoomAsked(asked);
    render(<HomeView />);
    const head = screen.getByRole("button", { name: /^Train colours/ });
    await user.click(head);
    expect(asked).not.toHaveBeenCalled();
    await user.click(head);
    expect(asked).toHaveBeenCalledTimes(1);
    stop();
  });

  it("shows a drawer without content as not available yet", () => {
    const { lines } = HOME_DRAWERS;
    delete HOME_DRAWERS.lines;
    render(<HomeView />);
    const button = document.querySelector("[data-drawer=lines] button") as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.textContent).toContain("Soon");
    if (lines) HOME_DRAWERS.lines = lines;
  });

  it("names the product and its promise in the footer", () => {
    render(<HomeView />);
    const footer = document.querySelector("[data-slot=panel-footer]") as HTMLElement;
    expect(footer.querySelector("[data-slot=wordmark]")).not.toBeNull();
    expect(footer.textContent).toBe("Every train in Germany, live");
  });

  it("breaks the footer promise only after its comma, so no line ends on a short word", async () => {
    await changeLocale("pl", { persist: false });
    render(<HomeView />);
    const footer = document.querySelector("[data-slot=panel-footer]") as HTMLElement;
    const pieces = [...footer.querySelectorAll("p > span")];
    expect(pieces.map((piece) => piece.textContent)).toEqual([
      "Każdy pociąg w Niemczech,",
      "na żywo",
    ]);
    expect(pieces.every((piece) => piece.className.includes("whitespace-nowrap"))).toBe(true);
    expect(footer.querySelector("p")?.textContent).toBe("Każdy pociąg w Niemczech, na żywo");
  });

  it("keeps a one-word end of the promise with the word before it, so no line holds one word alone", async () => {
    await changeLocale("de", { persist: false });
    render(<HomeView />);
    const footer = document.querySelector("[data-slot=panel-footer]") as HTMLElement;
    const pieces = [...footer.querySelectorAll("p > span")].map((piece) => piece.textContent);
    expect(pieces).toEqual(["Jeder", "Zug", "in", "Deutschland, live"]);
    expect(footer.querySelector("p")?.textContent).toBe("Jeder Zug in Deutschland, live");
  });

  it("ends the promise on at least two words and never breaks after a one-letter word, in every language", async () => {
    for (const locale of locales) {
      await changeLocale(locale, { persist: false });
      const view = render(<HomeView />);
      const pieces = [...document.querySelectorAll("[data-slot=panel-footer] p > span")].map(
        (piece) => piece.textContent ?? "",
      );
      expect(pieces.at(-1)?.split(" ").length, locale).toBeGreaterThan(1);
      for (const piece of pieces) expect(piece, locale).not.toMatch(/(^|\s)\S$/u);
      view.unmount();
    }
  });
});
