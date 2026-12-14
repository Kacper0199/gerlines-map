import type { Layer } from "@deck.gl/core";
import { describe, expect, it } from "vitest";
import type { FrameGroup, SelectedFrame } from "../motion/frame.ts";
import { SCREEN_SIZED, TRACK_ALIGNED } from "./mark-shape.ts";
import { TRAIN_ANCHOR_LAYER_ID } from "./style/build-style.ts";
import {
  AHEAD_MARK_PX,
  buildTrainLayers,
  chevronOpacity,
  chevronPixels,
  dotOpacity,
  dotRadiusPixels,
  drawnAlpha,
  drawnIds,
  GHOST_OPACITY,
  LIGHT_RING_CHEVRON_EXTRA_PX,
  LIGHT_RING_PX,
  NOSE_AHEAD_M,
  ringColors,
  ringSizes,
} from "./train-layers.ts";

function group(count: number, hollow = false): FrameGroup {
  return {
    hollow,
    count,
    positions: new Float32Array(3 * count),
    iconAngles: new Float32Array(count),
    sizes: new Float32Array(count).fill(1),
    fillColors: new Uint8Array(4 * count),
    lineColors: new Uint8Array(4 * count),
    ids: undefined,
  };
}

const SELECTED: SelectedFrame = {
  id: "trip",
  lon: 8.5,
  lat: 50.1,
  bearing: 90,
  z: 0,
  alpha: 1,
  legKey: "leg",
  vertex: 0,
};

const ROUTE = {
  passed: Float32Array.from([8, 50, 0, 8.5, 50.1, 0]),
  ahead: Float32Array.from([8.5, 50.1, 0, 9, 50.2, 0]),
};

function idsOf(zoom: number, selected = false): string[] {
  return buildTrainLayers({
    groups: [group(3), group(1, true)],
    selected: selected ? SELECTED : null,
    route: selected ? ROUTE : undefined,
    zoom,
    theme: "dark",
    iconAtlas: undefined,
  })
    .filter((layer) => (layer.props as { visible?: boolean }).visible !== false)
    .map((layer) => layer.id);
}

describe("level of detail curves", () => {
  it("shows dots below zoom 9.5, chevrons above zoom 10.5 and both in between", () => {
    expect(dotOpacity(8)).toBe(1);
    expect(chevronOpacity(8)).toBe(0);
    expect(dotOpacity(10)).toBeCloseTo(0.5);
    expect(chevronOpacity(10)).toBeCloseTo(0.5);
    expect(dotOpacity(11)).toBe(0);
    expect(chevronOpacity(11)).toBe(1);
  });

  it("grows dots and chevrons with the zoom", () => {
    expect(dotRadiusPixels(4)).toBeCloseTo(2.5);
    expect(dotRadiusPixels(8)).toBeCloseTo(3.6);
    expect(dotRadiusPixels(11)).toBeCloseTo(5);
    expect(dotRadiusPixels(15)).toBeCloseTo(5);
    expect(chevronPixels(13)).toBeGreaterThan(chevronPixels(10));
    expect(chevronPixels(17)).toBeGreaterThan(chevronPixels(13));
  });
});

describe("buildTrainLayers", () => {
  it("draws dots and hollow night dots at national zoom", () => {
    expect(idsOf(6)).toEqual(["trains-dots", "trains-dots-night"]);
  });

  it("draws chevrons from zoom 11", () => {
    expect(idsOf(12)).toEqual(["trains-chevrons", "trains-chevrons-night"]);
  });

  it("draws both kinds while the zoom crosses 10", () => {
    expect(idsOf(10)).toEqual([
      "trains-dots",
      "trains-dots-night",
      "trains-chevrons",
      "trains-chevrons-night",
    ]);
  });

  it("puts the selected train and its route on top in the selection colour", () => {
    const layers = buildTrainLayers({
      groups: [group(3), group(1, true)],
      selected: SELECTED,
      route: ROUTE,
      zoom: 6,
      theme: "dark",
      iconAtlas: undefined,
    });
    const ids = layers.map((layer) => layer.id);

    expect(ids.slice(0, 3)).toEqual([
      "selected-route-casing",
      "selected-route-past",
      "selected-route-ahead",
    ]);
    expect(ids.indexOf("selected-dot")).toBeGreaterThan(ids.indexOf("trains-dots"));
    const ahead = layers.find((layer) => layer.id === "selected-route-ahead") as Layer;
    expect((ahead.props as { getColor?: number[] }).getColor).toEqual([255, 176, 0, 255]);
  });

  it("keeps the selected train's mark when its cars are drawn: smaller and on the track ahead of the nose", () => {
    const marker = (carFade: number) => {
      const layer = buildTrainLayers({
        groups: [group(3), group(1, true)],
        selected: SELECTED,
        route: ROUTE,
        zoom: 18,
        theme: "dark",
        iconAtlas: undefined,
        carFade,
      }).find((entry) => entry.id === "selected-chevron") as Layer;
      const props = layer.props as unknown as {
        opacity: number;
        visible: boolean;
        sizeScale: number;
        data: { position: [number, number, number] }[];
        parameters?: Record<string, unknown>;
      };
      return {
        opacity: props.opacity,
        visible: props.visible,
        sizeScale: props.sizeScale,
        parameters: props.parameters,
        position: props.data[0]?.position as [number, number, number],
      };
    };
    const chevron = marker(0);
    expect(chevron).toMatchObject({ opacity: 1, visible: true });
    expect(chevron.position).toEqual([SELECTED.lon, SELECTED.lat, SELECTED.z]);

    const floating = marker(1);
    expect(floating).toMatchObject({ opacity: 1, visible: true });
    expect(floating.sizeScale).toBe(AHEAD_MARK_PX);
    expect(floating.sizeScale).toBeLessThan(chevron.sizeScale);
    expect(floating.position[2]).toBe(SELECTED.z);
    const east = (floating.position[0] - SELECTED.lon) * 111_195 * Math.cos((50.1 * Math.PI) / 180);
    const north = (floating.position[1] - SELECTED.lat) * 111_195;
    expect(Math.hypot(east, north)).toBeGreaterThan(NOSE_AHEAD_M);
    expect(Math.hypot(east, north)).toBeLessThan(NOSE_AHEAD_M + 12);
    expect(Math.atan2(east, north)).toBeCloseTo(
      Math.atan2(0.5 * Math.cos((50.1 * Math.PI) / 180), 0.1),
      1,
    );
    expect(floating.parameters).toEqual({ depthCompare: "always", depthWriteEnabled: false });

    const between = marker(0.5);
    expect(between.sizeScale).toBeLessThan(chevron.sizeScale);
    expect(between.sizeScale).toBeGreaterThan(floating.sizeScale);
  });

  it("draws the train's own track under its route and the extras over it", () => {
    const tagged = (id: string) => ({ id, props: {} }) as unknown as Layer;
    const ids = buildTrainLayers({
      groups: [group(1)],
      selected: SELECTED,
      route: ROUTE,
      zoom: 17,
      theme: "dark",
      iconAtlas: undefined,
      routeUnder: [tagged("own-track-bed")],
      routeExtras: [tagged("profile-legs")],
    }).map((layer) => layer.id);
    expect(ids.slice(0, 5)).toEqual([
      "own-track-bed",
      "selected-route-casing",
      "selected-route-past",
      "selected-route-ahead",
      "profile-legs",
    ]);
  });

  it("adds nothing for a selection when no train is selected", () => {
    expect(idsOf(6).some((id) => id.startsWith("selected"))).toBe(false);
  });

  it("draws the marker of the selected train above the place labels and everything else under them", () => {
    const layers = buildTrainLayers({
      groups: [group(3), group(1, true)],
      selected: SELECTED,
      route: ROUTE,
      zoom: 10,
      theme: "dark",
      iconAtlas: undefined,
    });
    const above = ["selected-halo", "selected-dot", "selected-chevron-ring", "selected-chevron"];
    for (const layer of layers) {
      const beforeId = (layer.props as { beforeId?: string }).beforeId;
      expect(beforeId).toBe(above.includes(layer.id) ? undefined : TRAIN_ANCHOR_LAYER_ID);
    }
    expect(layers.filter((layer) => above.includes(layer.id))).toHaveLength(4);
  });

  it("lets only the trains be picked", () => {
    const layers = buildTrainLayers({
      groups: [group(3), group(1, true)],
      selected: SELECTED,
      route: ROUTE,
      zoom: 10,
      theme: "dark",
      iconAtlas: undefined,
    });

    const pickable = layers.filter((layer) => (layer.props as { pickable?: boolean }).pickable);
    expect(pickable.map((layer) => layer.id).sort()).toEqual([
      "trains-chevrons",
      "trains-chevrons-night",
      "trains-dots",
      "trains-dots-night",
    ]);
  });

  it("hands the typed arrays of a frame to the layers without copying them", () => {
    const normal = group(3);
    const layers = buildTrainLayers({
      groups: [normal, group(0, true)],
      selected: null,
      route: undefined,
      zoom: 6,
      theme: "dark",
      iconAtlas: undefined,
    });
    const dots = layers.find((layer) => layer.id === "trains-dots") as Layer;
    const data = (
      dots.props as { data: { length: number; attributes: Record<string, { value: unknown }> } }
    ).data;

    expect(data.length).toBe(3);
    expect(data.attributes.getPosition?.value).toBe(normal.positions);
  });
});

describe("the light ring around train marks", () => {
  type Attributes = Record<string, { value: Uint8Array }>;
  const coloured = (count: number, hollow = false): FrameGroup => {
    const base = group(count, hollow);
    for (let at = 0; at < count; at++) {
      base.fillColors.set([31, 94, 176, 200], 4 * at);
      base.lineColors.set([237, 235, 229, 200], 4 * at);
    }
    return base;
  };
  const layersAt = (theme: "light" | "dark", zoom: number, groups: FrameGroup[]) =>
    buildTrainLayers({
      groups,
      selected: null,
      route: undefined,
      zoom,
      theme,
      iconAtlas: undefined,
    });
  const layerOf = (layers: Layer[], id: string) => layers.find((layer) => layer.id === id) as Layer;
  const attributesOf = (layer: Layer) =>
    (layer.props as { data: { attributes: Attributes } }).data.attributes;
  const lineWidthOf = (layer: Layer) =>
    (layer.props as unknown as { getLineWidth: number }).getLineWidth;

  it("rings every dot on the light map in white 1.5 px, keeping each train's alpha", () => {
    const dots = layerOf(layersAt("light", 6, [coloured(2)]), "trains-dots");
    const line = attributesOf(dots).getLineColor?.value as Uint8Array;

    expect(lineWidthOf(dots)).toBe(LIGHT_RING_PX);
    expect(Array.from(line.slice(0, 8))).toEqual([255, 255, 255, 200, 255, 255, 255, 200]);
    expect(attributesOf(dots).getFillColor?.value[0]).toBe(31);
  });

  it("keeps the thin land-coloured separation on the dark map and hands the frame's arrays over", () => {
    const normal = coloured(2);
    const dots = layerOf(layersAt("dark", 6, [normal]), "trains-dots");

    expect(lineWidthOf(dots)).toBe(0.8);
    expect(attributesOf(dots).getLineColor?.value).toBe(normal.lineColors);
  });

  it("fills a hollow night dot white on the light map and keeps its coloured ring", () => {
    const night = coloured(1, true);
    const dots = layerOf(layersAt("light", 6, [night]), "trains-dots-night");

    expect(Array.from(attributesOf(dots).getFillColor?.value ?? [])).toEqual([255, 255, 255, 200]);
    expect(attributesOf(dots).getLineColor?.value).toBe(night.lineColors);
  });

  it("puts a larger white chevron under each chevron on the light map only, never pickable", () => {
    const light = layersAt("light", 12, [coloured(2), coloured(1, true)]);
    const ids = light.map((layer) => layer.id);
    const ring = light.find((layer) => layer.id === "trains-chevrons-ring") as Layer;

    expect(ids.indexOf("trains-chevrons-ring")).toBeLessThan(ids.indexOf("trains-chevrons"));
    expect(ids.indexOf("trains-chevrons-night-ring")).toBeLessThan(
      ids.indexOf("trains-chevrons-night"),
    );
    expect(ring.props.pickable).toBe(false);
    const scale = (ring.props as unknown as { sizeScale: number }).sizeScale;
    expect(scale).toBeCloseTo(chevronPixels(12));
    expect((attributesOf(ring).getSize?.value[0] as number) * scale).toBeCloseTo(
      scale + LIGHT_RING_CHEVRON_EXTRA_PX,
    );
    expect(Array.from(attributesOf(ring).getColor?.value.slice(0, 4) ?? [])).toEqual([
      255, 255, 255, 200,
    ]);
    expect(layersAt("dark", 12, [coloured(2)]).some((layer) => layer.id.endsWith("-ring"))).toBe(
      false,
    );
  });

  it("keeps the chevron ring the same width for a large and a small train", () => {
    const sizes = Float32Array.from([1.5, 1, 0.8]);
    const scale = chevronPixels(13);
    const ring = ringSizes(sizes, scale);

    sizes.forEach((size, at) => {
      expect(((ring[at] as number) - size) * scale).toBeCloseTo(LIGHT_RING_CHEVRON_EXTRA_PX);
    });
    expect(ringSizes(sizes, scale)).toBe(ring);
    expect(ringSizes(sizes, chevronPixels(15))).not.toBe(ring);
  });

  it("recolours a frame once, however often the layers are built from it", () => {
    const frame = coloured(3);
    expect(ringColors(frame.lineColors)).toBe(ringColors(frame.lineColors));
  });
});

describe("the selection over the relief", () => {
  const drawn = (terrain: boolean) =>
    buildTrainLayers({
      groups: [group(1)],
      selected: SELECTED,
      route: ROUTE,
      zoom: 14,
      theme: "light",
      iconAtlas: undefined,
      terrain,
    });
  const parametersOf = (layer: Layer) =>
    (layer.props as { parameters?: Record<string, unknown> }).parameters ?? {};

  it("draws the route and the markers without the depth test and without writing depth", () => {
    for (const id of [
      "selected-route-casing",
      "selected-route-past",
      "selected-route-ahead",
      "selected-halo",
      "selected-dot",
      "selected-chevron-ring",
      "selected-chevron",
    ]) {
      const layer = drawn(true).find((entry) => entry.id === id) as Layer;
      expect(parametersOf(layer), id).toMatchObject({
        depthCompare: "always",
        depthWriteEnabled: false,
      });
    }
  });

  it("leaves the depth state alone on a flat map and on the other trains' chevrons", () => {
    const tested = (layer: Layer) => !/^(trains-dots|selected-dot|selected-halo)/.test(layer.id);
    expect(
      drawn(false)
        .filter(tested)
        .every((layer) => !("depthCompare" in parametersOf(layer))),
    ).toBe(true);
    const others = drawn(true).filter(
      (layer) => layer.id.startsWith("trains-chevrons") && !layer.id.endsWith("-ghost"),
    );
    expect(others.length).toBeGreaterThan(0);
    expect(others.every((layer) => !("depthCompare" in parametersOf(layer)))).toBe(true);
  });
});

describe("the selection on a tilted flat map", () => {
  const tilted = buildTrainLayers({
    groups: [group(1)],
    selected: SELECTED,
    route: ROUTE,
    zoom: 12,
    theme: "dark",
    iconAtlas: undefined,
    terrain: false,
    pitched: true,
  });
  const parametersOf = (layer: Layer) =>
    (layer.props as { parameters?: Record<string, unknown> }).parameters ?? {};

  it("draws the route and the markers without the depth test, so the casing and the line do not fight", () => {
    for (const id of ["selected-route-casing", "selected-route-ahead", "selected-chevron"]) {
      const layer = tilted.find((entry) => entry.id === id) as Layer;
      expect(parametersOf(layer), id).toMatchObject({
        depthCompare: "always",
        depthWriteEnabled: false,
      });
    }
  });

  it("keeps the other trains out of the depth buffer and draws no ghosts", () => {
    const chevrons = tilted.filter((layer) => layer.id.startsWith("trains-chevrons"));
    expect(chevrons).toHaveLength(1);
    for (const layer of chevrons) expect(parametersOf(layer)).toEqual({ depthWriteEnabled: false });
    expect(tilted.some((layer) => layer.id.endsWith("-ghost"))).toBe(false);
  });
});

describe("the track under the trains on the relief", () => {
  const deck = [
    { path: Float32Array.from([8, 50, 300, 8.001, 50, 300]) },
    { path: Float32Array.from([8.01, 50, 280, 8.011, 50, 281]) },
  ];
  const input = {
    groups: [group(1)],
    selected: null,
    route: undefined,
    zoom: 14,
    theme: "light",
    iconAtlas: undefined,
    terrain: true,
    deck,
  } as const;

  it("draws the stretches below the markers, with a casing and without writing depth", () => {
    const layers = buildTrainLayers(input);
    const ids = layers.map((layer) => layer.id);

    expect(ids.indexOf("deck-casing")).toBeLessThan(ids.indexOf("deck-line"));
    expect(ids.indexOf("deck-line")).toBeLessThan(ids.indexOf("trains-dots"));
    const line = layers.find((layer) => layer.id === "deck-line") as Layer;
    expect((line.props as { data: unknown[] }).data).toHaveLength(2);
    expect((line.props as { parameters?: Record<string, unknown> }).parameters).toMatchObject({
      depthWriteEnabled: false,
    });
  });

  it("hands the same data to the layers while the stretches stay, so they do not rebuild", () => {
    const dataOf = () =>
      buildTrainLayers(input)
        .filter((layer) => layer.id.startsWith("deck"))
        .map((layer) => (layer.props as { data: unknown }).data);
    const [first, second] = [dataOf(), dataOf()];
    expect(first).toHaveLength(2);
    expect(first[0]).toBe(deck);
    expect(second[0]).toBe(first[0]);
    expect(second[1]).toBe(first[1]);
  });

  it("draws nothing without stretches or on a flat map", () => {
    expect(buildTrainLayers({ ...input, deck: [] }).some((l) => l.id.startsWith("deck"))).toBe(
      false,
    );
    expect(
      buildTrainLayers({ ...input, terrain: false }).some((l) => l.id.startsWith("deck")),
    ).toBe(false);
  });
});

describe("trains hidden by the relief or a building", () => {
  const input = {
    groups: [group(2), group(1, true)],
    selected: null,
    route: undefined,
    zoom: 15,
    theme: "light",
    iconAtlas: undefined,
  } as const;
  const parametersOf = (layer: Layer) =>
    (layer.props as { parameters?: Record<string, unknown> }).parameters ?? {};

  it("draws each chevron again where something stands in front of it, faint and not pickable", () => {
    const layers = buildTrainLayers({ ...input, terrain: true });
    const ghosts = layers.filter((layer) => layer.id.endsWith("-ghost"));

    expect(ghosts.map((layer) => layer.id)).toEqual([
      "trains-chevrons-ghost",
      "trains-chevrons-night-ghost",
    ]);
    for (const ghost of ghosts) {
      expect(parametersOf(ghost)).toMatchObject({
        depthCompare: "greater",
        depthWriteEnabled: false,
      });
      expect(ghost.props.pickable).toBe(false);
      expect(ghost.props.opacity).toBeCloseTo(chevronOpacity(15) * GHOST_OPACITY, 9);
    }
    const ids = layers.map((layer) => layer.id);
    expect(ids.indexOf("trains-chevrons-ghost")).toBeGreaterThan(ids.indexOf("trains-chevrons"));
  });

  it("keeps the chevrons out of the depth buffer so a chevron in front never hides a ghost behind it", () => {
    const chevrons = buildTrainLayers({ ...input, terrain: true }).filter(
      (layer) => layer.id.startsWith("trains-chevrons") && !layer.id.endsWith("-ghost"),
    );
    expect(chevrons).toHaveLength(4);
    for (const layer of chevrons) {
      expect(parametersOf(layer)).toEqual({ depthWriteEnabled: false });
    }
    const flat = buildTrainLayers({ ...input, terrain: false }).filter((layer) =>
      layer.id.startsWith("trains-chevrons"),
    );
    expect(flat).toHaveLength(4);
    for (const layer of flat) expect(parametersOf(layer)).toEqual({});
  });

  it("gives a chevron and its ghost the same data, so the frame is prepared once", () => {
    const layers = buildTrainLayers({ ...input, terrain: true });
    const dataOf = (id: string) =>
      (layers.find((layer) => layer.id === id) as Layer).props.data as unknown;
    expect(dataOf("trains-chevrons-ghost")).toBe(dataOf("trains-chevrons"));
    expect(dataOf("trains-chevrons-night-ghost")).toBe(dataOf("trains-chevrons-night"));
  });

  it("draws no ghosts on a flat map, where nothing hides a train", () => {
    expect(
      buildTrainLayers({ ...input, terrain: false }).some((layer) => layer.id.endsWith("-ghost")),
    ).toBe(false);
  });
});

describe("train marks at every bearing and tilt", () => {
  type Views = { terrain?: boolean; pitched?: boolean };
  const views: Views[] = [
    {},
    { pitched: true },
    { terrain: true },
    { terrain: true, pitched: true },
  ];
  const turned = (): FrameGroup => {
    const base = group(3);
    base.iconAngles.set([-10, -95, -217]);
    return base;
  };
  const layersOf = (
    zoom: number,
    view: Views,
    theme: "light" | "dark" = "dark",
    groups = [turned()],
  ) =>
    buildTrainLayers({
      groups,
      selected: SELECTED,
      route: ROUTE,
      zoom,
      theme,
      iconAtlas: undefined,
      ...view,
    });
  const propsOf = (layer: Layer) =>
    layer.props as unknown as {
      billboard?: boolean;
      extensions?: unknown;
      parameters?: Record<string, unknown>;
      data: { attributes?: Record<string, { value: unknown }> };
      getTrackAngle?: (item: unknown) => number;
      getAngle?: unknown;
    };

  it("draws every dot facing the screen at a bounded size, over everything and out of the depth buffer", () => {
    for (const view of views) {
      const dots = layersOf(8, view).filter(
        (layer) => layer.id.startsWith("trains-dots") || /^selected-(dot|halo)$/.test(layer.id),
      );
      expect(dots.map((layer) => layer.id).sort()).toEqual([
        "selected-dot",
        "selected-halo",
        "trains-dots",
      ]);
      for (const layer of dots) {
        expect(propsOf(layer).billboard, layer.id).toBe(true);
        expect(propsOf(layer).extensions, layer.id).toBe(SCREEN_SIZED);
        expect(propsOf(layer).parameters, layer.id).toEqual({
          depthCompare: "always",
          depthWriteEnabled: false,
        });
      }
    }
  });

  it("turns every chevron by the track's direction on screen, never by a fixed angle", () => {
    for (const view of views) {
      const frame = turned();
      const chevrons = layersOf(12, view, "light", [frame]).filter((layer) =>
        layer.id.startsWith("trains-chevrons"),
      );
      expect(chevrons.length).toBe(view.terrain ? 3 : 2);
      for (const layer of chevrons) {
        const props = propsOf(layer);
        expect(props.extensions, layer.id).toBe(TRACK_ALIGNED);
        expect(props.billboard, layer.id).not.toBe(false);
        expect(props.data.attributes?.getTrackAngle?.value, layer.id).toBe(frame.iconAngles);
        expect(props.data.attributes?.getAngle, layer.id).toBeUndefined();
      }
    }
  });

  it("turns the selected train's chevron and its ring the same way", () => {
    for (const id of ["selected-chevron", "selected-chevron-ring"]) {
      const props = propsOf(layersOf(12, {}).find((layer) => layer.id === id) as Layer);
      expect(props.extensions, id).toBe(TRACK_ALIGNED);
      expect(props.getTrackAngle?.(Array.isArray(props.data) ? props.data[0] : undefined), id).toBe(
        -SELECTED.bearing,
      );
      expect(typeof props.getAngle, id).not.toBe("function");
    }
  });
});

describe("a selected train whose route is not known", () => {
  const layers = (zoom: number) =>
    buildTrainLayers({
      groups: [group(2)],
      selected: SELECTED,
      route: undefined,
      zoom,
      theme: "dark",
      iconAtlas: undefined,
    });
  const shown = (zoom: number) =>
    layers(zoom)
      .filter((layer) => (layer.props as { visible?: boolean }).visible !== false)
      .map((layer) => layer.id);

  it("keeps its selection mark at every zoom and draws no route", () => {
    expect(shown(6)).toEqual(expect.arrayContaining(["selected-halo", "selected-dot"]));
    expect(shown(13)).toEqual(
      expect.arrayContaining(["selected-chevron-ring", "selected-chevron"]),
    );
    expect(shown(13).some((id) => id.startsWith("selected-route"))).toBe(false);
  });
});

describe("the trains a pickable layer draws", () => {
  it("come with the layer, so a list that arrives later cannot rename what a click met", () => {
    const first = ["live:1", "live:2", "live:3"];
    const build = (ids: readonly string[], zoom: number) =>
      buildTrainLayers({
        groups: [group(3), group(1, true)],
        ids: [ids, ["live:9"]],
        selected: null,
        route: undefined,
        zoom,
        theme: "dark",
        iconAtlas: undefined,
      });
    const drawn = build(first, 12);
    const later = build(["live:7", "live:1", "live:2"], 12);
    const of = (layers: Layer[], id: string) => drawnIds(layers.find((layer) => layer.id === id));
    expect(of(drawn, "trains-chevrons")).toBe(first);
    expect(of(drawn, "trains-chevrons-night")).toEqual(["live:9"]);
    expect(of(later, "trains-chevrons")?.[1]).toBe("live:1");
    expect(of(build(first, 6), "trains-dots")).toBe(first);
    expect(of(build(first, 6), "trains-dots-night")).toEqual(["live:9"]);
  });

  it("are unknown for a layer built without them", () => {
    const layers = buildTrainLayers({
      groups: [group(3)],
      selected: null,
      route: undefined,
      zoom: 12,
      theme: "dark",
      iconAtlas: undefined,
    });
    expect(drawnIds(layers.find((layer) => layer.id === "trains-chevrons"))).toBeUndefined();
    expect(drawnIds(null)).toBeUndefined();
  });
});

describe("the opacity a pickable layer draws a train with", () => {
  it("is read from the layer's own colours, so a train drawn at opacity 0 is not picked", () => {
    const day = group(3);
    day.fillColors.set([1, 2, 3, 255, 1, 2, 3, 0, 1, 2, 3, 128]);
    const night = group(1, true);
    night.lineColors.set([9, 9, 9, 0]);
    night.fillColors.set([9, 9, 9, 0]);
    for (const zoom of [6, 12]) {
      const layers = buildTrainLayers({
        groups: [day, night],
        ids: [["live:1", "live:2", "live:3"], ["live:9"]],
        selected: null,
        route: undefined,
        zoom,
        theme: "dark",
        iconAtlas: undefined,
      });
      const kind = zoom < 8 ? "dots" : "chevrons";
      const of = (id: string) => layers.find((layer) => layer.id === id);
      expect(drawnAlpha(of(`trains-${kind}`), 0)).toBe(255);
      expect(drawnAlpha(of(`trains-${kind}`), 1)).toBe(0);
      expect(drawnAlpha(of(`trains-${kind}`), 2)).toBe(128);
      expect(drawnAlpha(of(`trains-${kind}-night`), 0)).toBe(0);
    }
    expect(drawnAlpha(null, 0)).toBeUndefined();
  });
});
