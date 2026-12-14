import type { ExpressionSpecification, Map as MapLibreMap, StyleSpecification } from "maplibre-gl";
import { useAppStore } from "../state/store.ts";
import {
  EMPTY_POINTS,
  type GeoFiles,
  type LandFacts,
  landLabelPoints,
  type PointCollection,
  readLaender,
} from "./geo-base.ts";
import { buildStyle, focusOf, type GeoData } from "./style/build-style.ts";
import { type Json, labelKindOf, labelText } from "./style/layer-kit.ts";
import type { LandCode, MapStyleKind } from "./style/map-styles.ts";
import type { OverlayOf } from "./style/overlay.ts";

export interface LookState {
  readonly style: MapStyleKind;
  readonly labelLanguage: string;
  readonly focus: LandCode | null;
  readonly terrain3d: boolean;
  readonly buildings: boolean;
  /** Beginnings of place names the base map leaves out while a guest view writes them itself. */
  readonly quietPlaces: readonly string[];
  /** The place points a station label names already (a filter), which the base map leaves out. */
  readonly namedPlaces?: Json | null;
}

export type LookMap = Pick<
  MapLibreMap,
  "on" | "once" | "setStyle" | "getLayer" | "setLayoutProperty"
>;

/**
 * The first style leaves the hillshade out (`relief` false): MapLibre fires `load`, which starts the overlay, only once
 * every source has settled, so elevation tiles that answer slowly or not at all would hold the trains back. `MapLook`
 * adds Terrain's once the map has loaded, and the faint relief of the other styles once the first tracks are in too,
 * so its elevation tiles do not share a slow link with the track packs.
 */
export function lookStyle(
  state: LookState,
  assetBaseUrl: string,
  landLabels: PointCollection = EMPTY_POINTS,
  geo: GeoData = {},
  relief = false,
  overlay?: OverlayOf,
): StyleSpecification {
  return buildStyle({
    ...state,
    assetBaseUrl,
    landLabels,
    geo,
    relief,
    ...(overlay ? { overlay: overlay(state) } : {}),
  });
}

/**
 * The next style, with each GeoJSON source it names by an unchanged address taken as the map holds it. MapLibre diffs a
 * new style against its own serialised one, where a loaded file is its features, not its address, so every style change
 * would fetch the file again (the rail network on each relief or overlay change).
 */
export function keepLoadedSources(
  held: StyleSpecification,
  next: StyleSpecification,
  applied: StyleSpecification,
): StyleSpecification {
  const sources = { ...next.sources };
  for (const [id, source] of Object.entries(next.sources)) {
    const before = applied.sources[id];
    const loaded = held.sources[id];
    if (
      source.type === "geojson" &&
      typeof source.data === "string" &&
      loaded !== undefined &&
      before !== undefined &&
      JSON.stringify(before) === JSON.stringify(source)
    ) {
      sources[id] = loaded;
    }
  }
  return { ...next, sources };
}

/** How long after the base map first stood still the faint relief is added even when no tracks have come. */
export const RELIEF_FALLBACK_MS = 15_000;

export class MapLook {
  private readonly map: LookMap;
  private readonly files: GeoFiles;
  private readonly assetBaseUrl: string;
  private state: LookState;
  private spec: StyleSpecification;
  private landLabels: PointCollection = EMPTY_POINTS;
  private overlay: OverlayOf | undefined;
  private laenderRequest: Promise<readonly LandFacts[]> | undefined;
  private relabelRetried = false;
  private disposed = false;
  private loaded = false;
  private tracksIn = false;
  private fallback: ReturnType<typeof setTimeout> | undefined;
  private readonly faintRelief: () => boolean;

  /**
   * `faintRelief` says whether Light and Dark may draw their faint relief; by default not on a low GPU tier, where
   * decoding the elevation tiles and shading them costs frames for a detail. Terrain always shades.
   */
  constructor(
    map: LookMap,
    state: LookState,
    assetBaseUrl: string,
    files: GeoFiles,
    spec: StyleSpecification,
    faintRelief: () => boolean = () => useAppStore.getState().gpuTier !== "low",
  ) {
    this.map = map;
    this.state = state;
    this.assetBaseUrl = assetBaseUrl;
    this.files = files;
    this.spec = spec;
    this.faintRelief = faintRelief;
    map.on("style.load", () => this.applyLabelLanguage());
    map.once("load", () => {
      this.loaded = true;
      if (this.drawsRelief() || this.overlay) this.apply();
      map.once("idle", () => {
        if (this.disposed) return;
        this.fallback = setTimeout(() => this.tracksArrived(), RELIEF_FALLBACK_MS);
      });
    });
  }

  private drawsRelief(): boolean {
    return this.loaded && (this.state.style === "terrain" || (this.tracksIn && this.faintRelief()));
  }

  /** Whether the relief drawn once loaded no longer waits for the tracks. */
  get reliefSettled(): boolean {
    return this.tracksIn || this.state.style === "terrain" || !this.faintRelief();
  }

  /** Almost every train has its track: the faint relief may load now. */
  tracksArrived(): void {
    if (this.tracksIn) return;
    clearTimeout(this.fallback);
    const before = this.drawsRelief();
    this.tracksIn = true;
    if (this.drawsRelief() !== before) this.apply();
  }

  get current(): LookState {
    return this.state;
  }

  update(patch: Partial<LookState>): void {
    const next = { ...this.state, ...patch };
    const changed = (Object.keys(next) as (keyof LookState)[]).filter(
      (key) => next[key] !== this.state[key],
    );
    if (changed.length === 0) {
      return;
    }
    this.state = next;
    if (changed.length === 1 && changed[0] === "labelLanguage") {
      this.spec = this.build();
      this.relabelRetried = false;
      this.applyLabelLanguage();
      return;
    }
    const focus = focusOf(this.state);
    if (focus !== null && !this.files.data.landMasks?.[focus]) {
      void this.files.landMask(focus).then(() => {
        if (focusOf(this.state) === focus) {
          this.apply();
        }
      });
      return;
    }
    this.apply();
  }

  /** The switchable map layers; added once the map has loaded, so their files never hold the trains back. */
  setOverlay(overlay: OverlayOf): void {
    this.overlay = overlay;
    if (this.loaded) this.apply();
  }

  laender(): Promise<readonly LandFacts[]> {
    if (!this.laenderRequest) {
      this.laenderRequest = this.files.national().then((geo) => {
        const facts = readLaender(geo.laender);
        if (facts.length === 0) {
          this.laenderRequest = undefined;
        }
        this.landLabels = landLabelPoints(facts);
        this.apply();
        return facts;
      });
    }
    return this.laenderRequest;
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.fallback);
  }

  private build(): StyleSpecification {
    return lookStyle(
      this.state,
      this.assetBaseUrl,
      this.landLabels,
      this.files.data,
      this.drawsRelief(),
      this.loaded ? this.overlay : undefined,
    );
  }

  private apply(): void {
    if (this.disposed) {
      return;
    }
    const applied = this.spec;
    this.spec = this.build();
    this.map.setStyle(this.spec, {
      diff: true,
      transformStyle: (held, next) => (held ? keepLoadedSources(held, next, applied) : next),
    });
  }

  private applyLabelLanguage(): void {
    if (this.disposed) {
      return;
    }
    let failed = false;
    for (const layer of this.spec.layers) {
      const kind = labelKindOf(layer);
      if (!(kind && this.map.getLayer(layer.id))) {
        continue;
      }
      try {
        const text = labelText(kind, this.state.labelLanguage) as ExpressionSpecification;
        this.map.setLayoutProperty(layer.id, "text-field", text);
      } catch {
        failed = true;
      }
    }
    if (failed && !this.relabelRetried) {
      this.relabelRetried = true;
      this.map.once("idle", () => this.applyLabelLanguage());
    }
  }
}
