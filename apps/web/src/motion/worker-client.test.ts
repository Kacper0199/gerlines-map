import { describe, expect, it, vi } from "vitest";
import type { DeckWindows } from "../map/terrain/deck-windows.ts";
import type { Frame, FrameGroup, Palette, SelectedFrame } from "./frame.ts";
import type { DataStatus, SelectionStops, WorkerMessage, WorkerRequest } from "./protocol.ts";
import { createMotionClient, type WorkerLike } from "./worker-client.ts";

const PALETTE = {
  fill: { hsr: [1, 1, 1] },
  land: [0, 0, 0],
} as unknown as Palette;

const EMPTY_FRAME: Frame = { groups: [], selected: null };
const SELECTED: SelectedFrame = {
  id: "live:1",
  lon: 9,
  lat: 50,
  bearing: 0,
  z: 0,
  alpha: 1,
  legKey: "3/7",
  vertex: 0,
};

function group(over: Partial<FrameGroup>): FrameGroup {
  return {
    hollow: false,
    count: 1,
    positions: new Float64Array(3),
    iconAngles: new Float32Array(1),
    sizes: new Float32Array(1),
    fillColors: new Uint8Array(4),
    lineColors: new Uint8Array(4),
    ids: undefined,
    ...over,
  };
}

function fakeWorker() {
  const sent: WorkerRequest[] = [];
  let listener: ((event: MessageEvent<WorkerMessage>) => void) | undefined;
  const worker: WorkerLike = {
    postMessage: (message) => {
      sent.push(message);
    },
    addEventListener: (_type, callback) => {
      listener = callback;
    },
    terminate: vi.fn(),
  };
  return {
    worker,
    sent,
    deliver: (message: WorkerMessage) => {
      listener?.({ data: message } as MessageEvent<WorkerMessage>);
    },
  };
}

const ORIGIN = 1_700_000_000_000;
const FRAME_MS = 1000 / 60;

function setup() {
  const fake = fakeWorker();
  const onFrame = vi.fn();
  const onStatus = vi.fn();
  const client = createMotionClient(fake.worker, { onFrame, onStatus }, ORIGIN);
  const ticks = () =>
    fake.sent.flatMap((message) => (message.type === "tick" ? [message.now - ORIGIN] : []));
  return { ...fake, client, onFrame, onStatus, ticks };
}

describe("motion client", () => {
  it("lets the held shape packs go with one message", () => {
    const { client, sent } = setup();
    client.releasePacks();
    expect(sent).toEqual([{ type: "release-packs" }]);
  });

  it("asks in every animation frame for the instant three frames on, as a time both sides read alike", () => {
    const { client, ticks } = setup();
    for (let k = 0; k < 4; k += 1) client.frame(1000 + k * FRAME_MS, true);
    expect(ticks()).toHaveLength(4);
    ticks().forEach((at, k) => {
      expect(at).toBeCloseTo(1000 + (k + 3) * FRAME_MS, 3);
    });
  });

  it("asks for nothing in a frame that wants none", () => {
    const { client, ticks } = setup();
    client.frame(1000, false);
    client.frame(1000 + FRAME_MS, false);
    expect(ticks()).toEqual([]);
  });

  it("shows a frame in the animation frame of the instant it was made for, not when it arrives", () => {
    const { client, sent, deliver, onFrame } = setup();
    client.frame(1000, true);
    const asked = sent.find((message) => message.type === "tick") as { now: number };
    deliver({ type: "frame", frame: EMPTY_FRAME, selectionPath: undefined, shownAt: asked.now });
    expect(onFrame).not.toHaveBeenCalled();
    client.frame(1000 + FRAME_MS, true);
    client.frame(1000 + 2 * FRAME_MS, true);
    expect(onFrame).not.toHaveBeenCalled();
    client.frame(1000 + 3 * FRAME_MS, true);
    expect(onFrame).toHaveBeenCalledTimes(1);
    expect(onFrame.mock.calls[0]?.[5]).toBeCloseTo(1000 + 3 * FRAME_MS, 6);
  });

  it("shows frames that came late in the next animation frame: the latest of them, once, with the instant of that frame", () => {
    const { client, sent, deliver, onFrame } = setup();
    for (let k = 0; k < 5; k += 1) client.frame(1000 + k * FRAME_MS, true);
    const [first, second] = sent.filter((message) => message.type === "tick") as { now: number }[];
    const later: Frame = { groups: [], selected: { ...SELECTED, lon: 9.1 } };
    deliver({ type: "frame", frame: EMPTY_FRAME, selectionPath: undefined, shownAt: first?.now });
    deliver({ type: "frame", frame: later, selectionPath: undefined, shownAt: second?.now });
    client.frame(1000 + 5 * FRAME_MS, true);
    expect(onFrame).toHaveBeenCalledTimes(1);
    expect((onFrame.mock.calls[0]?.[0] as Frame | undefined)?.selected).toBe(later.selected);
    expect(onFrame.mock.calls[0]?.[5]).toBeCloseTo(1000 + 5 * FRAME_MS, 6);
  });

  it("keeps what only the frame it passes over carried: the ids, the route, its heights and stops, the deck", () => {
    const { client, sent, deliver, onFrame } = setup();
    for (let k = 0; k < 5; k += 1) client.frame(1000 + k * FRAME_MS, true);
    const [first, second] = sent.filter((message) => message.type === "tick") as { now: number }[];
    const path = Float32Array.from([8, 50, 9, 51]);
    const heights = Float32Array.from([300, 320]);
    const stops = { vertices: Float32Array.from([0, 1]) } as unknown as SelectionStops;
    const deck = { shapeIds: ["3/7"] } as unknown as DeckWindows;
    const withIds: Frame = {
      groups: [group({ ids: ["live:1"], labels: ["ICE 1"] }), group({ ids: ["live:2"] })],
      selected: SELECTED,
    };
    const moved: Frame = { groups: [group({}), group({ ids: ["live:3"] })], selected: SELECTED };
    deliver({
      type: "frame",
      frame: withIds,
      selectionPath: path,
      selectionHeights: heights,
      selectionStops: stops,
      deck,
      shownAt: first?.now,
    });
    deliver({ type: "frame", frame: moved, selectionPath: undefined, shownAt: second?.now });
    client.frame(1000 + 5 * FRAME_MS, true);
    expect(onFrame).toHaveBeenCalledTimes(1);
    const [frame, shownPath, shownHeights, shownDeck, shownStops] = onFrame.mock.calls[0] as [
      Frame,
      Float32Array,
      Float32Array,
      DeckWindows,
      SelectionStops,
    ];
    expect(frame.groups[0]?.positions).toBe(moved.groups[0]?.positions);
    expect(frame.groups[0]?.ids).toEqual(["live:1"]);
    expect(frame.groups[0]?.labels).toEqual(["ICE 1"]);
    expect(frame.groups[1]?.ids).toEqual(["live:3"]);
    expect(frame.selected).toBe(moved.selected);
    expect(shownPath).toBe(path);
    expect(shownHeights).toBe(heights);
    expect(shownStops).toBe(stops);
    expect(shownDeck).toBe(deck);
  });

  it("takes the newer route, stops and deck where both frames carry them", () => {
    const { client, sent, deliver, onFrame } = setup();
    for (let k = 0; k < 5; k += 1) client.frame(1000 + k * FRAME_MS, true);
    const [first, second] = sent.filter((message) => message.type === "tick") as { now: number }[];
    const oldPath = Float32Array.from([8, 50, 9, 51]);
    const newPath = Float32Array.from([8, 50, 9, 52]);
    const oldHeights = Float32Array.from([300, 320]);
    const newStops = { vertices: Float32Array.from([0, 1]) } as unknown as SelectionStops;
    deliver({
      type: "frame",
      frame: EMPTY_FRAME,
      selectionPath: oldPath,
      selectionHeights: oldHeights,
      shownAt: first?.now,
    });
    deliver({
      type: "frame",
      frame: EMPTY_FRAME,
      selectionPath: newPath,
      selectionStops: newStops,
      shownAt: second?.now,
    });
    client.frame(1000 + 5 * FRAME_MS, true);
    expect(onFrame).toHaveBeenCalledTimes(1);
    expect(onFrame.mock.calls[0]?.[1]).toBe(newPath);
    expect(onFrame.mock.calls[0]?.[2]).toBeUndefined();
    expect(onFrame.mock.calls[0]?.[4]).toBe(newStops);
  });

  it("shows a frame the worker made for no instant in the next animation frame", () => {
    const { client, deliver, onFrame } = setup();
    client.frame(1000, true);
    deliver({ type: "frame", frame: EMPTY_FRAME, selectionPath: undefined });
    expect(onFrame).not.toHaveBeenCalled();
    client.frame(1000 + FRAME_MS, true);
    expect(onFrame).toHaveBeenCalledTimes(1);
  });

  it("asks before it hands a frame over, so a listener that throws does not starve the worker", () => {
    const fake = fakeWorker();
    const client = createMotionClient(
      fake.worker,
      {
        onFrame: () => {
          throw new Error("a listener failed");
        },
        onStatus: vi.fn(),
      },
      ORIGIN,
    );
    client.frame(1000, true);
    fake.deliver({ type: "frame", frame: EMPTY_FRAME, selectionPath: undefined });
    expect(() => client.frame(1000 + FRAME_MS, true)).toThrow("a listener failed");
    expect(fake.sent.filter((message) => message.type === "tick")).toHaveLength(2);
  });

  it("takes an animation frame without a time stamp as one that tells nothing: it keeps its beat", () => {
    const { client, ticks, deliver, onFrame } = setup();
    for (let k = 0; k < 4; k += 1) client.frame(1000 + k * FRAME_MS, true);
    client.frame(Number.NaN, true);
    client.frame(undefined as unknown as number, true);
    client.frame(1000 + 6 * FRAME_MS, true);
    expect(ticks().every((at) => Number.isFinite(at))).toBe(true);
    deliver({ type: "frame", frame: EMPTY_FRAME, selectionPath: undefined });
    client.frame(1000 + 7 * FRAME_MS, true);
    expect(onFrame).toHaveBeenCalledTimes(1);
    expect(Number.isFinite(onFrame.mock.calls[0]?.[5])).toBe(true);
  });

  it("stops asking once ten frames wait for the worker", () => {
    const { client, ticks } = setup();
    for (let k = 0; k < 30; k += 1) client.frame(1000 + k * FRAME_MS, true);
    expect(ticks()).toHaveLength(10);
  });

  it("hands frames and statuses to the listeners", () => {
    const { deliver, onFrame, onStatus, client } = setup();
    const status: DataStatus = {
      state: "live",
      dataTimeMs: 1,
      trips: 2,
      realtime: 1,
      untracked: 0,
      counts: { hsr: 0, ld: 0, night: 0, rfast: 2, reg: 0, sbahn: 0, foreign: 0 },
      error: undefined,
    };
    client.frame(0, true);

    deliver({ type: "frame", frame: EMPTY_FRAME, selectionPath: undefined });
    deliver({ type: "status", status });
    client.frame(FRAME_MS, true);

    expect(onFrame).toHaveBeenCalledWith(
      EMPTY_FRAME,
      undefined,
      undefined,
      undefined,
      undefined,
      FRAME_MS,
    );
    expect(onStatus).toHaveBeenCalledWith(status);
  });

  it("forwards selection and palette changes", () => {
    const { client, sent } = setup();

    client.select("trip-1");
    client.select(null);
    client.setPalette(PALETTE);

    expect(sent).toEqual([
      { type: "select", id: "trip-1" },
      { type: "select", id: null },
      { type: "palette", palette: PALETTE },
    ]);
  });

  it("forwards the categories the legend hides", () => {
    const { client, sent } = setup();

    client.setHiddenCategories(["foreign", "reg"]);

    expect(sent).toEqual([{ type: "categories", hidden: ["foreign", "reg"] }]);
  });

  it("forwards the colour mode", () => {
    const { client, sent } = setup();

    client.setColourMode("delay");

    expect(sent).toEqual([{ type: "colour-mode", mode: "delay" }]);
  });

  it("forwards the hidden operator groups", () => {
    const { client, sent } = setup();

    client.setHiddenOperatorGroups(["db", "other"]);

    expect(sent).toEqual([{ type: "operator-groups", hidden: ["db", "other"] }]);
  });

  it("sends which trains stay bright while the others are dimmed", () => {
    const { client, sent } = setup();
    client.setTrainDim(0.25, [7, 9]);
    expect(sent).toEqual([{ type: "train-dim", share: 0.25, bright: [7, 9] }]);
  });

  it("tells the worker when the tab is hidden or visible", () => {
    const { client, sent } = setup();

    client.setHidden(true);
    client.setHidden(false);

    expect(sent).toEqual([
      { type: "visibility", hidden: true },
      { type: "visibility", hidden: false },
    ]);
  });

  it("starts the live worker with its configuration", () => {
    const { client, sent } = setup();
    const config = { baseUrl: "/live/v1", pollMs: 1000, timeScale: 10, replay: true, probe: true };

    client.startLive(PALETTE, config);

    expect(sent).toEqual([{ type: "init-live", palette: PALETTE, config }]);
  });

  it("hands live selection info to its listener when there is one", () => {
    const fake = fakeWorker();
    const onLiveSelection = vi.fn();
    createMotionClient(fake.worker, {
      onFrame: vi.fn(),
      onStatus: vi.fn(),
      onLiveSelection,
    });

    fake.deliver({ type: "live-selection", info: null });

    expect(onLiveSelection).toHaveBeenCalledWith(null);
    expect(() => setup().deliver({ type: "live-selection", info: null })).not.toThrow();
  });

  it("answers continuity reports and diagnostics requests from the worker's replies", async () => {
    const { client, sent, deliver } = setup();
    const report = { measuredTrains: 3 } as never;
    const data = { trains: 7 } as never;

    expect(await client.continuity("start", 0.5)).toBeNull();
    const reported = client.continuity("report");
    deliver({ type: "continuity", report });
    const diagnosed = client.diagnostics();
    deliver({ type: "diagnostics", data });

    expect(await reported).toBe(report);
    expect(await diagnosed).toBe(data);
    expect(sent).toEqual([
      { type: "continuity", action: "start", sample: 0.5 },
      { type: "continuity", action: "report" },
      { type: "diagnostics" },
    ]);
  });

  it("terminates the worker", () => {
    const { client, worker } = setup();

    client.terminate();

    expect(worker.terminate).toHaveBeenCalledTimes(1);
  });

  it("matches each nearest answer to its request, in any order", async () => {
    const { client, sent, deliver } = setup();
    const first = client.nearest({ lon: 8, lat: 50, count: 20 });
    const second = client.nearest({ lon: 9, lat: 51, count: 5 });
    const requests = sent.filter((message) => message.type === "nearest");
    expect(requests).toHaveLength(2);
    const [a, b] = requests as Extract<WorkerRequest, { type: "nearest" }>[];
    expect(a?.id).not.toBe(b?.id);
    deliver({ type: "nearest-trains", id: b?.id as number, result: { inView: 2, trains: [] } });
    deliver({ type: "nearest-trains", id: a?.id as number, result: { inView: 7, trains: [] } });
    await expect(first).resolves.toEqual({ inView: 7, trains: [] });
    await expect(second).resolves.toEqual({ inView: 2, trains: [] });
  });

  it("ignores an answer nobody asked for", () => {
    const { deliver } = setup();
    expect(() =>
      deliver({ type: "nearest-trains", id: 999, result: { inView: 0, trains: [] } }),
    ).not.toThrow();
  });

  it("tells the worker when the reduced motion preference changes", () => {
    const { client, sent } = setup();
    client.setReducedMotion(true);
    client.setReducedMotion(false);
    expect(sent).toEqual([
      { type: "reduced-motion", reduced: true },
      { type: "reduced-motion", reduced: false },
    ]);
  });

  it("rejects the nearest requests still waiting when the worker is terminated", async () => {
    const { client } = setup();
    const waiting = client.nearest({ lon: 8, lat: 50, count: 20 });
    client.terminate();
    await expect(waiting).rejects.toThrow(/terminated/);
  });
});
