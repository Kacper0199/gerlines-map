import { useCopy } from "@gerlines/i18n/react";
import { cn, IconButton } from "@gerlines/ui";
import { LayersIcon, MinusIcon, PlusIcon } from "@gerlines/ui/icons";
import { useLayoutEffect, useRef } from "react";
import { mapBearing, needleTurn } from "../../map/map-bearing.ts";
import { storeToggle, TERRAIN_STORAGE_KEY } from "../../map/terrain/policy.ts";
import { useAppStore } from "../../state/store.ts";

export const LAYERS_AREA_ID = "layers-area";

const ROUND =
  "glass-chrome-icon glass-hover text-ink size-11 rounded-pill transition-[background-color,scale] active:scale-[0.97] motion-reduce:transition-none focus-visible:outline-offset-[-2px]!";
const PRESSED =
  "aria-pressed:bg-ink! aria-pressed:text-on-ink aria-expanded:bg-ink! aria-expanded:text-on-ink";
const IN_GROUP =
  "size-11 rounded-none text-ink hover:bg-ink/10 active:bg-ink/14 focus-visible:outline-offset-[-2px]!";

/**
 * The column of glass map buttons (DESIGN.md, Glass controls): layers, zoom, north and, in the Terrain style, 3D. The
 * layers button opens and closes the layers card beside the column.
 */
export function MapButtons({
  onZoom,
  onNorth,
  layersOpen,
  onLayers,
  zoom = true,
  className,
}: {
  onZoom: (delta: number) => void;
  onNorth: () => void;
  layersOpen: boolean;
  onLayers: () => void;
  /** False on the phone, where two fingers zoom the map. */
  zoom?: boolean;
  className?: string;
}) {
  const copy = useCopy();
  const mapStyle = useAppStore((state) => state.mapStyle);
  const terrain3d = useAppStore((state) => state.terrain3d);
  return (
    <fieldset
      aria-label={copy.shell.mapButtons}
      data-slot="map-buttons"
      className={cn(
        "pointer-events-auto m-0 flex min-w-0 flex-col items-center gap-3 border-0 p-0",
        className,
      )}
    >
      <IconButton
        label={copy.layers.open}
        variant="quiet"
        data-slot="layers-button"
        aria-expanded={layersOpen}
        aria-controls={layersOpen ? LAYERS_AREA_ID : undefined}
        className={cn(ROUND, PRESSED)}
        onClick={onLayers}
      >
        <LayersIcon size={20} weight={layersOpen ? "fill" : "regular"} />
      </IconButton>
      {zoom ? (
        <fieldset
          aria-label={copy.map.zoomGroup}
          className="glass-chrome-icon m-0 flex w-11 min-w-0 flex-col overflow-hidden rounded-pill border-0 p-0"
        >
          <IconButton
            label={copy.map.zoomIn}
            variant="quiet"
            className={IN_GROUP}
            onClick={() => onZoom(1)}
          >
            <PlusIcon size={20} />
          </IconButton>
          <div aria-hidden="true" className="mx-2.5 h-px bg-ink/12" />
          <IconButton
            label={copy.map.zoomOut}
            variant="quiet"
            className={IN_GROUP}
            onClick={() => onZoom(-1)}
          >
            <MinusIcon size={20} />
          </IconButton>
        </fieldset>
      ) : null}
      <IconButton label={copy.shell.mapNorth} variant="quiet" className={ROUND} onClick={onNorth}>
        <CompassNeedle />
      </IconButton>
      {mapStyle === "terrain" ? (
        <IconButton
          label={copy.style.terrain3d}
          variant="quiet"
          aria-pressed={terrain3d}
          className={cn(ROUND, PRESSED, "font-semibold text-[13px]")}
          onClick={() => {
            const next = !terrain3d;
            useAppStore.getState().setTerrain3d(next);
            storeToggle(window.localStorage, TERRAIN_STORAGE_KEY, next);
          }}
        >
          3D
        </IconButton>
      ) : null}
    </fieldset>
  );
}

/**
 * The compass of the north button: a ring with a needle whose dark half points to the north of the map, turned with
 * the map's bearing as it changes, written to the element without a render.
 */
function CompassNeedle() {
  const needle = useRef<SVGSVGElement>(null);
  useLayoutEffect(
    () =>
      mapBearing.watch((bearing) => {
        if (needle.current) needle.current.style.transform = needleTurn(bearing);
      }),
    [],
  );
  return (
    <svg
      ref={needle}
      aria-hidden="true"
      data-slot="compass-needle"
      width={20}
      height={20}
      viewBox="0 0 256 256"
      fill="currentColor"
    >
      <path d="M128,24A104,104,0,1,0,232,128,104.11,104.11,0,0,0,128,24Zm0,192a88,88,0,1,1,88-88A88.1,88.1,0,0,1,128,216Z" />
      <path d="M128,52L158,128H98Z" />
      <path d="M98,128H158L128,204Z" opacity={0.38} />
    </svg>
  );
}
