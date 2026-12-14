import { afterEach, describe, expect, it, vi } from "vitest";
import {
  followSystemTheme,
  initialMapStyle,
  initialTheme,
  MAP_STYLE_STORAGE_KEY,
  readStoredStyle,
  readStoredTheme,
  storeMapStyle,
  storeTheme,
  styleFromSearch,
  systemTheme,
  THEME_STORAGE_KEY,
  themeFromSearch,
} from "./preference.ts";

function memoryStorage(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
  };
}

const BROKEN = {
  getItem: () => {
    throw new Error("blocked");
  },
  setItem: () => {
    throw new Error("blocked");
  },
};

describe("themeFromSearch", () => {
  it("reads a theme the address asks for and ignores anything else", () => {
    expect(themeFromSearch("?theme=light")).toBe("light");
    expect(themeFromSearch("?theme=dark")).toBe("dark");
    expect(themeFromSearch("?theme=sepia")).toBeUndefined();
    expect(themeFromSearch("")).toBeUndefined();
  });
});

describe("stored theme", () => {
  it("round trips the choice through storage", () => {
    const storage = memoryStorage();

    storeTheme(storage, "light");

    expect(storage.getItem(THEME_STORAGE_KEY)).toBe("light");
    expect(readStoredTheme(storage)).toBe("light");
  });

  it("ignores a stored value that is not a theme", () => {
    expect(readStoredTheme(memoryStorage({ [THEME_STORAGE_KEY]: "sepia" }))).toBeUndefined();
  });

  it("survives storage that throws", () => {
    expect(readStoredTheme(BROKEN)).toBeUndefined();
    expect(() => storeTheme(BROKEN, "dark")).not.toThrow();
  });
});

const DARK_SYSTEM = () => "dark" as const;
const LIGHT_SYSTEM = () => "light" as const;

describe("systemTheme", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("follows the colour scheme the system asks for", () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query === "(prefers-color-scheme: dark)",
    }));
    expect(systemTheme()).toBe("dark");

    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    expect(systemTheme()).toBe("light");
  });

  it("is light when the browser cannot tell", () => {
    vi.stubGlobal("matchMedia", undefined);
    expect(systemTheme()).toBe("light");

    vi.stubGlobal("matchMedia", () => {
      throw new Error("blocked");
    });
    expect(systemTheme()).toBe("light");
  });
});

describe("initialTheme", () => {
  it("follows the system when nothing is stored or asked for", () => {
    expect(initialTheme("", memoryStorage(), DARK_SYSTEM)).toBe("dark");
    expect(initialTheme("", memoryStorage(), LIGHT_SYSTEM)).toBe("light");
  });

  it("lets a stored choice win over the system", () => {
    expect(initialTheme("", memoryStorage({ [THEME_STORAGE_KEY]: "light" }), DARK_SYSTEM)).toBe(
      "light",
    );
    expect(initialTheme("", memoryStorage({ [THEME_STORAGE_KEY]: "dark" }), LIGHT_SYSTEM)).toBe(
      "dark",
    );
  });

  it("falls back to the system when the stored value is not a theme or the storage throws", () => {
    expect(initialTheme("", memoryStorage({ [THEME_STORAGE_KEY]: "sepia" }), DARK_SYSTEM)).toBe(
      "dark",
    );
    expect(initialTheme("", BROKEN, LIGHT_SYSTEM)).toBe("light");
  });

  it("lets the address win over the stored choice", () => {
    const storage = memoryStorage({ [THEME_STORAGE_KEY]: "light" });

    expect(initialTheme("?theme=dark", storage, LIGHT_SYSTEM)).toBe("dark");
    expect(initialTheme("", storage, DARK_SYSTEM)).toBe("light");
  });
});

describe("map style preference", () => {
  it("reads a style the address asks for and ignores anything else", () => {
    expect(styleFromSearch("?style=terrain")).toBe("terrain");
    expect(styleFromSearch("?style=satellite&theme=light")).toBe("satellite");
    expect(styleFromSearch("?style=topo")).toBeUndefined();
  });

  it("stores the style together with the theme it brings", () => {
    const storage = memoryStorage();

    storeMapStyle(storage, "terrain");

    expect(storage.getItem(MAP_STYLE_STORAGE_KEY)).toBe("terrain");
    expect(storage.getItem(THEME_STORAGE_KEY)).toBe("light");
    expect(readStoredStyle(storage)).toBe("terrain");
    expect(() => storeMapStyle(BROKEN, "dark")).not.toThrow();
    expect(readStoredStyle(BROKEN)).toBeUndefined();
  });

  it("starts with the address style, then the address theme, then the stored style, then the stored theme", () => {
    const stored = memoryStorage({
      [MAP_STYLE_STORAGE_KEY]: "satellite",
      [THEME_STORAGE_KEY]: "dark",
    });

    expect(initialMapStyle("?style=terrain&theme=dark", stored)).toBe("terrain");
    expect(initialMapStyle("?theme=light", stored)).toBe("light");
    expect(initialMapStyle("", stored)).toBe("satellite");
    expect(initialMapStyle("", memoryStorage({ [THEME_STORAGE_KEY]: "light" }))).toBe("light");
    expect(initialMapStyle("", memoryStorage(), DARK_SYSTEM)).toBe("dark");
    expect(initialMapStyle("", memoryStorage(), LIGHT_SYSTEM)).toBe("light");
  });

  it("derives the interface theme from the map style", () => {
    expect(initialTheme("?style=terrain", memoryStorage())).toBe("light");
    expect(initialTheme("?style=satellite", memoryStorage())).toBe("dark");
  });
});

type ChangeListener = (event: { matches: boolean }) => void;

function fakeSystem(matches: boolean) {
  const listeners = new Set<ChangeListener>();
  return {
    matches,
    addEventListener: (_type: "change", listener: ChangeListener) => {
      listeners.add(listener);
    },
    removeEventListener: (_type: "change", listener: ChangeListener) => {
      listeners.delete(listener);
    },
    change(next: boolean) {
      for (const listener of listeners) listener({ matches: next });
    },
    count: () => listeners.size,
  };
}

describe("followSystemTheme", () => {
  it("follows the system while nothing is stored and stores nothing itself", () => {
    const system = fakeSystem(false);
    const storage = memoryStorage();
    const seen: string[] = [];

    followSystemTheme("", storage, (theme) => seen.push(theme), system);
    system.change(true);
    system.change(false);

    expect(seen).toEqual(["dark", "light"]);
    expect(storage.getItem(THEME_STORAGE_KEY)).toBeNull();
    expect(storage.getItem(MAP_STYLE_STORAGE_KEY)).toBeNull();
  });

  it("stays with a stored choice or a style or theme the address asks for", () => {
    const system = fakeSystem(false);
    const seen: string[] = [];
    const push = (theme: string) => seen.push(theme);

    followSystemTheme("", memoryStorage({ [THEME_STORAGE_KEY]: "light" }), push, system);
    followSystemTheme("", memoryStorage({ [MAP_STYLE_STORAGE_KEY]: "satellite" }), push, system);
    followSystemTheme("?theme=light", memoryStorage(), push, system);
    followSystemTheme("?style=terrain", memoryStorage(), push, system);
    system.change(true);

    expect(seen).toEqual([]);
  });

  it("treats storage that throws as nothing stored, and stops when asked", () => {
    const system = fakeSystem(false);
    const seen: string[] = [];
    const stop = followSystemTheme("", BROKEN, (theme) => seen.push(theme), system);

    system.change(true);
    stop();
    system.change(false);

    expect(seen).toEqual(["dark"]);
    expect(system.count()).toBe(0);
  });

  it("does nothing without a system source", () => {
    expect(() =>
      followSystemTheme("", memoryStorage(), () => undefined, undefined)(),
    ).not.toThrow();
  });
});
