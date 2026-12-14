// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyGlass,
  GLASS_STORAGE_KEY,
  type GlassConditions,
  glassAllowed,
  glassAvailable,
  initialGlass,
  readGlassConditions,
  startGlass,
  useGlassStore,
} from "./glass.ts";

const STRONG_DESKTOP: GlassConditions = {
  wanted: true,
  tier: "high",
  systemBackdrop: false,
  viewportWidth: 1440,
  reducedTransparency: false,
  moreContrast: false,
  forcedColors: false,
  backdropFilter: true,
};

function memoryStorage(initial: Record<string, string> = {}): Storage {
  const held = new Map(Object.entries(initial));
  return {
    getItem: (key) => held.get(key) ?? null,
    setItem: (key, value) => void held.set(key, value),
    removeItem: (key) => void held.delete(key),
    clear: () => held.clear(),
    key: () => null,
    get length() {
      return held.size;
    },
  };
}

function stubMedia(matching: readonly string[]) {
  const listeners = new Map<string, Set<() => void>>();
  vi.stubGlobal("matchMedia", (query: string) => ({
    get matches() {
      return matching.includes(query);
    },
    addEventListener: (_type: string, listener: () => void) => {
      const held = listeners.get(query) ?? new Set();
      held.add(listener);
      listeners.set(query, held);
    },
    removeEventListener: (_type: string, listener: () => void) => {
      listeners.get(query)?.delete(listener);
    },
  }));
  return {
    fire: (query: string) => {
      for (const listener of listeners.get(query) ?? []) listener();
    },
    count: () => [...listeners.values()].reduce((sum, held) => sum + held.size, 0),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  delete document.documentElement.dataset.glass;
  useGlassStore.setState({ wanted: true, available: false, setWanted: () => undefined });
});

describe("glassAvailable", () => {
  it("draws glass on a strong device above the phone size", () => {
    expect(glassAvailable(STRONG_DESKTOP)).toBe(true);
    expect(glassAvailable({ ...STRONG_DESKTOP, tier: "mid" })).toBe(false);
    expect(glassAvailable({ ...STRONG_DESKTOP, tier: "low" })).toBe(false);
    expect(glassAvailable({ ...STRONG_DESKTOP, viewportWidth: 640 })).toBe(false);
    expect(glassAvailable({ ...STRONG_DESKTOP, viewportWidth: 641 })).toBe(true);
  });

  it("draws glass in WebKit on an Apple device whose renderer name hides the GPU, never on a weak one", () => {
    expect(glassAvailable({ ...STRONG_DESKTOP, tier: "mid", systemBackdrop: true })).toBe(true);
    expect(glassAvailable({ ...STRONG_DESKTOP, tier: "low", systemBackdrop: true })).toBe(false);
    expect(
      glassAvailable({ ...STRONG_DESKTOP, tier: "mid", systemBackdrop: true, viewportWidth: 390 }),
    ).toBe(false);
  });

  it("stays opaque under reduced transparency, more contrast, forced colours and without backdrop filters", () => {
    expect(glassAvailable({ ...STRONG_DESKTOP, reducedTransparency: true })).toBe(false);
    expect(glassAvailable({ ...STRONG_DESKTOP, moreContrast: true })).toBe(false);
    expect(glassAvailable({ ...STRONG_DESKTOP, forcedColors: true })).toBe(false);
    expect(glassAvailable({ ...STRONG_DESKTOP, backdropFilter: false })).toBe(false);
  });
});

describe("glassAllowed", () => {
  it("follows the visitor's switch on a device that can draw glass", () => {
    expect(glassAllowed(STRONG_DESKTOP)).toBe(true);
    expect(glassAllowed({ ...STRONG_DESKTOP, wanted: false })).toBe(false);
    expect(glassAllowed({ ...STRONG_DESKTOP, tier: "low" })).toBe(false);
  });
});

describe("readGlassConditions", () => {
  it("reads the viewport, the system settings and filter support from the browser", () => {
    vi.stubGlobal("innerWidth", 1280);
    stubMedia(["(prefers-reduced-transparency: reduce)", "(forced-colors: active)"]);
    vi.stubGlobal("CSS", { supports: (property: string) => property === "backdrop-filter" });
    expect(readGlassConditions("high")).toEqual({
      ...STRONG_DESKTOP,
      viewportWidth: 1280,
      reducedTransparency: true,
      forcedColors: true,
    });
  });

  it("counts a browser without matchMedia as having no preference", () => {
    vi.stubGlobal("matchMedia", undefined);
    expect(readGlassConditions("mid").reducedTransparency).toBe(false);
  });

  it("knows WebKit on an Apple device by its vendor", () => {
    vi.stubGlobal("navigator", { vendor: "Apple Computer, Inc." });
    expect(readGlassConditions("mid").systemBackdrop).toBe(true);
    vi.stubGlobal("navigator", { vendor: "Google Inc." });
    expect(readGlassConditions("mid").systemBackdrop).toBe(false);
  });
});

describe("applyGlass", () => {
  it("marks the root for the surface utilities", () => {
    expect(applyGlass(document.documentElement, STRONG_DESKTOP)).toBe(true);
    expect(document.documentElement.dataset.glass).toBe("on");
    expect(applyGlass(document.documentElement, { ...STRONG_DESKTOP, tier: "mid" })).toBe(false);
    expect(document.documentElement.dataset.glass).toBe("off");
  });
});

describe("the glass setting", () => {
  it("is on until the visitor turns it off", () => {
    expect(initialGlass(memoryStorage())).toBe(true);
    expect(initialGlass(memoryStorage({ [GLASS_STORAGE_KEY]: "off" }))).toBe(false);
    expect(initialGlass(memoryStorage({ [GLASS_STORAGE_KEY]: "on" }))).toBe(true);
  });
});

describe("startGlass", () => {
  function strongBrowser(matching: readonly string[] = []) {
    vi.stubGlobal("innerWidth", 1440);
    vi.stubGlobal("CSS", { supports: () => true });
    return stubMedia(matching);
  }

  it("turns glass on by default on a strong desktop and tells the settings it is available", () => {
    strongBrowser();
    const stop = startGlass("high", document.documentElement, memoryStorage());
    expect(document.documentElement.dataset.glass).toBe("on");
    expect(useGlassStore.getState()).toMatchObject({ wanted: true, available: true });
    stop();
  });

  it("keeps the stored choice, and the switch stores the next one and applies it at once", () => {
    strongBrowser();
    const storage = memoryStorage({ [GLASS_STORAGE_KEY]: "off" });
    const stop = startGlass("high", document.documentElement, storage);
    expect(document.documentElement.dataset.glass).toBe("off");
    expect(useGlassStore.getState()).toMatchObject({ wanted: false, available: true });
    useGlassStore.getState().setWanted(true);
    expect(document.documentElement.dataset.glass).toBe("on");
    expect(storage.getItem(GLASS_STORAGE_KEY)).toBe("on");
    useGlassStore.getState().setWanted(false);
    expect(document.documentElement.dataset.glass).toBe("off");
    expect(storage.getItem(GLASS_STORAGE_KEY)).toBe("off");
    stop();
  });

  it("offers no switch on a device that cannot draw glass", () => {
    strongBrowser();
    const stop = startGlass("low", document.documentElement, memoryStorage());
    expect(document.documentElement.dataset.glass).toBe("off");
    expect(useGlassStore.getState().available).toBe(false);
    stop();
  });

  it("follows the system when reduced transparency is switched on while the page is open, and the window when it shrinks to a phone", () => {
    const matching: string[] = [];
    const media = strongBrowser(matching);
    const stop = startGlass("high", document.documentElement, memoryStorage());
    expect(document.documentElement.dataset.glass).toBe("on");
    matching.push("(prefers-reduced-transparency: reduce)");
    media.fire("(prefers-reduced-transparency: reduce)");
    expect(document.documentElement.dataset.glass).toBe("off");
    expect(useGlassStore.getState().available).toBe(false);
    matching.length = 0;
    media.fire("(prefers-reduced-transparency: reduce)");
    expect(document.documentElement.dataset.glass).toBe("on");
    vi.stubGlobal("innerWidth", 390);
    window.dispatchEvent(new Event("resize"));
    expect(document.documentElement.dataset.glass).toBe("off");
    stop();
    expect(media.count()).toBe(0);
  });
});
