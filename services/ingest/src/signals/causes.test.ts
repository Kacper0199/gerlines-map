import { describe, expect, it } from "vitest";
import {
  CAUSE_CODES,
  type CauseMapRow,
  type CauseScheme,
  causeCode,
  causeMapRows,
  currentCauseMapRows,
  GTFS_RT_CAUSE_MAP,
  IRIS_CODE_MAP,
  IRIS_HIM_CATEGORY_MAP,
  isNeutral,
  labelKeyOf,
  lookupCause,
  NEUTRAL_CAUSE,
  neutralVersionValues,
  OPENBOARDS_DISRUPTION_CAUSE_MAP,
  openBoardsDisruptionCause,
  openBoardsRisCause,
} from "./causes.ts";

/**
 * Source values whose meaning involves persons, their health or an operation of police, fire brigade or
 * rescue services, for every vocabulary the map reads (binding rule 1 of docs/signals.md).
 * IRIS 13 and 67 are police operations (D-103): every recorded gtfs.de alert with their texts carried
 * POLICE_ACTIVITY.
 */
const PERSON_VALUES: Readonly<Record<CauseScheme, readonly string[]>> = {
  iris_code: ["2", "3", "5", "6", "7", "8", "13", "19", "23", "67"],
  iris_him_category: ["MEDIZINISCHER_NOTFALL", "POLIZEIEINSATZ"],
  gtfs_rt_cause: ["ACCIDENT", "POLICE_ACTIVITY", "MEDICAL_EMERGENCY"],
};

const valueKey = (row: Pick<CauseMapRow, "scheme" | "sourceValue">) =>
  `${row.scheme}:${row.sourceValue}`;

const PERSON_WORDS =
  /person|people|medic|mediz|doctor|police|polizei|fire|feuer|ambulance|injur|accident|suicid|emergency_brake|notarzt/i;

describe("cause taxonomy", () => {
  it("has one neutral code, and it is a primary external cause", () => {
    const neutral = CAUSE_CODES.filter((cause) => cause.neutral);
    expect(neutral.map((cause) => cause.code)).toEqual([NEUTRAL_CAUSE]);
    expect(causeCode(NEUTRAL_CAUSE)).toMatchObject({ family: "external", isPrimary: true });
  });

  it("names no cause that would tell which person-related cause it was", () => {
    const named = CAUSE_CODES.map((cause) => cause.code).filter((code) => code !== NEUTRAL_CAUSE);
    expect(named.filter((code) => PERSON_WORDS.test(code))).toEqual([]);
  });

  it("keeps codes unique, inside their family, with the label key of the code", () => {
    const codes = CAUSE_CODES.map((cause) => cause.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const cause of CAUSE_CODES) {
      expect(cause.code === cause.family || cause.code.startsWith(`${cause.family}.`)).toBe(true);
      expect(labelKeyOf(cause.code)).toBe(`cause.${cause.code}`);
    }
  });

  it("maps every source value to a known cause or on purpose to none", () => {
    for (const row of causeMapRows()) {
      if (row.causeCode !== null) expect(causeCode(row.causeCode), row.sourceValue).toBeDefined();
    }
  });

  it("covers every IRIS code from 0 to 99", () => {
    expect(Object.keys(IRIS_CODE_MAP).map(Number)).toEqual(
      Array.from({ length: 100 }, (_, i) => i),
    );
  });
});

describe("neutral class by cause code, whatever the source", () => {
  it.each(Object.entries(PERSON_VALUES) as [CauseScheme, readonly string[]][])(
    "maps the person-related values of %s to the one neutral code",
    (scheme, values) => {
      for (const value of values) {
        expect(lookupCause(scheme, value), `${scheme} ${value}`).toEqual({
          mapped: true,
          causeCode: NEUTRAL_CAUSE,
        });
      }
    },
  );

  it("sends nothing else to the neutral code", () => {
    const neutral = currentCauseMapRows()
      .filter((row) => row.causeCode === NEUTRAL_CAUSE)
      .map(valueKey)
      .sort();
    const expected = Object.entries(PERSON_VALUES)
      .flatMap(([scheme, values]) => values.map((value) => `${scheme}:${value}`))
      .sort();
    expect(neutral).toEqual(expected);
  });

  it("decides neutrality by the cause code alone", () => {
    expect(isNeutral(NEUTRAL_CAUSE)).toBe(true);
    for (const cause of CAUSE_CODES.filter((c) => c.code !== NEUTRAL_CAUSE)) {
      expect(isNeutral(cause.code)).toBe(false);
    }
    expect(isNeutral(null)).toBe(false);
  });

  it("tells an unmapped value from one mapped to no cause", () => {
    expect(lookupCause("iris_code", 0)).toEqual({ mapped: true, causeCode: null });
    expect(lookupCause("iris_code", 1000)).toEqual({ mapped: false });
    expect(lookupCause("iris_him_category", "NEU")).toEqual({ mapped: false });
  });

  it("lists every map entry once as its newest version, in a stable order", () => {
    const rows = currentCauseMapRows();
    const total =
      Object.keys(IRIS_CODE_MAP).length +
      Object.keys(IRIS_HIM_CATEGORY_MAP).length +
      Object.keys(GTFS_RT_CAUSE_MAP).length;
    expect(rows).toHaveLength(total);
    expect(new Set(rows.map(valueKey)).size).toBe(total);
    expect(currentCauseMapRows()).toEqual(rows);
    for (const row of rows) {
      expect(lookupCause(row.scheme, row.sourceValue)).toEqual({
        mapped: true,
        causeCode: row.causeCode,
      });
    }
  });

  it("keeps staff shortage and illness of staff an operational cause", () => {
    for (const code of [4, 30, 49, 50, 51]) {
      expect(lookupCause("iris_code", code), String(code)).toEqual({
        mapped: true,
        causeCode: "operational.crew",
      });
    }
  });
});

describe("versions of the map", () => {
  it("keeps the replaced mappings of IRIS 13 and 67 as version 1 beside their neutral version 2", () => {
    const rows = causeMapRows().filter(
      (row) => row.scheme === "iris_code" && ["13", "67"].includes(row.sourceValue),
    );
    expect(rows).toEqual([
      {
        scheme: "iris_code",
        sourceValue: "13",
        mapVersion: 1,
        causeCode: "operational.border_control",
      },
      { scheme: "iris_code", sourceValue: "13", mapVersion: 2, causeCode: NEUTRAL_CAUSE },
      { scheme: "iris_code", sourceValue: "67", mapVersion: 1, causeCode: "external.authority" },
      { scheme: "iris_code", sourceValue: "67", mapVersion: 2, causeCode: NEUTRAL_CAUSE },
    ]);
  });

  it("holds every version once and takes the highest version of a value as the current map", () => {
    const all = causeMapRows();
    const versionKey = (row: CauseMapRow) => `${valueKey(row)}:${row.mapVersion}`;
    expect(new Set(all.map(versionKey)).size).toBe(all.length);
    const newest = new Map<string, CauseMapRow>();
    for (const row of all) {
      const held = newest.get(valueKey(row));
      if (!held || row.mapVersion > held.mapVersion) newest.set(valueKey(row), row);
    }
    expect([...newest.values()].sort((a, b) => versionKey(a).localeCompare(versionKey(b)))).toEqual(
      [...currentCauseMapRows()].sort((a, b) => versionKey(a).localeCompare(versionKey(b))),
    );
    for (const row of all) expect(row.mapVersion).toBeGreaterThan(0);
    expect(all.filter((row) => row.mapVersion > 1).map(versionKey)).toEqual([
      "iris_code:13:2",
      "iris_code:67:2",
    ]);
  });

  it("only ever makes the persons rule stricter: a value neutral in one version is neutral in every later one", () => {
    const all = causeMapRows();
    for (const row of all.filter((r) => isNeutral(r.causeCode))) {
      for (const later of all.filter(
        (r) => valueKey(r) === valueKey(row) && r.mapVersion > row.mapVersion,
      )) {
        expect(isNeutral(later.causeCode), `${valueKey(later)}:${later.mapVersion}`).toBe(true);
      }
    }
  });

  it("lists the source values that make a stored IRIS version neutral as the parser judges it", () => {
    const values = neutralVersionValues();
    expect([...values.neutralCodes].sort((a, b) => a - b)).toEqual(
      PERSON_VALUES.iris_code.map(Number).sort((a, b) => a - b),
    );
    expect([...values.neutralCodes, ...values.harmlessCodes].sort((a, b) => a - b)).toEqual(
      Array.from({ length: 100 }, (_, i) => i),
    );
    expect(values.harmlessCodes.filter((code) => values.neutralCodes.includes(code))).toEqual([]);
    expect(values.harmlessCodes).toContain(0);
    expect(values.harmlessCodes).toContain(50);
    expect([...values.harmlessCategories].sort()).toEqual([
      "BAUARBEITEN",
      "TECHNISCHES_PROBLEM_FAHRZEUG",
      "TECHNISCHES_PROBLEM_STRECKE",
      "URSACHE_UNSPEZIFIZIERT",
    ]);
  });
});

describe("OpenBoards causes", () => {
  it("maps every disruption cause to a known code, neutral for persons and for the two causes that name none", () => {
    for (const code of Object.values(OPENBOARDS_DISRUPTION_CAUSE_MAP)) {
      expect(causeCode(code), code).toBeDefined();
    }
    const neutral = Object.entries(OPENBOARDS_DISRUPTION_CAUSE_MAP)
      .filter(([, code]) => isNeutral(code))
      .map(([value]) => value)
      .sort();
    expect(neutral).toEqual([
      "ACCIDENT",
      "MEDICAL_EMERGENCY",
      "OTHER_CAUSE",
      "POLICE_ACTIVITY",
      "UNKNOWN_CAUSE",
    ]);
  });

  it("gives the neutral code for a disruption without a cause or with one the map does not know", () => {
    expect(openBoardsDisruptionCause(undefined)).toBe(NEUTRAL_CAUSE);
    expect(openBoardsDisruptionCause("PERSONS_ON_TRACK")).toBe(NEUTRAL_CAUSE);
    expect(openBoardsDisruptionCause("toString")).toBe(NEUTRAL_CAUSE);
    expect(openBoardsDisruptionCause("CONSTRUCTION")).toBe("construction");
  });

  it("reads RIS cause codes through the IRIS map, with or without a leading zero", () => {
    for (const value of PERSON_VALUES.iris_code) {
      expect(openBoardsRisCause(value), value).toBe(NEUTRAL_CAUSE);
      expect(openBoardsRisCause(value.padStart(2, "0")), value).toBe(NEUTRAL_CAUSE);
    }
    expect(openBoardsRisCause("43")).toBe("operational.preceding_train");
    expect(openBoardsRisCause("51")).toBe("operational.crew");
    expect(openBoardsRisCause("86")).toBe("quality.reservation");
    expect(openBoardsRisCause("00")).toBeNull();
  });

  it("makes a code outside the IRIS map neutral, whatever it looks like", () => {
    for (const value of ["100", "512", "7a", "", "x"]) {
      expect(openBoardsRisCause(value), value).toBe(NEUTRAL_CAUSE);
    }
  });
});
