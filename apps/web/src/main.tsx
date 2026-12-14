import "./styles/app.css";
import { changeLocale, isLocale } from "@gerlines/i18n";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { markOnLeave, resumeMarked } from "./assistant/return-mark.ts";
import { loadMapView } from "./components/map-loader.ts";
import { CREDITS_PATH } from "./credits/path.ts";
import { legalPageOf } from "./legal/path.ts";
import { startLiveEarly } from "./live/early-start.ts";
import { geoFilesFor } from "./map/geo-base.ts";
import { detectGpuTier, hasWebgl2 } from "./map/terrain/gpu-tier.ts";
import { initialBuildings, initialTerrain3d } from "./map/terrain/policy.ts";
import { warmSchemas, whenIdle } from "./schema-loaders.ts";
import { initialAutoFollow, initialFollowView } from "./signature/follow-policy.ts";
import { initialSelectionTilt } from "./signature/tilt-policy.ts";
import { applyStartupPreferences } from "./startup.ts";
import { useAppStore } from "./state/store.ts";
import { startGlass } from "./theme/glass.ts";

async function start(): Promise<void> {
  const credits = document.getElementById("root");
  if (credits && window.location.pathname === CREDITS_PATH) {
    const { mountCredits } = await import("./credits/mount.tsx");
    await mountCredits(credits);
    return;
  }
  const legal = legalPageOf(window.location.pathname);
  if (credits && legal) {
    const { mountLegal } = await import("./legal/mount.tsx");
    await mountLegal(credits, legal);
    return;
  }
  resumeMarked();
  markOnLeave();
  void loadMapView().then(
    () => whenIdle(warmSchemas),
    () => undefined,
  );
  void geoFilesFor(window.location.origin).national();
  const root = document.getElementById("root");
  if (!root) {
    throw new Error("The page has no root element");
  }
  const mapStyle = await applyStartupPreferences(window.location.search, window.localStorage);
  const tier = detectGpuTier();
  startGlass(tier);
  useAppStore.setState({
    gpuTier: tier,
    terrainWanted: initialTerrain3d(tier, window.localStorage),
    buildings: initialBuildings(tier, window.localStorage),
    selectionTilt: initialSelectionTilt(window.localStorage),
    autoFollow: initialAutoFollow(window.localStorage),
  });
  useAppStore.getState().setFollowView(initialFollowView(window.localStorage), true);
  useAppStore.getState().setMapStyle(mapStyle);
  if (hasWebgl2()) startLiveEarly(useAppStore.getState().theme, window.location.search);
  if (import.meta.env.DEV || new URLSearchParams(window.location.search).has("probe")) {
    const { select, setFocusLand, setMapStyle, setTerrain3d } = useAppStore.getState();
    Object.assign(window, {
      gerlines: {
        select,
        focusLand: setFocusLand,
        mapStyle: setMapStyle,
        terrain3d: setTerrain3d,
        language: (code: string) =>
          isLocale(code) ? changeLocale(code, { persist: false }) : Promise.resolve(),
      },
    });
  }
  createRoot(root).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

void start();
