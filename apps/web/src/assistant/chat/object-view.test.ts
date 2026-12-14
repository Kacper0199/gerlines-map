// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { resetPanelStore, usePanelStore } from "../../state/panel-store.ts";
import { resetPlaceStore, usePlaceStore } from "../../state/place-store.ts";
import { useSideStore } from "../../state/side-store.ts";
import { initialState, useAppStore } from "../../state/store.ts";
import { useStatsStore } from "../../stats/store.ts";
import { returnToAssistant, useAssistantReturn } from "../object-return.ts";
import { keepSideFor, sideKeptFor } from "../screen/kept-side.ts";
import {
  closeObject,
  openInExplore,
  showObject,
  showSources,
  statsAreaOf,
  useObjectView,
} from "./object-view.ts";

const STATION = "6f1d8a52-0c5e-4b7a-8f0e-2d9b6a4c3e21";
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
  resetPanelStore();
  keepSideFor(null);
  useSideStore.getState().setSide("assistant");
  useObjectView.setState({ shown: null, status: "ready", turn: 0 });
  useAssistantReturn.setState({ waiting: false });
});

describe("an object of an answer", () => {
  it("opens a station over the conversation and keeps the assistant side", async () => {
    await showObject(
      { kind: "station", id: STATION, label: "Köln Hbf", at: null },
      "chip-1",
      answering(200, stationBody),
    );
    expect(useObjectView.getState()).toMatchObject({
      shown: { kind: "station", id: STATION, chip: "chip-1" },
      status: "done",
    });
    expect(usePlaceStore.getState().station?.name).toBe("Köln Hbf");
    expect(sideKeptFor(STATION)).toBe(true);
  });

  it("drops a slow earlier open when a later object or a close came first", async () => {
    let answer: (response: Response) => void = () => undefined;
    const slow = () =>
      new Promise<Response>((resolve) => {
        answer = resolve;
      });
    const station = { kind: "station" as const, id: STATION, label: "Köln Hbf", at: null };
    const first = showObject(station, "chip-1", slow);
    await showObject(
      { kind: "stat", id: "network", label: "Statistics of Germany", at: null },
      "chip-2",
    );
    answer(Response.json(stationBody));
    await first;
    expect(usePlaceStore.getState().station).toBeNull();
    expect(useObjectView.getState()).toMatchObject({ shown: { kind: "stat" }, status: "done" });

    const closed = showObject(station, "chip-1", slow);
    closeObject();
    answer(Response.json(stationBody));
    await closed;
    expect(usePlaceStore.getState().station).toBeNull();
    expect(useObjectView.getState().shown).toBeNull();
  });

  it("says when the data does not hold it", async () => {
    await showObject(
      { kind: "station", id: STATION, label: "Köln Hbf", at: null },
      null,
      answering(404, {}),
    );
    expect(useObjectView.getState().status).toBe("missing");
  });

  it("opens statistics of an area and closes them again with the view, keeping a map selection", async () => {
    await showObject(
      { kind: "stat", id: "land:DE-BY", label: "Statistics of Bayern", at: null },
      null,
    );
    expect(useStatsStore.getState().area).toEqual({ kind: "land", code: "DE-BY" });
    expect(usePanelStore.getState().active).toBe("stats");
    closeObject();
    expect(usePanelStore.getState().active).toBeNull();
    expect(useObjectView.getState().shown).toBeNull();
  });

  it("keeps the assistant side when statistics open while a station is selected", async () => {
    await showObject(
      { kind: "station", id: STATION, label: "Köln Hbf", at: null },
      null,
      answering(200, stationBody),
    );
    await showObject(
      { kind: "stat", id: "network", label: "Statistics of Germany", at: null },
      null,
    );
    expect(sideKeptFor(STATION)).toBe(true);
  });

  it("reads every stat area and refuses an unknown one", async () => {
    const fetch = answering(200, stationBody);
    expect(await statsAreaOf("network", fetch)).toEqual({ kind: "network" });
    expect(await statsAreaOf("land:DE-XX", fetch)).toBeNull();
    expect(await statsAreaOf("train:788", fetch)).toEqual({ kind: "train", number: "788" });
    expect(await statsAreaOf("line:RE 7", fetch)).toEqual({ kind: "line", name: "RE 7" });
    expect(await statsAreaOf(`station:${STATION}`, fetch)).toEqual({
      kind: "station",
      id: STATION,
      name: "Köln Hbf",
    });
    expect(await statsAreaOf("planet:mars", fetch)).toBeNull();
  });

  it("goes on to Explore with the way back, which ends once the assistant shows again", () => {
    showSources({ items: [], dataTimes: [], text: "" }, null);
    openInExplore();
    expect(useSideStore.getState().side).toBe("explore");
    expect(useObjectView.getState().shown).toBeNull();
    expect(useAssistantReturn.getState().waiting).toBe(true);
    returnToAssistant();
    expect(useSideStore.getState().side).toBe("assistant");
    expect(useAssistantReturn.getState().waiting).toBe(false);
  });
});
