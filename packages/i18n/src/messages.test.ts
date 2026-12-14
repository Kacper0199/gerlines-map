import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import sameAsEnglish from "../same-as-english.json";
import { CATEGORY_KEYS, ERROR_CODES } from "./copy.ts";
import { type Locale, locales } from "./locale.ts";
import * as compiled from "./paraglide/messages.js";

interface Variant {
  readonly declarations: readonly string[];
  readonly selectors: readonly string[];
  readonly match: Readonly<Record<string, string>>;
}

type Entry = string | readonly Variant[];
type Catalog = Readonly<Record<string, Entry | undefined>>;

function readCatalog(locale: Locale): Catalog {
  return JSON.parse(readFileSync(new URL(`../messages/${locale}.json`, import.meta.url), "utf8"));
}

const catalogs = Object.fromEntries(
  locales.map((locale) => [locale, readCatalog(locale)]),
) as Record<Locale, Catalog>;
const en = catalogs.en;
const translated = locales.filter((locale) => locale !== "en");

function sameAsEnglishAllowed(locale: Locale): Set<string> {
  const lists = sameAsEnglish as Readonly<Record<string, readonly string[] | undefined>>;
  return new Set([...(lists["*"] ?? []), ...(lists[locale] ?? [])]);
}

function entries(catalog: Catalog): [string, Entry][] {
  return Object.entries(catalog).filter(
    (pair): pair is [string, Entry] => !pair[0].startsWith("$") && pair[1] !== undefined,
  );
}

function leaves(entry: Entry): string[] {
  return typeof entry === "string" ? [entry] : entry.flatMap((v) => Object.values(v.match));
}

function placeholders(entry: Entry): string[] {
  const found = new Set<string>();
  for (const text of leaves(entry)) {
    for (const hit of text.matchAll(/\{(\w+)\}/g)) {
      found.add(hit[1] ?? "");
    }
  }
  return [...found].sort();
}

function pluralCategories(entry: Entry): string[] {
  if (typeof entry === "string") {
    return [];
  }
  return entry.flatMap((v) => Object.keys(v.match).map((key) => key.split("=")[1] ?? ""));
}

describe("messages carry no invisible characters", () => {
  it.each(Object.entries(catalogs))("%s has no soft hyphens", (_, catalog) => {
    expect(JSON.stringify(catalog)).not.toContain("\u00ad");
  });
});

describe("message catalogs", () => {
  const base = Object.fromEntries(entries(en));

  it("compiles one message function per English message", () => {
    const functions = Object.keys(compiled).filter((name) => name !== "m" && !name.startsWith("_"));
    expect(functions.sort()).toEqual(Object.keys(base).sort());
  });

  it.each(translated)("%s has exactly the keys of English", (locale) => {
    expect(
      entries(catalogs[locale])
        .map(([key]) => key)
        .sort(),
    ).toEqual(Object.keys(base).sort());
  });

  it.each(translated)("%s uses the same placeholders as English", (locale) => {
    const mismatches = entries(catalogs[locale])
      .filter(([key, entry]) => {
        const source = base[key];
        return source === undefined || placeholders(entry).join() !== placeholders(source).join();
      })
      .map(([key]) => key);
    expect(mismatches).toEqual([]);
  });

  it.each(translated)("%s translates every message that is not a name", (locale) => {
    const allowed = sameAsEnglishAllowed(locale);
    const untranslated = entries(catalogs[locale])
      .filter(([key, entry]) => {
        const source = base[key];
        return (
          source !== undefined &&
          !allowed.has(key) &&
          leaves(entry).join("|") === leaves(source).join("|")
        );
      })
      .map(([key]) => key);
    expect(untranslated).toEqual([]);
  });

  it.each(locales)(
    "gives the plural messages of %s exactly the categories of the language",
    (locale) => {
      const required = [...new Intl.PluralRules(locale).resolvedOptions().pluralCategories].sort();
      const plurals = entries(catalogs[locale]).filter(([, entry]) => typeof entry !== "string");
      expect(plurals.length).toBeGreaterThan(0);
      const wrong = plurals
        .filter(
          ([, entry]) => [...new Set(pluralCategories(entry))].sort().join() !== required.join(),
        )
        .map(([key]) => key);
      expect(wrong).toEqual([]);
    },
  );

  it("keeps the plural categories of English, German and Polish as written before", () => {
    const required = (locale: string) =>
      [...new Intl.PluralRules(locale).resolvedOptions().pluralCategories].sort();
    expect(required("en")).toEqual(["one", "other"]);
    expect(required("de")).toEqual(["one", "other"]);
    expect(required("pl")).toEqual(["few", "many", "one", "other"]);
  });

  it("words every error code and every category in every language", () => {
    for (const locale of locales) {
      const keys = new Set(entries(catalogs[locale]).map(([key]) => key));
      for (const code of ERROR_CODES) {
        expect(keys.has(`live_error_${code}`)).toBe(true);
      }
      for (const category of CATEGORY_KEYS) {
        expect(keys.has(`category_${category}_legend`)).toBe(true);
        expect(keys.has(`category_${category}_badge`)).toBe(true);
      }
    }
  });

  it.each([
    ["de", /[äöüß]/],
    ["pl", /[ąćęłńóśźż]/],
    ["cs", /[čďěňřšťůž]/],
    ["da", /[æøå]/],
    ["es", /[ñáéíóú]/],
    ["fr", /[àâçéèêëîôûœ]/],
    ["it", /[àèéìòù]/],
  ] as const)("keeps the special characters of %s intact", (locale, letters) => {
    const text = entries(catalogs[locale])
      .flatMap(([, entry]) => leaves(entry))
      .join("");
    expect(text).toMatch(letters);
    expect(text).not.toContain("\ufffd");
  });
});
