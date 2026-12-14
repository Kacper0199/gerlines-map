import { useCopy } from "@gerlines/i18n/react";
import { useSignatureCopy } from "@gerlines/i18n/signature";
import { cn, StyleThumb, Switch } from "@gerlines/ui";
import { useId } from "react";
import { useMediaQuery } from "../../hooks/use-media-query.ts";
import { MAP_STYLES, type MapStyleKind } from "../../map/style/map-styles.ts";
import {
  BUILDINGS_STORAGE_KEY,
  storeToggle,
  TERRAIN_STORAGE_KEY,
} from "../../map/terrain/policy.ts";
import { storeAutoFollow } from "../../signature/follow-policy.ts";
import { storeSelectionTilt } from "../../signature/tilt-policy.ts";
import { chooseFollowView } from "../../state/follow-choice.ts";
import { useAppStore } from "../../state/store.ts";
import { storeMapStyle } from "../../theme/preference.ts";

function chooseTerrain3d(on: boolean): void {
  useAppStore.getState().setTerrain3d(on);
  storeToggle(window.localStorage, TERRAIN_STORAGE_KEY, on);
}

function chooseBuildings(on: boolean): void {
  useAppStore.getState().setBuildings(on);
  storeToggle(window.localStorage, BUILDINGS_STORAGE_KEY, on);
}

function chooseSelectionTilt(on: boolean): void {
  useAppStore.getState().setSelectionTilt(on);
  storeSelectionTilt(window.localStorage, on);
}

function chooseStyle(style: MapStyleKind): void {
  useAppStore.getState().setMapStyle(style);
  storeMapStyle(window.localStorage, style);
}

export function StyleThumbs({ wide }: { wide: boolean }) {
  const { style: copy } = useCopy();
  const mapStyle = useAppStore((state) => state.mapStyle);
  return (
    <div
      className={cn(
        "grid gap-x-2 gap-y-1 px-3",
        wide ? "grid-cols-[repeat(4,minmax(0,1fr))]" : "grid-cols-2",
      )}
    >
      {MAP_STYLES.map((kind) => (
        <StyleThumb
          key={kind}
          kind={kind}
          label={copy[kind]}
          pressed={mapStyle === kind}
          onPress={() => chooseStyle(kind)}
        />
      ))}
    </div>
  );
}

export function SwitchRow({
  id,
  label,
  hint,
  checked,
  onChange,
}: {
  id: string;
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (on: boolean) => void;
}) {
  const hintId = useId();
  return (
    <div className="flex min-h-target items-center justify-between gap-3 px-3">
      <label htmlFor={id} className="type-label text-ink">
        {label}
      </label>
      <Switch
        id={id}
        checked={checked}
        onCheckedChange={onChange}
        {...(hint ? { "aria-describedby": hintId } : {})}
      />
      {hint ? (
        <span id={hintId} className="sr-only">
          {hint}
        </span>
      ) : null}
    </div>
  );
}

function chooseAutoFollow(on: boolean): void {
  useAppStore.getState().setAutoFollow(on);
  storeAutoFollow(window.localStorage, on);
}

/**
 * How the camera behaves around a selected train: whether the map stays with one the reader zoomed in on, and the
 * stored view of Follow as a switch. Under reduced motion the map neither travels by itself nor circles.
 */
function CameraSwitches() {
  const { camera } = useSignatureCopy();
  const autoFollow = useAppStore((state) => state.autoFollow);
  const around = useAppStore((state) => state.followViewChoice === "around");
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  const autoId = useId();
  const aroundId = useId();
  if (reduced) return null;
  return (
    <>
      <SwitchRow
        id={autoId}
        label={camera.autoFollow}
        hint={camera.autoFollowHint}
        checked={autoFollow}
        onChange={chooseAutoFollow}
      />
      <SwitchRow
        id={aroundId}
        label={camera.aroundDefault}
        checked={around}
        onChange={(on) => chooseFollowView(on ? "around" : "behind")}
      />
    </>
  );
}

export function StyleSwitches() {
  const { style: copy, terrain: terrainCopy } = useCopy();
  const { tilt: tiltLabel } = useSignatureCopy();
  const mapStyle = useAppStore((state) => state.mapStyle);
  const terrain3d = useAppStore((state) => state.terrain3d);
  const buildings = useAppStore((state) => state.buildings);
  const selectionTilt = useAppStore((state) => state.selectionTilt);
  const gpuTier = useAppStore((state) => state.gpuTier);
  const terrainId = useId();
  const buildingsId = useId();
  const tiltId = useId();
  return (
    <>
      {mapStyle === "terrain" ? (
        <SwitchRow
          id={terrainId}
          label={copy.terrain3d}
          checked={terrain3d}
          onChange={chooseTerrain3d}
        />
      ) : null}
      {terrain3d ? (
        <SwitchRow
          id={buildingsId}
          label={terrainCopy.buildings}
          checked={buildings}
          onChange={chooseBuildings}
        />
      ) : null}
      <SwitchRow
        id={tiltId}
        label={tiltLabel}
        checked={selectionTilt}
        onChange={chooseSelectionTilt}
      />
      <CameraSwitches />
      {gpuTier === "low" && terrain3d ? (
        <p className="type-label px-3 text-ink-muted">{terrainCopy.slowHint}</p>
      ) : null}
    </>
  );
}
