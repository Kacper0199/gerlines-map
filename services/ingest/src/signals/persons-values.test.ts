import {
  HARMLESS_HIM_CATEGORIES,
  MAPPED_IRIS_CODE_MAX,
  NEUTRAL_CAUSE_CODE,
  NEUTRAL_HIM_CATEGORIES,
  NEUTRAL_IRIS_CODES,
  noticeSourceInvolvesPersons,
} from "@gerlines/schema/signals/persons";
import { describe, expect, it } from "vitest";
import type { IrisMessage } from "../db-apis/iris.ts";
import {
  IRIS_CODE_MAP,
  IRIS_HIM_CATEGORY_MAP,
  isNeutral,
  NEUTRAL_CAUSE,
  neutralVersionValues,
} from "./causes.ts";
import { messageCause } from "./iris-notices.ts";

/** The kind the parser gives a message type (`KIND_OF_TYPE` of the parser, repeated so a change there is seen). */
const KIND_OF_TYPE: Readonly<Record<string, string>> = {
  d: "delay_cause",
  q: "quality",
  h: "him",
  f: "free",
  i: "ibis",
};

const message = (
  type: string | null,
  code: number | null,
  category: string | null,
): IrisMessage => ({
  id: "invented-message",
  type,
  code,
  category,
  priority: null,
  timestamp: null,
  validFrom: null,
  validTo: null,
  deleted: false,
});

describe("the persons source values, one list for the parser and the API", () => {
  it("builds the cause map's neutral codes and categories from the list of the schema package", () => {
    expect(NEUTRAL_CAUSE).toBe(NEUTRAL_CAUSE_CODE);
    const neutralOf = (map: Readonly<Record<string, string | null>>) =>
      Object.entries(map)
        .filter(([, cause]) => isNeutral(cause))
        .map(([value]) => value);
    expect(neutralOf(IRIS_CODE_MAP).map(Number)).toEqual([...NEUTRAL_IRIS_CODES]);
    expect(neutralOf(IRIS_HIM_CATEGORY_MAP).sort()).toEqual([...NEUTRAL_HIM_CATEGORIES].sort());
    const values = neutralVersionValues();
    expect([...values.neutralCodes]).toEqual([...NEUTRAL_IRIS_CODES]);
    expect([...values.harmlessCategories].sort()).toEqual([...HARMLESS_HIM_CATEGORIES].sort());
    expect(Object.keys(IRIS_HIM_CATEGORY_MAP).sort()).toEqual(
      [...HARMLESS_HIM_CATEGORIES, ...NEUTRAL_HIM_CATEGORIES].sort(),
    );
  });

  it("holds every IRIS code up to the highest one the schema package calls mapped, and none above", () => {
    expect(Object.keys(IRIS_CODE_MAP).map(Number)).toEqual(
      Array.from({ length: MAPPED_IRIS_CODE_MAX + 1 }, (_, code) => code),
    );
  });

  it("maps no harmless category to no cause, which the notice views read as the neutral class", () => {
    for (const category of HARMLESS_HIM_CATEGORIES) {
      expect(IRIS_HIM_CATEGORY_MAP[category], category).toEqual(expect.any(String));
      expect(isNeutral(IRIS_HIM_CATEGORY_MAP[category] ?? null), category).toBe(false);
    }
  });

  it("stores as neutral exactly the messages the shared rule holds to the neutral class, so the database never refuses the parser", () => {
    const codes = [null, ...Array.from({ length: 131 }, (_, code) => code)];
    const categories = [
      null,
      ...HARMLESS_HIM_CATEGORIES,
      ...NEUTRAL_HIM_CATEGORIES,
      "ERFUNDENE_KATEGORIE",
    ];
    const cases = ["d", "q", "h", "f", "i", "x", null].flatMap((type) =>
      codes.flatMap((code) => categories.map((category) => ({ type, code, category }))),
    );
    const stored = cases.map(({ type, code, category }) =>
      isNeutral(messageCause(message(type, code, category)).causeCode),
    );
    const ruled = cases.map(({ type, code, category }) =>
      noticeSourceInvolvesPersons({
        kind: KIND_OF_TYPE[type ?? ""] ?? "other_message",
        code,
        category,
      }),
    );
    expect(cases.filter((_, index) => stored[index] !== ruled[index])).toEqual([]);
    expect(cases).toHaveLength(7 * 132 * 8);
    const neutral = stored.filter(Boolean).length;
    expect(neutral).toBeGreaterThan(cases.length / 3);
    expect(neutral).toBeLessThan(cases.length);
  });
});
