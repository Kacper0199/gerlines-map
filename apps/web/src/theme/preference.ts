import type { ThemeName } from "@gerlines/ui/tokens";
import { isMapStyle, type MapStyleKind, themeForStyle } from "../map/style/map-styles.ts";

export const THEME_STORAGE_KEY = "gerlines-theme";
export const MAP_STYLE_STORAGE_KEY = "gerlines-map-style";

function asTheme(value: string | null | undefined): ThemeName | undefined {
  return value === "light" || value === "dark" ? value : undefined;
}

function asStyle(value: string | null | undefined): MapStyleKind | undefined {
  return isMapStyle(value) ? value : undefined;
}

export function themeFromSearch(search: string): ThemeName | undefined {
  return asTheme(new URLSearchParams(search).get("theme"));
}

export function styleFromSearch(search: string): MapStyleKind | undefined {
  return asStyle(new URLSearchParams(search).get("style"));
}

function read(storage: Pick<Storage, "getItem">, key: string): string | null {
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

export function readStoredTheme(storage: Pick<Storage, "getItem">): ThemeName | undefined {
  return asTheme(read(storage, THEME_STORAGE_KEY));
}

export function readStoredStyle(storage: Pick<Storage, "getItem">): MapStyleKind | undefined {
  return asStyle(read(storage, MAP_STYLE_STORAGE_KEY));
}

function write(storage: Pick<Storage, "setItem">, key: string, value: string): void {
  try {
    storage.setItem(key, value);
  } catch {
    return;
  }
}

export function storeTheme(storage: Pick<Storage, "setItem">, theme: ThemeName): void {
  write(storage, THEME_STORAGE_KEY, theme);
}

export function storeMapStyle(storage: Pick<Storage, "setItem">, style: MapStyleKind): void {
  write(storage, MAP_STYLE_STORAGE_KEY, style);
  write(storage, THEME_STORAGE_KEY, themeForStyle(style));
}

/** System in the settings menu: the stored style and theme go, so the app follows the system scheme again. */
export function clearStoredTheme(storage: Pick<Storage, "removeItem">): void {
  for (const key of [MAP_STYLE_STORAGE_KEY, THEME_STORAGE_KEY]) {
    try {
      storage.removeItem(key);
    } catch {}
  }
}

export const SYSTEM_DARK_QUERY = "(prefers-color-scheme: dark)";

/** The theme the operating system asks for; light when the browser cannot tell (DESIGN.md, Overview). */
export function systemTheme(): ThemeName {
  try {
    return globalThis.matchMedia?.(SYSTEM_DARK_QUERY).matches ? "dark" : "light";
  } catch {
    return "light";
  }
}

export function initialMapStyle(
  search: string,
  storage: Pick<Storage, "getItem">,
  system: () => ThemeName = systemTheme,
): MapStyleKind {
  return (
    styleFromSearch(search) ??
    themeFromSearch(search) ??
    readStoredStyle(storage) ??
    readStoredTheme(storage) ??
    system()
  );
}

export interface SystemThemeSource {
  readonly matches: boolean;
  addEventListener(type: "change", listener: (event: { matches: boolean }) => void): void;
  removeEventListener(type: "change", listener: (event: { matches: boolean }) => void): void;
}

function systemSource(): SystemThemeSource | undefined {
  try {
    return globalThis.matchMedia?.(SYSTEM_DARK_QUERY);
  } catch {
    return undefined;
  }
}

/**
 * Follows a change of the system's colour scheme while the page is open, but only while the
 * visitor has stored no style or theme and the address asks for none; it stores nothing itself.
 * Returns the function that stops following.
 */
export function followSystemTheme(
  search: string,
  storage: Pick<Storage, "getItem">,
  onChange: (theme: ThemeName) => void,
  source: SystemThemeSource | undefined = systemSource(),
): () => void {
  if (!source) return () => undefined;
  const listener = (event: { matches: boolean }) => {
    const pinned =
      styleFromSearch(search) ??
      themeFromSearch(search) ??
      readStoredStyle(storage) ??
      readStoredTheme(storage);
    if (pinned === undefined) onChange(event.matches ? "dark" : "light");
  };
  source.addEventListener("change", listener);
  return () => source.removeEventListener("change", listener);
}

export function initialTheme(
  search: string,
  storage: Pick<Storage, "getItem">,
  system: () => ThemeName = systemTheme,
): ThemeName {
  return themeForStyle(initialMapStyle(search, storage, system));
}
