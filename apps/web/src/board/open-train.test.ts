// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { liveTrainId } from "../live/train-ids.ts";
import { resetPlaceStore, usePlaceStore } from "../state/place-store.ts";
import { initialState, useAppStore } from "../state/store.ts";
import { KOELN } from "./fixtures.ts";
import { openTrainFromBoard } from "./open-train.ts";
import { useBoardStore } from "./store.ts";

const TRAIN = "11111111-1111-4111-8111-111111111111";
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

beforeEach(() => {
  resetPlaceStore();
  useAppStore.setState(initialState());
  usePlaceStore.getState().selectStation(STATION);
  openTrainFromBoard(STATION, TRAIN, "row");
});

describe("a train opened from a board", () => {
  it("takes the station's place and gives it back when the card closes", () => {
    expect(useAppStore.getState().selectedId).toBe(TRAIN);
    expect(usePlaceStore.getState().station).toBeNull();
    expect(usePlaceStore.getState().returnStation?.name).toBe("Köln Hbf");
    useAppStore.getState().select(liveTrainId(42));
    expect(usePlaceStore.getState().station).toBeNull();
    useAppStore.getState().select(null);
    expect(usePlaceStore.getState().station?.id).toBe(KOELN);
    expect(usePlaceStore.getState().returnStation).toBeNull();
    expect(useBoardStore.getState().openedKey).toBe("row");
  });

  it("does not bring the station back after another train was picked", () => {
    useAppStore.getState().select(liveTrainId(42));
    useAppStore.getState().select(liveTrainId(43));
    expect(usePlaceStore.getState().returnStation).toBeNull();
    useAppStore.getState().select(null);
    expect(usePlaceStore.getState().station).toBeNull();
  });

  it("leaves another station that was chosen meanwhile alone", () => {
    const bonn = { ...STATION, id: "22222222-2222-4222-8222-222222222222", name: "Bonn Hbf" };
    usePlaceStore.getState().selectStation(bonn);
    useAppStore.getState().select(null);
    expect(usePlaceStore.getState().station?.name).toBe("Bonn Hbf");
  });
});
