// @vitest-environment happy-dom
import { changeLocale } from "@gerlines/i18n";
import { SEARCH_PATH } from "@gerlines/schema/constants";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAxe } from "../../test/helpers/axe.ts";
import { QuickEntries } from "../components/shell/QuickEntries.tsx";
import { usePlaybackStore } from "../playback/store.ts";
import { usePanelStore } from "../state/panel-store.ts";
import { useAppStore } from "../state/store.ts";
import { FIXTURES } from "./fixtures.ts";
import { JourneyDetailsCard } from "./JourneyDetailsCard.tsx";
import { PlannerPanel } from "./PlannerPanel.tsx";
import { type PlannerStation, usePlannerStore } from "./planner-store.ts";
import { TRANSFER_CHANCE_SLOT } from "./transfer-chance.ts";

const PLAYING = {
  phase: "playing",
  playing: true,
  position: Date.parse("2026-11-10T06:30:00Z") / 1000,
  speed: 1,
  windowStart: 0,
  windowEnd: 3600,
  error: null,
  notice: null,
} as const;

const BREMEN: PlannerStation = {
  id: "e8278339-81d9-5653-888a-65dea36f07bc",
  name: "Bremen Hbf",
  stopId: "de:04011:13927",
  lon: 8.813834,
  lat: 53.083481,
};
const HAMBURG: PlannerStation = {
  id: "efa75307-7081-52d9-90a7-49ccda1ff516",
  name: "Hamburg Hbf",
  stopId: "de:02000:10950",
  lon: 10.006909,
  lat: 53.552736,
};

let journeysAnswer: () => Response;
let reliabilityAnswer: () => Response;
const HAMBURG_HIT = {
  kind: "station",
  id: "efa75307-7081-52d9-90a7-49ccda1ff516",
  name: "Hamburg Hbf",
  lon: 10.006909,
  lat: 53.552736,
  eva: 8002549,
  dhid: "de:02000:10950",
  stopId: "de:02000:10950",
  lines: [],
  trainsToday: 900,
};
const searchAnswer = () =>
  Response.json({
    query: "hamburg",
    serviceDate: "2026-11-10",
    timetableVersion: "3",
    results: [HAMBURG_HIT],
  });
const requested: URL[] = [];

beforeEach(async () => {
  await changeLocale("en", { persist: false });
  requested.length = 0;
  journeysAnswer = () => Response.json(FIXTURES.bremenHamburg);
  reliabilityAnswer = () => Response.json(FIXTURES.reliabilityBremenHamburg);
  vi.stubGlobal("fetch", async (input: string) => {
    const url = new URL(input, "http://local");
    requested.push(url);
    if (url.pathname.endsWith("/reliability")) return reliabilityAnswer();
    if (url.pathname === SEARCH_PATH) return searchAnswer();
    if (url.searchParams.get("cursor")?.startsWith("LATER"))
      return Response.json(FIXTURES.bremenHamburgLater);
    return journeysAnswer();
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  usePlannerStore.getState().reset();
  usePlannerStore.getState().openPlanner();
});

afterEach(() => {
  cleanup();
  const { status } = useAppStore.getState();
  useAppStore.setState({ status: { ...status, dataTimeMs: undefined } });
  vi.unstubAllGlobals();
});

function showAt(instant: string): void {
  const { status } = useAppStore.getState();
  useAppStore.setState({ status: { ...status, dataTimeMs: Date.parse(instant) } });
}

async function searched() {
  const state = usePlannerStore.getState();
  state.setFrom(BREMEN);
  state.setTo(HAMBURG);
  state.setTime("2026-11-10T07:00");
  await act(() => usePlannerStore.getState().search());
}

function rows(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>("[data-slot=journey-row]")];
}

describe("PlannerPanel on desktop", () => {
  it("says what is missing when Find journeys has no stations", async () => {
    render(<PlannerPanel />);
    await userEvent.click(screen.getByRole("button", { name: "Find journeys" }));
    expect(screen.getByRole("alert").textContent).toBe(
      "Choose a departure and a destination station",
    );
    expect(requested).toHaveLength(0);
  });

  it("lists the journeys with times, changes, trains and their punctuality, the first one shown", async () => {
    render(<PlannerPanel />);
    await searched();
    expect(rows()).toHaveLength(5);
    const first = rows()[0] as HTMLElement;
    expect(first?.getAttribute("aria-pressed")).toBe("true");
    expect(within(first).getAllByText("Train 1028").length).toBeGreaterThan(0);
    expect(first.textContent).toContain("07:22");
    expect(first.textContent).toContain("08:18");
    expect(first.textContent).toContain("56 min");
    expect(first.textContent).toContain("Direct");
    await waitFor(() => expect(first.textContent).toContain("2 recorded runs, too few to rate"));
    expect(first.textContent).not.toContain("%");
    expect(first.textContent).toContain("Fastest");
    expect(screen.getByText("Line 42, DB Fernverkehr AG")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "5 journeys" })).toBeTruthy();
    expect(screen.getByText(/Timetable DELFI, routed by MOTIS/)).toBeTruthy();
  });

  it("rates a train with enough runs since its first recorded day, departure and arrival named", async () => {
    reliabilityAnswer = () =>
      Response.json({
        ...FIXTURES.reliabilityBremenHamburg,
        trains: FIXTURES.reliabilityBremenHamburg.trains.map((train) =>
          train.status === "known" ? { ...train, runs: 12 } : train,
        ),
      });
    render(<PlannerPanel />);
    await searched();
    const first = rows()[0] as HTMLElement;
    await waitFor(() =>
      expect(first.textContent).toContain("83% on time since 27 Oct, 12 recorded runs"),
    );
    expect(first.textContent).toMatch(/^Departure07:22Arrival08:18/);
  });

  it("names what the filters left out next to an empty answer and offers every train", async () => {
    journeysAnswer = () =>
      Response.json({ ...FIXTURES.bremenHamburg, journeys: [], removedByFilter: 3 });
    usePlannerStore.getState().toggleCategory("hsr");
    render(<PlannerPanel />);
    await searched();
    expect(screen.getByText("No journey found for this time with these trains")).toBeTruthy();
    expect(screen.getByText("3 journeys left out by your filters")).toBeTruthy();
    journeysAnswer = () => Response.json(FIXTURES.bremenHamburg);
    await userEvent.click(screen.getByRole("button", { name: "Search all trains and operators" }));
    await waitFor(() => expect(rows()).toHaveLength(5));
    expect(usePlannerStore.getState().categories).toHaveLength(6);
  });

  it("shows another journey and its legs when it is picked", async () => {
    render(<PlannerPanel />);
    await searched();
    await userEvent.click(rows()[1] as HTMLElement);
    expect(rows()[1]?.getAttribute("aria-pressed")).toBe("true");
    expect(rows()[0]?.getAttribute("aria-pressed")).toBe("false");
    expect(usePlannerStore.getState().selectedId).toBe(FIXTURES.bremenHamburg.journeys[1]?.id);
    expect(screen.getByText("Train 82012, metronom")).toBeTruthy();
  });

  it("opens the live train card from a leg whose train runs now", async () => {
    const tripInstanceId = "05b180df-12b5-5062-93a3-0a1c50b4e115";
    const answer = structuredClone(FIXTURES.bremenHamburg);
    const [leg] = (answer.journeys[0]?.legs ?? []).filter((l) => l.kind === "transit");
    if (leg?.kind !== "transit") throw new Error("the fixture has a train leg");
    leg.run = {
      tripInstanceId,
      departure: "2026-11-10T05:00:00Z",
      arrival: "2026-11-10T07:30:00Z",
    };
    journeysAnswer = () => Response.json(answer);
    showAt("2026-11-10T06:30:00Z");
    render(<PlannerPanel />);
    await searched();
    await userEvent.click(screen.getByRole("button", { name: "Show the train live" }));
    expect(useAppStore.getState().selectedId).toBe(tripInstanceId);
  });

  it("offers no live train for a leg whose train does not run now", async () => {
    const answer = structuredClone(FIXTURES.bremenHamburg);
    const [leg] = (answer.journeys[0]?.legs ?? []).filter((l) => l.kind === "transit");
    if (leg?.kind !== "transit") throw new Error("the fixture has a train leg");
    leg.run = {
      tripInstanceId: "05b180df-12b5-5062-93a3-0a1c50b4e115",
      departure: "2026-11-10T05:00:00Z",
      arrival: "2026-11-10T07:30:00Z",
    };
    journeysAnswer = () => Response.json(answer);
    showAt("2026-11-09T06:30:00Z");
    render(<PlannerPanel />);
    await searched();
    expect(screen.queryByRole("button", { name: "Show the train live" })).toBeNull();
  });

  it("offers no live train during a playback, which shows a past hour", async () => {
    const answer = structuredClone(FIXTURES.bremenHamburg);
    const [leg] = (answer.journeys[0]?.legs ?? []).filter((l) => l.kind === "transit");
    if (leg?.kind !== "transit") throw new Error("the fixture has a train leg");
    leg.run = {
      tripInstanceId: "05b180df-12b5-5062-93a3-0a1c50b4e115",
      departure: "2026-11-10T05:00:00Z",
      arrival: "2026-11-10T07:30:00Z",
    };
    journeysAnswer = () => Response.json(answer);
    showAt("2026-11-10T06:30:00Z");
    usePlaybackStore.setState({ state: PLAYING });
    render(<PlannerPanel />);
    await searched();
    expect(screen.getAllByText("Train 1028").length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "Show the train live" })).toBeNull();
    usePlaybackStore.setState({ state: null });
  });

  it("adds later journeys with the cursor of the answer", async () => {
    render(<PlannerPanel />);
    await searched();
    await userEvent.click(screen.getByRole("button", { name: "Later journeys" }));
    await waitFor(() => expect(rows().length).toBeGreaterThan(5));
    expect(
      requested.some(
        (url) => url.searchParams.get("cursor") === FIXTURES.bremenHamburg.laterCursor,
      ),
    ).toBe(true);
  });

  it("says the router is busy and offers to try again", async () => {
    journeysAnswer = () => Response.json({ error: "router_busy" }, { status: 503 });
    render(<PlannerPanel />);
    await searched();
    expect(screen.getByText("The journey router is busy, try again in a moment")).toBeTruthy();
    journeysAnswer = () => Response.json(FIXTURES.bremenHamburg);
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(rows()).toHaveLength(5));
  });

  it("speaks German and Polish", async () => {
    await changeLocale("de", { persist: false });
    const { unmount } = render(<PlannerPanel />);
    expect(screen.getByRole("button", { name: "Verbindungen suchen" })).toBeTruthy();
    unmount();
    await changeLocale("pl", { persist: false });
    render(<PlannerPanel />);
    await searched();
    expect(rows()[0]?.textContent).toContain("Pociąg 1028");
    await waitFor(() =>
      expect(rows()[0]?.textContent).toContain("2 zapisane kursy, za mało do oceny"),
    );
  });

  it("has no accessibility violations with results", async () => {
    const { container } = render(<PlannerPanel />);
    await searched();
    const results = await runAxe(container, {
      rules: { "color-contrast": { enabled: false }, region: { enabled: false } },
    });
    expect(results.violations.map((violation) => violation.id)).toEqual([]);
  });
});

describe("planner options", () => {
  const ERFURT: PlannerStation = {
    ...BREMEN,
    id: "0c1b6a9e-0d6f-5c1d-9a51-6f3f1f3a2b10",
    name: "Erfurt Hbf",
    stopId: "de:16051:8010101",
  };

  describe("Enter in a station field", () => {
    const journeyAsks = () => requested.filter((url) => url.pathname.endsWith("/journeys"));

    async function takeHamburgWithEnter() {
      const to = screen.getByRole("combobox", { name: "To" });
      await userEvent.type(to, "Hamburg");
      await screen.findByRole("option", { name: /Hamburg Hbf/ });
      await userEvent.keyboard("{Enter}");
    }

    it("runs the search when it takes the last missing station", async () => {
      usePlannerStore.getState().setFrom(BREMEN);
      usePlannerStore.getState().setTime("2026-11-10T07:00");
      render(<PlannerPanel />);
      await takeHamburgWithEnter();
      expect(usePlannerStore.getState().to?.name).toBe("Hamburg Hbf");
      await waitFor(() => expect(rows()).toHaveLength(5));
      expect(journeyAsks()).toHaveLength(1);
    });

    it("runs the search with both stations chosen and no list open", async () => {
      usePlannerStore.getState().setFrom(BREMEN);
      usePlannerStore.getState().setTo(HAMBURG);
      usePlannerStore.getState().setTime("2026-11-10T07:00");
      render(<PlannerPanel />);
      await userEvent.click(screen.getByRole("combobox", { name: "To" }));
      await userEvent.keyboard("{Enter}");
      await waitFor(() => expect(rows()).toHaveLength(5));
      expect(journeyAsks()).toHaveLength(1);
    });

    it("only takes the station while the other end is still missing", async () => {
      render(<PlannerPanel />);
      await takeHamburgWithEnter();
      expect(usePlannerStore.getState().to?.name).toBe("Hamburg Hbf");
      await act(async () => undefined);
      expect(journeyAsks()).toHaveLength(0);
      expect(screen.queryByRole("alert")?.textContent ?? "").toBe("");
    });
  });

  it("hides Find journeys once the list answers the form and searches again on a changed option", async () => {
    render(<PlannerPanel />);
    await searched();
    expect(screen.queryByRole("button", { name: "Find journeys" })).toBeNull();
    await userEvent.click(screen.getByRole("radio", { name: "Regional only" }));
    await userEvent.click(screen.getByRole("radio", { name: "+5" }));
    await waitFor(() => {
      const last = requested.filter((url) => url.pathname.endsWith("/journeys")).at(-1);
      expect(last?.searchParams.get("preset")).toBe("regional");
      expect(last?.searchParams.get("transferBuffer")).toBe("5");
    });
    act(() => usePlannerStore.getState().setTime("2026-11-10T09:00"));
    expect(screen.getByRole("button", { name: "Find journeys" })).toBeTruthy();
  });

  it("steps the stay at a stop on the way and removes the stop", async () => {
    render(<PlannerPanel />);
    await userEvent.click(screen.getByRole("button", { name: "Add a stop" }));
    expect(document.activeElement).toBe(screen.getByRole("combobox", { name: "Via" }));
    act(() => usePlannerStore.getState().setVia(ERFURT));
    await userEvent.click(screen.getByRole("button", { name: "Longer stay" }));
    await userEvent.click(screen.getByRole("button", { name: "Longer stay" }));
    expect(usePlannerStore.getState().viaStay).toBe(30);
    await userEvent.click(screen.getByRole("button", { name: "Remove the stop on the way" }));
    expect(usePlannerStore.getState()).toMatchObject({ via: null, viaStay: 0 });
    expect(screen.getByRole("button", { name: "Add a stop" })).toBeTruthy();
  });

  it("shows the map's own time until another is chosen", () => {
    showAt("2026-11-06T16:20:31Z");
    render(<PlannerPanel />);
    const field = screen.getByLabelText<HTMLInputElement>("Time");
    expect(field.value).toBe("17:20");
    expect(screen.getByRole("button", { name: /^Day, Fri 6 Nov/ })).toBeTruthy();
    expect(screen.getByRole("group", { name: "Date and time" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Now" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("takes a typed time on its day, says when it cannot read one and keeps the day", async () => {
    showAt("2026-11-06T16:20:31Z");
    render(<PlannerPanel />);
    const field = screen.getByLabelText<HTMLInputElement>("Time");
    await userEvent.clear(field);
    await userEvent.type(field, "905{Enter}");
    expect(usePlannerStore.getState().time).toBe("2026-11-06T09:05");
    expect(field.value).toBe("09:05");
    expect(screen.getByRole("button", { name: "Now" }).getAttribute("aria-pressed")).toBe("false");
    await userEvent.clear(field);
    await userEvent.type(field, "25:70{Enter}");
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText("Type a time such as 17:45")).toBeTruthy();
    expect(usePlannerStore.getState().time).toBe("2026-11-06T09:05");
    await userEvent.keyboard("{Escape}");
    expect(field.value).toBe("09:05");
    expect(field.getAttribute("aria-invalid")).toBeNull();
  });

  it("closes on Escape, but not on the Escape a field of the form takes to undo its draft", async () => {
    showAt("2026-11-06T16:20:31Z");
    render(<PlannerPanel />);
    const field = screen.getByLabelText<HTMLInputElement>("Time");
    await userEvent.clear(field);
    await userEvent.type(field, "25:70");
    await userEvent.keyboard("{Escape}");
    expect(field.value).toBe("17:20");
    expect(usePanelStore.getState().active).toBe("journeys");
    field.blur();
    await userEvent.keyboard("{Escape}");
    expect(usePanelStore.getState().active).toBeNull();
  });

  it("chooses the day from a month calendar a month away, keeps the time and stops at the range", async () => {
    showAt("2026-11-06T16:20:31Z");
    render(<PlannerPanel />);
    await userEvent.click(screen.getByRole("button", { name: /^Day, Fri 6 Nov 2026/ }));
    const today = await screen.findByRole("button", { name: "Fri 6 Nov 2026" });
    expect(today.getAttribute("aria-pressed")).toBe("true");
    expect(today.getAttribute("aria-current")).toBe("date");
    expect(screen.getByRole("button", { name: "Wed 4 Nov 2026" }).hasAttribute("disabled")).toBe(
      true,
    );
    expect(screen.getByRole("button", { name: "Previous month" }).hasAttribute("disabled")).toBe(
      true,
    );
    await userEvent.click(screen.getByRole("button", { name: "Next month" }));
    expect(screen.getByText("December 2026")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Tue 22 Dec 2026" }));
    expect(usePlannerStore.getState().time).toBe("2026-12-22T17:20");
    expect(screen.getByRole("button", { name: /^Day, Tue 22 Dec 2026/ })).toBeTruthy();
  });

  it("walks the calendar with the keys across a month edge, one day holding the tab stop", async () => {
    showAt("2026-11-27T16:20:31Z");
    render(<PlannerPanel />);
    await userEvent.click(screen.getByRole("button", { name: /^Day, Fri 27 Nov/ }));
    const start = await screen.findByRole("button", { name: "Fri 27 Nov 2026" });
    start.focus();
    await userEvent.keyboard("{ArrowDown}");
    await vi.waitFor(() =>
      expect(document.activeElement?.getAttribute("aria-label")).toBe("Fri 4 Dec 2026"),
    );
    expect(screen.getByText("December 2026")).toBeTruthy();
    const stops = document.querySelectorAll("[data-slot=planner-calendar] [tabindex='0']");
    expect(stops).toHaveLength(1);
    await userEvent.keyboard("{Home}");
    await vi.waitFor(() =>
      expect(document.activeElement?.getAttribute("aria-label")).toBe("Mon 30 Nov 2026"),
    );
    expect(screen.getByText("November 2026")).toBeTruthy();
    await userEvent.keyboard("{PageDown}{Enter}");
    await vi.waitFor(() => expect(usePlannerStore.getState().time).toBe("2026-12-30T17:20"));
  });

  it("keeps Find journeys from searching while the typed time cannot be read", async () => {
    act(() => {
      usePlannerStore.getState().setFrom(BREMEN);
      usePlannerStore.getState().setTo(HAMBURG);
    });
    render(<PlannerPanel />);
    const field = screen.getByLabelText<HTMLInputElement>("Time");
    await userEvent.clear(field);
    await userEvent.type(field, "2599");
    const before = requested.length;
    await userEvent.click(screen.getByRole("button", { name: "Find journeys" }));
    expect(field.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText("Type a time such as 17:45")).toBeTruthy();
    expect(document.activeElement).toBe(field);
    expect(requested.slice(before).some((url) => url.pathname.endsWith("/journeys"))).toBe(false);
  });

  it("puts the focus in the first empty station after a search without one", async () => {
    render(<PlannerPanel />);
    await userEvent.click(screen.getByRole("button", { name: "Find journeys" }));
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("combobox", { name: "From" })),
    );
  });

  it("rings the whole station platter once and says why under it", async () => {
    render(<PlannerPanel />);
    await userEvent.click(screen.getByRole("button", { name: "Find journeys" }));
    const ends = document.querySelector("[data-slot=planner-ends]");
    expect(ends?.getAttribute("data-invalid")).toBe("true");
    const alert = screen.getByText("Choose a departure and a destination station");
    expect(alert.closest("[role=alert]")?.getAttribute("data-slot")).toBe("planner-problem");
    expect(ends?.nextElementSibling).toBe(alert.closest("[role=alert]"));
    expect(ends?.querySelectorAll("[aria-invalid=true]")).toHaveLength(2);
  });

  it("tells the change, the walk between platforms and the stay asked for", async () => {
    journeysAnswer = () => Response.json(FIXTURES.viaErfurt);
    render(<PlannerPanel />);
    await searched();
    const change = document.querySelector("[data-slot=journey-change]");
    expect(change?.textContent).toContain("Change, 1 h 41 min");
    expect(change?.textContent).toContain("Your stop on the way, 1 h 41 min");
    cleanup();
    journeysAnswer = () => Response.json(FIXTURES.regional);
    render(<PlannerPanel />);
    await searched();
    expect(screen.getAllByText(/from platform/)[0]?.textContent).toBe(
      "Walk 2 min from platform 2 to platform 3",
    );
  });

  it("shows the chance of a change only through the forecast's own component", async () => {
    journeysAnswer = () => Response.json(FIXTURES.viaErfurt);
    TRANSFER_CHANCE_SLOT.Chance = ({ plannedMinutes }) => <em>chance over {plannedMinutes}</em>;
    render(<PlannerPanel />);
    await searched();
    expect(screen.getByText("chance over 101")).toBeTruthy();
    TRANSFER_CHANCE_SLOT.Chance = null;
  });

  it("has no accessibility violations with a stop on the way and the other trains of a leg open", async () => {
    journeysAnswer = () => Response.json(FIXTURES.viaErfurt);
    act(() => usePlannerStore.getState().setVia(ERFURT));
    const { container } = render(<PlannerPanel />);
    await searched();
    await userEvent.click(
      screen.getAllByRole("button", { name: "Other trains here" })[0] as HTMLElement,
    );
    await waitFor(() => expect(usePlannerStore.getState().alternatives?.status).toBe("ready"));
    const results = await runAxe(container, {
      rules: { "color-contrast": { enabled: false }, region: { enabled: false } },
    });
    expect(results.violations.map((violation) => violation.id)).toEqual([]);
  });
});

describe("details beside the list", () => {
  it("shows the journey with its ends and day, and gives the focus back to its row on close", async () => {
    render(
      <>
        <PlannerPanel />
        <JourneyDetailsCard />
      </>,
    );
    await searched();
    const card = screen.getByRole("complementary", { name: "Journey details" });
    expect(card.textContent).toContain("Tue 10 Nov");
    await userEvent.click(within(card).getByRole("button", { name: "Close journey details" }));
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(document.activeElement).toBe(rows()[0]);
  });

  it("under its row on a narrower screen, closes on the first Escape and leaves the planner to the second", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(width < 1280px)",
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    render(<PlannerPanel />);
    await searched();
    await waitFor(() => expect(usePlannerStore.getState().selectedId).not.toBeNull());
    await userEvent.keyboard("{Escape}");
    expect(usePlannerStore.getState().selectedId).toBeNull();
    expect(usePanelStore.getState().active).toBe("journeys");
    expect(rows().length).toBeGreaterThan(0);
    await userEvent.keyboard("{Escape}");
    expect(usePanelStore.getState().active).toBeNull();
  });

  it("closes on the first Escape and leaves the planner with its journeys to the second", async () => {
    render(
      <>
        <PlannerPanel />
        <JourneyDetailsCard />
      </>,
    );
    await searched();
    expect(screen.getByRole("complementary", { name: "Journey details" })).toBeTruthy();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("complementary")).toBeNull();
    expect(usePanelStore.getState().active).toBe("journeys");
    expect(rows().length).toBeGreaterThan(0);
    await userEvent.keyboard("{Escape}");
    expect(usePanelStore.getState().active).toBeNull();
  });
});

describe("route button", () => {
  it("is pressed while the planner shows, takes the slot from statistics and gets the focus back on close", async () => {
    usePlannerStore.getState().closePlanner();
    render(
      <>
        <QuickEntries />
        <PlannerPanel />
      </>,
    );
    const route = screen.getByRole("button", { name: "Plan a journey" });
    const stats = screen.getByRole("button", { name: "Statistics" });
    await userEvent.click(stats);
    expect(stats.getAttribute("aria-pressed")).toBe("true");
    await userEvent.click(route);
    expect(route.getAttribute("aria-pressed")).toBe("true");
    expect(stats.getAttribute("aria-pressed")).toBe("false");
    await userEvent.click(screen.getByRole("button", { name: "Close journey planner" }));
    await waitFor(() => expect(document.activeElement).toBe(route));
    expect(route.getAttribute("aria-pressed")).toBe("false");
  });
});
