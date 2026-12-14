import { describe, expect, it } from "vitest";
import {
  CAUSE_NAMING_KINDS,
  HARMLESS_HIM_CATEGORIES,
  isHarmlessHimCategory,
  isMappedIrisCode,
  isNeutralIrisCode,
  KEYED_HASH,
  MAPPED_IRIS_CODE_MAX,
  NEUTRAL_CAUSE_CODE,
  NEUTRAL_HIM_CATEGORIES,
  NEUTRAL_IRIS_CODES,
  noticeSourceInvolvesPersons,
} from "./persons.ts";

const persons = (kind: string | null, code: number | null, category: string | null = null) =>
  noticeSourceInvolvesPersons({ kind, code, category });

describe("the persons source values of rule 1", () => {
  it("lists each neutral code and category once, inside the mapped codes, apart from the harmless ones", () => {
    expect(NEUTRAL_CAUSE_CODE).toBe("external.emergency");
    expect([...NEUTRAL_IRIS_CODES]).toEqual([2, 3, 5, 6, 7, 8, 13, 19, 23, 67]);
    expect(new Set(NEUTRAL_IRIS_CODES).size).toBe(NEUTRAL_IRIS_CODES.length);
    expect(NEUTRAL_IRIS_CODES.every(isMappedIrisCode)).toBe(true);
    expect(MAPPED_IRIS_CODE_MAX).toBe(99);
    expect([...NEUTRAL_HIM_CATEGORIES]).toEqual(["MEDIZINISCHER_NOTFALL", "POLIZEIEINSATZ"]);
    expect([...HARMLESS_HIM_CATEGORIES]).toEqual([
      "BAUARBEITEN",
      "TECHNISCHES_PROBLEM_FAHRZEUG",
      "TECHNISCHES_PROBLEM_STRECKE",
      "URSACHE_UNSPEZIFIZIERT",
    ]);
    expect(NEUTRAL_HIM_CATEGORIES.filter(isHarmlessHimCategory)).toEqual([]);
    expect([...CAUSE_NAMING_KINDS]).toEqual(["delay_cause", "quality"]);
  });

  it("holds a neutral code to the neutral class whatever the kind of the notice", () => {
    for (const code of NEUTRAL_IRIS_CODES) {
      expect(isNeutralIrisCode(code)).toBe(true);
      for (const kind of ["delay_cause", "quality", "him", "free", "ibis", "other_message", null]) {
        expect(persons(kind, code), `${kind} ${code}`).toBe(true);
      }
    }
    expect([0, 1, 4, 43, 50, 99].filter(isNeutralIrisCode)).toEqual([]);
  });

  it("denies by default: a HIM category outside the harmless ones, a cause code the map does not hold", () => {
    for (const category of [...NEUTRAL_HIM_CATEGORIES, "ERFUNDENE_KATEGORIE", "", "bauarbeiten"]) {
      expect(persons("him", null, category), category).toBe(true);
      expect(persons("delay_cause", 43, category), category).toBe(true);
    }
    for (const code of [100, 150, -1, 2.5, Number.NaN]) {
      expect(persons("delay_cause", code), String(code)).toBe(true);
      expect(persons("quality", code), String(code)).toBe(true);
      expect(persons("free", code), String(code)).toBe(false);
      expect(persons(null, code), String(code)).toBe(false);
    }
  });

  it("leaves a cause that involves no person alone", () => {
    for (const category of HARMLESS_HIM_CATEGORIES) {
      expect(persons("him", null, category), category).toBe(false);
    }
    expect(persons("delay_cause", 43)).toBe(false);
    expect(persons("delay_cause", 50)).toBe(false);
    expect(persons("quality", 80)).toBe(false);
    expect(persons("platform_change", null)).toBe(false);
    expect(persons("delay_cause", 0)).toBe(false);
    expect(persons("delay_cause", MAPPED_IRIS_CODE_MAX)).toBe(false);
  });

  it("knows a keyed hash by its form alone", () => {
    expect(KEYED_HASH.test("a".repeat(64))).toBe(true);
    for (const other of [
      "a".repeat(63),
      "A".repeat(64),
      `${"a".repeat(64)} `,
      "invented-message-1",
    ]) {
      expect(KEYED_HASH.test(other), other).toBe(false);
    }
  });
});
