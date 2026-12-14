// @vitest-environment happy-dom
import { changeLocale } from "@gerlines/i18n";
import type { StationBoard } from "@gerlines/schema/station-board";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { axeViolations } from "../../test/helpers/axe.ts";
import { resetPlaceStore } from "../state/place-store.ts";
import { initialState, useAppStore } from "../state/store.ts";
import { configureApiPresent } from "../state/world-clock.ts";
import { BoardView } from "./BoardView.tsx";
import { BOARD_NOW, boardAnswer, boardRow, KOELN } from "./fixtures.ts";
import { useBoardStore } from "./store.ts";

const STATION = {
  id: KOELN,
  name: "Köln Hbf",
  lon: 6.95,
  lat: 50.94,
  eva: 8000207,
  dhid: null,
  lines: [],
  trainsToday: 1207,
};

const ICE = boardRow({
  minute: 2,
  delay: 18,
  train: {
    title: "ICE 28",
    category: "hsr",
    tripInstanceId: "11111111-1111-4111-8111-111111111111",
  },
  end: { stopPlaceId: "00000000-0000-4000-8000-0000000000bb", name: "Dortmund Hbf" },
  platform: { scheduled: "5 A-C", actual: "4 A-C", changed: true },
  causes: ["infrastructure.signal"],
});
const CANCELLED = boardRow({ minute: 4, delay: null, state: "cancelled", cancelledScope: "run" });
const S12 = boardRow({ minute: 9, delay: 0, train: { title: "S12", category: "sbahn" } });

let asked: URL[] = [];

function serve(answer: (url: URL) => { status: number; body: unknown }): void {
  asked = [];
  vi.stubGlobal("fetch", async (input: string) => {
    const url = new URL(input, "http://gerlines.test");
    asked.push(url);
    const { status, body } = answer(url);
    return new Response(JSON.stringify(body), { status });
  });
}

const board = (more: Partial<StationBoard> = {}) => ({
  status: 200,
  body: boardAnswer([ICE, CANCELLED, S12], more),
});

beforeEach(async () => {
  await changeLocale("en");
  resetPlaceStore();
  useAppStore.setState(initialState());
  useAppStore.setState(({ status }) => ({
    status: { ...status, state: "recorded", dataTimeMs: BOARD_NOW + 4_000 },
  }));
  useBoardStore.setState({ stationId: null });
  useBoardStore.getState().enter(KOELN);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  configureApiPresent();
});

describe("BoardView", () => {
  it("asks for the board at the map's clock and reads each row out whole", async () => {
    serve(() => board());
    render(<BoardView station={STATION} direction="departures" />);
    const row = await screen.findByRole("button", { name: /Dortmund Hbf/ });
    expect(asked[0]?.searchParams.get("at")).toBe("2026-11-13T15:00:00.000Z");
    expect(row.textContent).toContain("ICE 28");
    expect(row.textContent).toContain("18 minutes late");
    expect(row.textContent).toContain("Signal fault");
    expect(within(row).getByText("Platform 4 A-C")).toBeTruthy();
    expect(within(row).getByText("5 A-C").closest("s")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Cancelled/ })).toBeTruthy();
  });

  it("keeps the platform column in every row once one row has a platform, with a missing mark where none is known", async () => {
    const bare = { ...S12, platform: { scheduled: null, actual: null, changed: null } };
    serve(() => ({ status: 200, body: boardAnswer([ICE, bare]) }));
    render(<BoardView station={STATION} direction="arrivals" />);
    const s12 = await screen.findByRole("button", { name: /S12/ });
    const cell = s12.querySelector("[data-slot=board-platform]");
    expect(cell?.textContent).toBe("–");
    const head = document.querySelector("[data-slot=board-platform-head]");
    expect(head?.textContent).toBe("Platform");
    expect(head?.className).toContain("w-12");
    expect(cell?.className).toContain("w-12");
  });

  it("gives no platform column to a board where fewer than half the rows know one, and keeps a known platform in its row's line", async () => {
    const none = { scheduled: null, actual: null, changed: null };
    const other = boardRow({ minute: 12, delay: 0, train: { title: "RE 1", category: "rfast" } });
    const bare = [CANCELLED, S12, other].map((row) => ({ ...row, platform: none }));
    serve(() => ({ status: 200, body: boardAnswer([ICE, ...bare]) }));
    render(<BoardView station={STATION} direction="departures" />);
    const ice = await screen.findByRole("button", { name: /Dortmund Hbf/ });
    expect(document.querySelector("[data-slot=board-platform-head]")).toBeNull();
    expect(document.querySelector("[data-slot=board-platform]")).toBeNull();
    const line = ice.querySelector("[data-slot=board-line]");
    expect(line && within(line as HTMLElement).getByText("Platform 4 A-C")).toBeTruthy();
  });

  it("has no axe violations, its filters included", async () => {
    serve(() => board());
    const { container } = render(<BoardView station={STATION} direction="departures" />);
    await screen.findByRole("button", { name: /Dortmund Hbf/ });
    expect(await axeViolations(container)).toEqual([]);
  });

  it("filters by kind of train and says when nothing is left", async () => {
    const user = userEvent.setup();
    serve(() => board());
    render(<BoardView station={STATION} direction="departures" />);
    await user.click(await screen.findByRole("button", { name: "S-Bahn" }));
    expect(screen.queryByRole("button", { name: /Dortmund Hbf/ })).toBeNull();
    expect(screen.getByRole("button", { name: /S12/ })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Platform, All platforms" }));
    await user.click(await screen.findByRole("menuitemradio", { name: "Platform 4" }));
    expect(screen.getByText(/No train matches the filter until/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Show all trains" }));
    expect(screen.getByRole("button", { name: /Dortmund Hbf/ })).toBeTruthy();
  });

  it("goes an hour back with the present marked", async () => {
    const user = userEvent.setup();
    const gone = boardRow({ minute: -20, delay: 1, train: { title: "RB27" } });
    serve((url) =>
      url.searchParams.has("from")
        ? { status: 200, body: boardAnswer([gone, ICE, CANCELLED, S12]) }
        : board(),
    );
    render(<BoardView station={STATION} direction="departures" />);
    await user.click(await screen.findByRole("button", { name: "Show an hour earlier" }));
    expect(await screen.findByRole("button", { name: /RB27/ })).toBeTruthy();
    expect(screen.getByText(/Now, 16:00/)).toBeTruthy();
    expect(asked.at(-1)?.searchParams.get("from")).toBe("2026-11-13T14:00:00.000Z");
  });

  it("opens the train of a row", async () => {
    const user = userEvent.setup();
    serve(() => board());
    render(<BoardView station={STATION} direction="departures" />);
    await user.click(await screen.findByRole("button", { name: /Dortmund Hbf/ }));
    expect(useAppStore.getState().selectedId).toBe("11111111-1111-4111-8111-111111111111");
  });

  it("names the reason when there is no board, with a way to try again", async () => {
    serve(() => ({ status: 404, body: { error: "no_timetable" } }));
    render(<BoardView station={STATION} direction="departures" />);
    expect(await screen.findByText("No timetable is loaded for this day")).toBeTruthy();
    serve(() => board());
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("button", { name: /Dortmund Hbf/ })).toBeTruthy();
  });

  it("shows the first cause whole with a count of the others, all of them for screen readers", async () => {
    serve(() => ({
      status: 200,
      body: boardAnswer([
        boardRow({ delay: 9, causes: ["infrastructure.signal", "infrastructure.track"] }),
      ]),
    }));
    render(<BoardView station={STATION} direction="departures" />);
    const row = await screen.findByRole("button", { name: /Aachen Hbf/ });
    const notes = row.querySelector("[data-slot=board-notes]");
    expect(notes?.firstElementChild?.textContent).toBe("Signal fault");
    expect(notes?.firstElementChild?.className).toContain("text-ink-muted");
    expect(notes?.textContent).toContain("+1");
    expect(notes?.textContent).toContain("and 1 more: Track damaged");
    expect(row.textContent).not.toContain("…");
  });

  it("names the stops on the way whole, each after the first behind its comma", async () => {
    serve(() => ({
      status: 200,
      body: boardAnswer([
        boardRow({
          via: [
            { stopPlaceId: null, name: "Köln-Ehrenfeld", state: "scheduled" },
            { stopPlaceId: null, name: "Düren", state: "scheduled" },
          ],
        }),
      ]),
    }));
    render(<BoardView station={STATION} direction="departures" />);
    const row = await screen.findByRole("button", { name: /Aachen Hbf/ });
    const names = [...(row.querySelector("[data-slot=via-stops]")?.children ?? [])].map(
      (item) => item.textContent,
    );
    expect(names).toEqual(["", "via Köln-Ehrenfeld", ", Düren"]);
  });

  it("never shows a cause that names persons, only the one neutral wording", async () => {
    serve(() => ({
      status: 200,
      body: boardAnswer([
        boardRow({
          causes: ["external.emergency"],
          train: { title: "RE901", line: "RE901", trainNumber: "990001" },
          end: { stopPlaceId: "00000000-0000-4000-8000-0000000000cc", name: "Beispielstadt Hbf" },
        }),
      ]),
    }));
    render(<BoardView station={STATION} direction="departures" />);
    const row = await screen.findByRole("button", { name: /Beispielstadt Hbf/ });
    expect(row.textContent).toContain("Emergency operation");
  });
});

describe("BoardView with the live data out from the first load", () => {
  const status = (at: string) => ({
    status: 200,
    body: {
      at,
      live: { confirmedAt: null, frameAgeSeconds: null, staleAfterSeconds: 30, state: "down" },
      sources: [],
    },
  });

  beforeEach(() => {
    configureApiPresent({ monotonic: () => 20_000 });
    useAppStore.setState({ status: { ...initialState().status, state: "error" } });
  });

  it("asks for the board at the API's present once the map's instant does not come", async () => {
    serve((url) => (url.pathname === "/api/v1/status" ? status("2026-11-13T15:00:20Z") : board()));
    render(<BoardView station={STATION} direction="departures" />);
    expect(await screen.findByRole("button", { name: /Dortmund Hbf/ })).toBeTruthy();
    const read = asked.find((url) => url.pathname.endsWith("/board"));
    expect(read?.searchParams.get("at")).toBe("2026-11-13T15:00:00.000Z");
  });

  it("says the time is not known when the API cannot name it, and Try again reads the board", async () => {
    let up = false;
    serve((url) =>
      url.pathname === "/api/v1/status"
        ? up
          ? status("2026-11-13T15:00:20Z")
          : { status: 503, body: {} }
        : board(),
    );
    render(<BoardView station={STATION} direction="departures" />);
    expect(await screen.findByText("The time on the map is not known")).toBeTruthy();
    expect(asked.some((url) => url.pathname.endsWith("/board"))).toBe(false);
    up = true;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("button", { name: /Dortmund Hbf/ })).toBeTruthy();
  });
});
