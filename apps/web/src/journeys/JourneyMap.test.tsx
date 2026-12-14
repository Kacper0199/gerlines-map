// @vitest-environment happy-dom
import type { Journey } from "@gerlines/schema/journeys";
import { cleanup, render } from "@testing-library/react";
import { act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PHONE_QUERY } from "../hooks/use-media-query.ts";
import type { TrainMap } from "../map/train-map.ts";
import { resetPanelStore, usePanelStore } from "../state/panel-store.ts";
import { FIXTURES } from "./fixtures.ts";
import { JourneyMap } from "./JourneyMap.tsx";
import { usePlannerStore } from "./planner-store.ts";

vi.mock("./journey-layer.ts", async (original) => ({
  ...(await original<typeof import("./journey-layer.ts")>()),
  JourneyLayer: class {
    show(): void {}
    emphasise(): void {}
    dispose(): void {}
  },
}));
vi.mock("../map/poll-for.ts", () => ({
  pollFor: <T,>(read: () => T | null, found: (value: T) => void) => {
    const value = read();
    if (value !== null) found(value);
    return () => undefined;
  },
}));

const journeys = FIXTURES.bremenHamburg.journeys as Journey[];
const first = journeys[0] as Journey;
const second = journeys[1] as Journey;

function mapHandle(zoom = 5.2) {
  const fitGuestBounds = vi.fn();
  const leaveGuestFit = vi.fn();
  const setTrainDim = vi.fn();
  const map = {
    maplibre: { loaded: () => true, once: vi.fn(), off: vi.fn(), getZoom: () => zoom },
    fitGuestBounds,
    leaveGuestFit,
    setTrainDim,
  };
  return {
    handle: { current: map as unknown as TrainMap },
    fitGuestBounds,
    leaveGuestFit,
    setTrainDim,
  };
}

function show(journey: Journey | null): void {
  usePlannerStore.setState({
    open: true,
    results: { status: "ready", journeys, reliability: null } as never,
    selectedId: journey?.id ?? null,
  });
}

const initial = usePlannerStore.getState();

beforeEach(() => {
  resetPanelStore();
  usePlannerStore.setState(initial, true);
  window.innerWidth = 1440;
  window.innerHeight = 900;
});
afterEach(cleanup);

function onPhone(): void {
  window.innerWidth = 390;
  window.innerHeight = 844;
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query) => ({ matches: query === PHONE_QUERY }) as MediaQueryList,
  );
}

describe("the empty planner on the phone", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    onPhone();
    usePanelStore.getState().open("journeys");
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("fits the country above the sheet, and again once the planner is closed", () => {
    const t = mapHandle();
    const planner = render(<JourneyMap handle={t.handle} />);
    act(() => void vi.advanceTimersByTime(400));
    expect(t.fitGuestBounds).toHaveBeenCalledTimes(1);
    planner.unmount();
    act(() => void vi.advanceTimersByTime(400));
    expect(t.fitGuestBounds).toHaveBeenCalledTimes(2);
  });

  it("leaves a closer view alone", () => {
    const t = mapHandle(11);
    render(<JourneyMap handle={t.handle} />);
    act(() => void vi.advanceTimersByTime(400));
    expect(t.fitGuestBounds).not.toHaveBeenCalled();
  });
});

describe("JourneyMap", () => {
  it("fits the shown journey while the planner holds the panel, inside padding the map can hold", () => {
    const t = mapHandle();
    usePanelStore.getState().open("journeys");
    show(first);
    render(<JourneyMap handle={t.handle} />);
    expect(t.fitGuestBounds).toHaveBeenCalledTimes(1);
    const [bounds, fit] = t.fitGuestBounds.mock.calls[0] as [
      [[number, number], [number, number]],
      { padding: { left: number; right: number; top: number; bottom: number }; maxZoom: number },
    ];
    expect(bounds[0][0]).toBeLessThan(bounds[1][0]);
    expect(fit.padding.left + fit.padding.right).toBeLessThan(1440 - 200);
    expect(fit.padding.top + fit.padding.bottom).toBeLessThan(900 - 200);
    expect(fit.maxZoom).toBe(12);
  });

  it("does not move the camera of a train card that covers the planner, and fits again when the planner is back", () => {
    const t = mapHandle();
    usePanelStore.getState().open("journeys");
    show(first);
    render(<JourneyMap handle={t.handle} />);
    act(() => usePanelStore.getState().suspend());
    act(() => show(second));
    expect(t.fitGuestBounds).toHaveBeenCalledTimes(1);
    act(() => usePanelStore.getState().resume());
    expect(t.fitGuestBounds).toHaveBeenCalledTimes(2);
  });

  it("fades the other trains only while the planner holds the panel, not under a train or station card", () => {
    const t = mapHandle();
    usePanelStore.getState().open("journeys");
    show(first);
    render(<JourneyMap handle={t.handle} />);
    expect(t.setTrainDim.mock.calls.at(-1)?.[0]).toBe(0.25);
    act(() => usePanelStore.getState().suspend());
    expect(t.setTrainDim.mock.calls.at(-1)).toEqual([1]);
    act(() => usePanelStore.getState().resume());
    expect(t.setTrainDim.mock.calls.at(-1)?.[0]).toBe(0.25);
  });

  it("does not fit a journey that waits behind a card from the start", () => {
    const t = mapHandle();
    show(first);
    render(<JourneyMap handle={t.handle} />);
    expect(t.fitGuestBounds).not.toHaveBeenCalled();
  });

  it("gives the camera up when no journey is shown any more", () => {
    const t = mapHandle();
    usePanelStore.getState().open("journeys");
    show(first);
    render(<JourneyMap handle={t.handle} />);
    expect(t.leaveGuestFit).not.toHaveBeenCalled();
    act(() => show(null));
    expect(t.leaveGuestFit).toHaveBeenCalledTimes(1);
  });
});
