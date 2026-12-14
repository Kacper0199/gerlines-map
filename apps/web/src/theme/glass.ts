import { PHONE_MAX_WIDTH } from "@gerlines/ui/tokens";
import { create } from "zustand";
import type { GpuTier } from "../map/terrain/gpu-tier.ts";
import { readToggle, storeToggle } from "../map/terrain/policy.ts";

export const GLASS_STORAGE_KEY = "gerlines-glass";

export interface GlassConditions {
  /** The visitor's own switch in the settings, on until they turn it off. */
  readonly wanted: boolean;
  readonly tier: GpuTier;
  /** WebKit on an Apple device, which draws backdrop filters with the system's own backdrop layer. */
  readonly systemBackdrop: boolean;
  readonly viewportWidth: number;
  readonly reducedTransparency: boolean;
  readonly moreContrast: boolean;
  readonly forcedColors: boolean;
  readonly backdropFilter: boolean;
}

/**
 * Whether this device and its settings can draw the glass material (DESIGN.md, Translucency): a strong GPU, or
 * WebKit on an Apple device whose renderer name hides the GPU, above the phone size, never under reduced
 * transparency, more contrast or forced colours. Everywhere else every surface draws its opaque base.
 */
export function glassAvailable(conditions: Omit<GlassConditions, "wanted">): boolean {
  const strong =
    conditions.tier === "high" || (conditions.tier === "mid" && conditions.systemBackdrop);
  return (
    strong &&
    conditions.viewportWidth > PHONE_MAX_WIDTH &&
    !conditions.reducedTransparency &&
    !conditions.moreContrast &&
    !conditions.forcedColors &&
    conditions.backdropFilter
  );
}

export function glassAllowed(conditions: GlassConditions): boolean {
  return conditions.wanted && glassAvailable(conditions);
}

const MEDIA = {
  reducedTransparency: "(prefers-reduced-transparency: reduce)",
  moreContrast: "(prefers-contrast: more)",
  forcedColors: "(forced-colors: active)",
} as const;

function matches(query: string): boolean {
  try {
    return globalThis.matchMedia?.(query).matches ?? false;
  } catch {
    return false;
  }
}

function supportsBackdropFilter(): boolean {
  try {
    return (
      globalThis.CSS?.supports?.("backdrop-filter", "blur(1px)") === true ||
      globalThis.CSS?.supports?.("-webkit-backdrop-filter", "blur(1px)") === true
    );
  } catch {
    return false;
  }
}

function appleWebKit(): boolean {
  return (globalThis.navigator?.vendor ?? "").startsWith("Apple");
}

export function readGlassConditions(tier: GpuTier, wanted = true): GlassConditions {
  return {
    wanted,
    tier,
    systemBackdrop: appleWebKit(),
    viewportWidth: globalThis.innerWidth ?? 0,
    reducedTransparency: matches(MEDIA.reducedTransparency),
    moreContrast: matches(MEDIA.moreContrast),
    forcedColors: matches(MEDIA.forcedColors),
    backdropFilter: supportsBackdropFilter(),
  };
}

/** Sets `data-glass` on the root, which the surface utilities of `@gerlines/ui` read. */
export function applyGlass(root: HTMLElement, conditions: GlassConditions): boolean {
  const allowed = glassAllowed(conditions);
  root.dataset.glass = allowed ? "on" : "off";
  return allowed;
}

export function initialGlass(storage: Pick<Storage, "getItem">): boolean {
  return readToggle(storage, GLASS_STORAGE_KEY) ?? true;
}

export interface GlassState {
  /** The visitor's switch. */
  readonly wanted: boolean;
  /** Whether the device can draw glass at all; the settings offer the switch only then. */
  readonly available: boolean;
  setWanted(on: boolean): void;
}

export const useGlassStore = create<GlassState>()(() => ({
  wanted: true,
  available: false,
  setWanted: () => undefined,
}));

function browserStorage(): Storage | undefined {
  try {
    return globalThis.localStorage ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * Applies the glass gate now and keeps it applied while the window, the system settings or the visitor's switch
 * change. Returns the function that stops watching.
 */
export function startGlass(
  tier: GpuTier,
  root: HTMLElement = document.documentElement,
  storage: Storage | undefined = browserStorage(),
): () => void {
  const apply = () => {
    const conditions = readGlassConditions(tier, useGlassStore.getState().wanted);
    applyGlass(root, conditions);
    const available = glassAvailable(conditions);
    if (useGlassStore.getState().available !== available) useGlassStore.setState({ available });
  };
  useGlassStore.setState({
    wanted: storage === undefined ? true : initialGlass(storage),
    setWanted: (wanted) => {
      useGlassStore.setState({ wanted });
      if (storage !== undefined) storeToggle(storage, GLASS_STORAGE_KEY, wanted);
      apply();
    },
  });
  apply();
  const queries = Object.values(MEDIA).flatMap((query) => {
    try {
      return [globalThis.matchMedia(query)];
    } catch {
      return [];
    }
  });
  for (const query of queries) query.addEventListener("change", apply);
  globalThis.addEventListener("resize", apply);
  return () => {
    for (const query of queries) query.removeEventListener("change", apply);
    globalThis.removeEventListener("resize", apply);
  };
}
