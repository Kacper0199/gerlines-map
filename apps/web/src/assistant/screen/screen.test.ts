// @vitest-environment happy-dom
import type { ScreenAction } from "@gerlines/assistant-contract";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { seedTripOfKey } from "../../hooks/use-frame-trip.ts";
import { useLayers } from "../../layers/store.ts";
import { liveTrainId } from "../../live/train-ids.ts";
import { usePlaybackStore } from "../../playback/store.ts";
import { resetPlaceStore, usePlaceStore } from "../../state/place-store.ts";
import { initialState, useAppStore } from "../../state/store.ts";
import { keepSideFor, sideKeptFor } from "./kept-side.ts";
import { runAction } from "./run.ts";
import { readScreen, undoAction } from "./snapshot.ts";
import { createScreenActions } from "./store.ts";

const STATION = "6f1d8a52-0c5e-4b7a-8f0e-2d9b6a4c3e21";
const TRAIN = "0f6c2f0e-5b1c-4c58-9d55-3a8f8a2b7c11";

const stationBody = {
  kind: "station",
  id: STATION,
  name: "Köln Hbf",
  lon: 6.958729,
  lat: 50.94303,
  eva: 8000207,
  dhid: "de:05315:11201",
  lines: [],
  linesOmitted: 0,
  trainsToday: 1196,
  stopId: "de:05315:11201",
};

const answering = (status: number, body: unknown) => async () => Response.json(body, { status });

beforeEach(() => {
  useAppStore.setState(initialState());
  resetPlaceStore();
  keepSideFor(null);
});

describe("running an action", () => {
  it("selects a station the API knows, flies there and keeps the assistant side for it", async () => {
    const result = await runAction(
      { type: "openStation", stationId: STATION },
      answering(200, stationBody),
    );
    expect(result).toBe("done");
    expect(usePlaceStore.getState().station?.name).toBe("Köln Hbf");
    expect(usePlaceStore.getState().camera?.target.kind).toBe("point");
    expect(sideKeptFor(STATION)).toBe(true);
  });

  it("opens a train named in History by its trip, never by its live key, and keeps the assistant side", async () => {
    usePlaybackStore.setState({
      state: {
        phase: "paused",
        playing: false,
        position: 1794569400,
        speed: 1,
        windowStart: 1794567600,
        windowEnd: 1794571200,
        windowRevision: "2ef62eba852e",
        error: null,
        notice: null,
      },
    });
    const fetch = vi.fn(answering(200, {}));
    try {
      expect(await runAction({ type: "openTrain", trainId: TRAIN }, fetch)).toBe("done");
      expect(useAppStore.getState().selectedId).toBe(TRAIN);
      expect(sideKeptFor(TRAIN)).toBe(true);
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      usePlaybackStore.setState({ state: null });
    }
  });

  it("follows a station id the API resolves to its current station", async () => {
    const old = "da2d8861-0000-4000-8000-000000000001";
    const result = await runAction(
      { type: "openStation", stationId: old },
      answering(200, stationBody),
    );
    expect(result).toBe("done");
    expect(usePlaceStore.getState().station?.id).toBe(STATION);
    expect(sideKeptFor(STATION)).toBe(true);
  });

  it("changes nothing for an id the API does not know or cannot answer", async () => {
    const action: ScreenAction = { type: "flyTo", target: { kind: "train", trainId: TRAIN } };
    expect(await runAction(action, answering(404, {}))).toBe("missing");
    expect(await runAction(action, answering(503, {}))).toBe("error");
    expect(await runAction({ type: "openStation", stationId: STATION }, answering(404, {}))).toBe(
      "missing",
    );
    expect(useAppStore.getState().selectedId).toBeNull();
  });

  it("refuses a Land that is none and switches the works layer", async () => {
    const land: ScreenAction = { type: "flyTo", target: { kind: "land", landCode: "DE-XX" } };
    expect(await runAction(land)).toBe("missing");
    expect(await runAction({ type: "setLayer", layer: "works", visible: true })).toBe("done");
    expect(await runAction({ type: "setLayer", layer: "works", visible: false })).toBe("done");
  });

  it("starts a playback only for a time a recording covers", async () => {
    const send = vi.fn();
    const start = Date.parse("2026-11-06T16:00:00Z") / 1000;
    usePlaybackStore.setState({
      send,
      listStatus: "ready",
      list: {
        windows: [{ start, end: start + 3600, revision: "r", shapeEpoch: 1 }],
        limits: { windowSeconds: 3600, maxAgeSeconds: 0, settleSeconds: 0 },
      },
    });
    expect(await runAction({ type: "setTime", at: "2026-11-06T18:00:00Z" })).toBe("time");
    expect(send).not.toHaveBeenCalled();
    expect(await runAction({ type: "setTime", at: "2026-11-06T16:30:00Z" })).toBe("done");
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({ action: "start", at: start + 1800 }),
    );
  });
});

describe("undo", () => {
  it("takes back the colour mode and a layer and leaves the rest", async () => {
    const before = readScreen();
    const colour: ScreenAction = { type: "setColourMode", mode: "delay" };
    const layer: ScreenAction = { type: "setLayer", layer: "warnings", visible: true };
    await runAction(colour);
    await runAction(layer);
    undoAction(colour, before);
    expect(useAppStore.getState().colourMode).toBe("category");
    expect(useLayers.getState().on.warnings).toBe(true);
    undoAction(layer, before);
    expect(useLayers.getState().on.warnings).toBe(false);
  });

  it("brings the earlier selection back without leaving the assistant side", async () => {
    seedTripOfKey(77, TRAIN);
    useAppStore.getState().select(liveTrainId(77));
    const before = readScreen();
    const action: ScreenAction = { type: "openStation", stationId: STATION };
    await runAction(action, answering(200, stationBody));
    undoAction(action, before);
    expect(useAppStore.getState().selectedId).toBe(liveTrainId(77));
    expect(usePlaceStore.getState().station).toBeNull();
    expect(sideKeptFor(liveTrainId(77))).toBe(true);
  });
});

describe("the side kept for a subject", () => {
  it("ends when another card opens", () => {
    keepSideFor(TRAIN);
    seedTripOfKey(78, TRAIN);
    expect(sideKeptFor(liveTrainId(78))).toBe(true);
    expect(sideKeptFor(STATION)).toBe(false);
    expect(sideKeptFor(TRAIN)).toBe(false);
  });
});

describe("traces", () => {
  const action: ScreenAction = { type: "setColourMode", mode: "delay" };

  function actions(result: "done" | "missing") {
    const run = vi.fn(async () => result);
    const undo = vi.fn();
    return { run, undo, store: createScreenActions({ run, undo, read: readScreen }) };
  }

  it("applies an action once and only one the contract knows", async () => {
    const { store, run } = actions("done");
    store.getState().apply("m:a", action);
    store.getState().apply("m:a", action);
    store.getState().apply("m:b", { type: "openUrl", url: "https://x.test" });
    await vi.waitFor(() => expect(store.getState().traces["m:a"]?.status).toBe("done"));
    expect(run).toHaveBeenCalledTimes(1);
    expect(store.getState().traces["m:b"]).toBeUndefined();
  });

  it("offers no undo for an action that failed", async () => {
    const { store, undo } = actions("missing");
    await store.getState().run("m:a", action);
    expect(store.getState().traces["m:a"]).toEqual({ status: "failed", reason: "missing" });
    store.getState().undo("m:a", action);
    expect(undo).not.toHaveBeenCalled();
  });

  it("undoes once and can run again", async () => {
    const { store, undo } = actions("done");
    await store.getState().run("m:a", action);
    store.getState().undo("m:a", action);
    store.getState().undo("m:a", action);
    expect(undo).toHaveBeenCalledTimes(1);
    await store.getState().run("m:a", action);
    expect(store.getState().traces["m:a"]?.status).toBe("done");
  });
});
