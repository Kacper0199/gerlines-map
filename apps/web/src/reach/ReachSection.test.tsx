// @vitest-environment happy-dom
import { changeLocale } from "@gerlines/i18n";
import type { ReachResponse } from "@gerlines/schema/reach";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { axeViolations, runAxe } from "../../test/helpers/axe.ts";
import { closeView } from "../components/shell/panel/navigate.ts";
import { usePlannerStore } from "../journeys/planner-store.ts";
import { resetPlaceStore, usePlaceStore } from "../state/place-store.ts";
import { initialState, useAppStore } from "../state/store.ts";
import { configureApiPresent } from "../state/world-clock.ts";
import { ReachSection } from "./ReachSection.tsx";
import { useReachStore } from "./store.ts";

const FRANKFURT = {
  id: "30a23232-6791-5f12-b051-9eeb831b14e8",
  name: "Frankfurt (Main) Hbf",
  lon: 8.6627,
  lat: 50.1068,
  eva: 8000105,
  dhid: "de:06412:10",
  lines: [],
  trainsToday: 1978,
};
const BERLIN = "3688c271-ff27-50c6-922b-ac8a840f4f55";
const ANSWER: ReachResponse = {
  from: { stopId: "de:06412:10", id: FRANKFURT.id },
  departAt: "2026-11-13T15:30:00.000Z",
  maxMinutes: 360,
  stations: [
    ["1bf0e9ce-b622-583b-a8b8-7f70e88b550e", "Köln Hbf", 6.9589, 50.9432, 75, 0],
    [BERLIN, "Berlin Hbf", 13.3691, 52.5256, 289, 1],
  ],
};

let asked: string[] = [];
let answer: ReachResponse = ANSWER;

beforeEach(async () => {
  await changeLocale("en");
  asked = [];
  answer = ANSWER;
  resetPlaceStore();
  useAppStore.setState(initialState());
  useAppStore.setState(({ status }) => ({
    status: { ...status, state: "recorded", dataTimeMs: Date.parse("2026-11-13T15:22:10Z") },
  }));
  usePlaceStore.getState().selectStation(FRANKFURT);
  useReachStore.getState().open(FRANKFURT.id);
  vi.stubGlobal("matchMedia", () => ({
    matches: true,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  }));
  vi.stubGlobal("fetch", async (input: string) => {
    asked.push(String(input));
    if (String(input).includes("/reach?")) return Response.json(answer);
    if (String(input).includes("/stations/")) {
      return Response.json({
        ...FRANKFURT,
        kind: "station",
        id: BERLIN,
        name: "Berlin Hbf",
        dhid: "de:11000:900003201",
        stopId: "de:11000:900003201",
      });
    }
    return Response.json({ error: "router_unavailable" }, { status: 503 });
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  configureApiPresent();
  usePlannerStore.getState().reset();
  useReachStore.getState().close();
});

const isCount = (text: string) => (_: string, element: Element | null) =>
  element?.tagName === "P" && element.textContent === text;
const counted = (text: string) => screen.findByText(isCount(text));
const countNow = (text: string) => screen.getByText(isCount(text));

describe("ReachSection", () => {
  it("offers Try again when the reach could not be read, and asks again when pressed", async () => {
    let failing = true;
    vi.stubGlobal("fetch", async (input: string) => {
      asked.push(String(input));
      return failing
        ? Response.json({ error: "router_unavailable" }, { status: 503 })
        : Response.json(answer);
    });
    render(<ReachSection station={FRANKFURT} />);
    const again = await screen.findByRole("button", { name: "Try again" });
    expect(asked).toHaveLength(1);
    failing = false;
    await userEvent.click(again);
    expect(await counted("1 station")).toBeTruthy();
    expect(asked).toHaveLength(2);
  });

  it("names each journey row by its visible text in the order it is read", async () => {
    const { container } = render(<ReachSection station={FRANKFURT} />);
    await counted("1 station");
    fireEvent.change(screen.getByRole("slider"), { target: { value: "300" } });
    const row = screen.getByRole("button", { name: /^Berlin Hbf/ });
    expect(row.hasAttribute("aria-label")).toBe(false);
    const results = await runAxe(container, {
      runOnly: { type: "rule", values: ["label-content-name-mismatch"] },
    });
    expect(results.violations).toEqual([]);
  });

  it("asks for the next quarter hour of the map's clock and follows the slider", async () => {
    const { container } = render(<ReachSection station={FRANKFURT} />);
    expect(await counted("1 station")).toBeTruthy();
    expect(asked).toEqual(["/api/v1/reach?from=de%3A06412%3A10&at=2026-11-13T15:30:00.000Z"]);
    expect(screen.queryByText("Berlin Hbf")).toBeNull();
    fireEvent.change(screen.getByRole("slider"), { target: { value: "300" } });
    expect(countNow("2 stations")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /^Berlin Hbf .*km as the crow flies .*change/ }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "How this map is counted" })).toBeTruthy();
    expect(asked).toHaveLength(1);
    expect(await axeViolations(container)).toEqual([]);
  });

  it("opens the planner with the same departure for a station picked in the list", async () => {
    render(<ReachSection station={FRANKFURT} />);
    await counted("1 station");
    fireEvent.change(screen.getByRole("slider"), { target: { value: "300" } });
    await userEvent.click(screen.getByRole("button", { name: /Berlin Hbf/ }));
    await vi.waitFor(() => expect(usePlannerStore.getState().to?.name).toBe("Berlin Hbf"));
    const { from, time, open } = usePlannerStore.getState();
    expect([from?.name, time, open]).toEqual(["Frankfurt (Main) Hbf", "2026-11-13T16:30", true]);
  });

  it("comes back from the planner with the same edge", async () => {
    render(<ReachSection station={FRANKFURT} />);
    await counted("1 station");
    fireEvent.change(screen.getByRole("slider"), { target: { value: "300" } });
    await userEvent.click(screen.getByRole("button", { name: /Berlin Hbf/ }));
    await vi.waitFor(() => expect(usePlannerStore.getState().open).toBe(true));
    expect(usePlaceStore.getState().station).toBeNull();
    cleanup();
    closeView("journeys");
    expect(usePlannerStore.getState().open).toBe(false);
    expect(usePlaceStore.getState().station?.id).toBe(FRANKFURT.id);
    expect(useReachStore.getState()).toMatchObject({
      stationId: FRANKFURT.id,
      minutes: 300,
      origin: null,
    });
    render(<ReachSection station={FRANKFURT} />);
    expect(await counted("2 stations")).toBeTruthy();
  });

  it("says when the router finds nothing or looks less far", async () => {
    answer = { ...ANSWER, maxMinutes: 90, stations: ANSWER.stations.slice(0, 1) };
    render(<ReachSection station={FRANKFURT} />);
    expect(await screen.findByText(/looks only 1 h 30 min ahead/)).toBeTruthy();
    fireEvent.change(screen.getByRole("slider"), { target: { value: "300" } });
    expect(useReachStore.getState().minutes).toBe(90);
    cleanup();
    answer = { ...ANSWER, stations: [] };
    render(<ReachSection station={FRANKFURT} />);
    expect(await screen.findByText(/No trains from here were found/)).toBeTruthy();
  });
});

const statusBody = (at: string) => ({
  at,
  live: { confirmedAt: null, frameAgeSeconds: null, staleAfterSeconds: 30, state: "down" },
  sources: [],
});

describe("ReachSection with the live data out from the first load", () => {
  it("leaves at the API's present, or says the time is not known with Try again", async () => {
    configureApiPresent({ monotonic: () => 20_000 });
    useAppStore.setState({ status: { ...initialState().status, state: "error" } });
    let statusUp = false;
    vi.stubGlobal("fetch", async (input: string) => {
      asked.push(String(input));
      if (input === "/api/v1/status") {
        return statusUp
          ? Response.json(statusBody("2026-11-13T15:22:10Z"))
          : Response.json({}, { status: 503 });
      }
      return Response.json(answer);
    });
    render(<ReachSection station={FRANKFURT} />);
    expect(await screen.findByText("The time on the map is not known")).toBeTruthy();
    expect(asked.some((url) => url.includes("/reach?"))).toBe(false);
    statusUp = true;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await counted("1 station")).toBeTruthy();
    expect(asked.find((url) => url.includes("/reach?"))).toContain("at=2026-11-13T15:30");
  });
});
