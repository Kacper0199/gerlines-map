import { readdirSync, readFileSync } from "node:fs";
import {
  IRIS_CODE_MAP,
  isNeutral,
  lookupCause,
  NEUTRAL_CAUSE,
  neutralVersionValues,
} from "@gerlines/ingest/causes";
import { SignalNotice } from "@gerlines/schema/signals";
import {
  HARMLESS_HIM_CATEGORIES,
  NEUTRAL_CAUSE_CODE,
  NEUTRAL_HIM_CATEGORIES,
  NEUTRAL_IRIS_CODES,
} from "@gerlines/schema/signals/persons";
import { describe, expect, it } from "vitest";
import { involvesPersons, SHOWN_HIM_CATEGORIES } from "./persons.ts";
import { serialiseNotices } from "./serialise.ts";
import type { NoticeRow } from "./store.ts";

const KINDS = ["delay_cause", "quality", "him", "free", "ibis", "other_message", "platform_change"];
const CODES = [null, ...Array.from({ length: 131 }, (_, code) => code)];
const CATEGORIES = [
  null,
  ...HARMLESS_HIM_CATEGORIES,
  ...NEUTRAL_HIM_CATEGORIES,
  "ERFUNDENE_KATEGORIE",
];

/** What the cause map of the notice parser makes of a row's own source values, as the notice views judge them. */
function parserHoldsNeutral(kind: string, code: number | null, category: string | null): boolean {
  if (category !== null) {
    const found = lookupCause("iris_him_category", category);
    if (!found.mapped || found.causeCode === null || isNeutral(found.causeCode)) return true;
  }
  if (code === null) return false;
  const found = lookupCause("iris_code", code);
  return found.mapped ? isNeutral(found.causeCode) : kind === "delay_cause" || kind === "quality";
}

/** A row as a query that judged nothing hands it over; station, train and times are invented. */
function unjudged(overrides: Partial<NoticeRow>): NoticeRow {
  return {
    neutral: false,
    cause_code: "unknown",
    kind: "delay_cause",
    code: null,
    category: null,
    priority: 1,
    valid_from: "2030-01-01T10:40:00Z",
    valid_to: "2030-01-01T13:40:00Z",
    issued_at: "2030-01-01T10:41:00Z",
    detail: {},
    notice_key: "invented-message-17",
    message_count: null,
    first_observed_at: "2030-01-01T10:43:00Z",
    last_observed_at: "2030-01-01T11:58:00Z",
    ended_at: null,
    station_eva: 9900001,
    train_category: "XX",
    train_number: "991234",
    train_line: null,
    scheduled_at: "2030-01-01T11:02:00Z",
    trip_instance_id: null,
    stop_index: null,
    link_method: null,
    source_id: "db-iris",
    ...overrides,
  };
}

describe("the persons source values the API judges by", () => {
  it("are the lists the notice parser's cause map is built from", () => {
    expect(NEUTRAL_CAUSE).toBe(NEUTRAL_CAUSE_CODE);
    const map = neutralVersionValues();
    expect([...SHOWN_HIM_CATEGORIES].sort()).toEqual([...map.harmlessCategories].sort());
    expect([...map.neutralCodes]).toEqual([...NEUTRAL_IRIS_CODES]);
    expect(Object.keys(IRIS_CODE_MAP)).toHaveLength(100);
  });

  it("hold every row to the neutral class that the parser's map holds to it, and no other, for every kind, code and category", () => {
    const cases = KINDS.flatMap((kind) =>
      CODES.flatMap((code) => CATEGORIES.map((category) => ({ kind, code, category }))),
    );
    const differ = cases.filter(
      ({ kind, code, category }) =>
        involvesPersons(unjudged({ kind, code, category })) !==
        parserHoldsNeutral(kind, code, category),
    );
    expect(differ).toEqual([]);
    expect(cases).toHaveLength(7 * 132 * 8);
    const held = cases.filter((item) => involvesPersons(unjudged(item))).length;
    expect(held).toBeGreaterThan(cases.length / 3);
    expect(held).toBeLessThan(cases.length);
  });

  it("are written once: no other file of the API's signal code lists a neutral code or a HIM category", () => {
    const here = new URL("./", import.meta.url);
    const lists =
      /\[\s*2,\s*3,\s*5,\s*6,\s*7,\s*8\b|POLIZEIEINSATZ|MEDIZINISCHER_NOTFALL|BAUARBEITEN/;
    const offending = readdirSync(here)
      .filter((name) => name.endsWith(".ts") && !name.includes(".test"))
      .filter((name) => lists.test(readFileSync(new URL(name, here), "utf8")));
    expect(offending).toEqual([]);
  });
});

describe("rule 1 in the serialiser alone, when the query judged nothing", () => {
  const NEUTRAL_ONLY = {
    neutral: true,
    causeCode: NEUTRAL_CAUSE_CODE,
    eva: 9900001,
    train: { category: "XX", number: "991234", line: null },
    scheduledAt: "2030-01-01T11:02:00.000Z",
    sourceId: "db-iris",
  };

  it.each(NEUTRAL_IRIS_CODES)(
    "serves a row that still carries the neutral code %i as the class alone",
    (code) => {
      for (const kind of ["delay_cause", "quality", "him", "free"]) {
        const served = serialiseNotices([unjudged({ kind, code })]);
        expect(served, kind).toEqual([NEUTRAL_ONLY]);
        expect(SignalNotice.parse(served[0])).toEqual(NEUTRAL_ONLY);
        expect(JSON.stringify(served)).not.toMatch(/invented-message-17|sourceCode|10:4|11:58/);
      }
    },
  );

  it("serves a delay or quality code the map does not hold, and a HIM category outside the harmless ones, as the class alone", () => {
    for (const row of [
      unjudged({ kind: "delay_cause", code: 150 }),
      unjudged({ kind: "quality", code: 100 }),
      unjudged({ kind: "him", category: "ERFUNDENE_KATEGORIE" }),
      unjudged({ kind: "him", category: "POLIZEIEINSATZ" }),
      unjudged({ kind: "delay_cause", code: 43, category: "MEDIZINISCHER_NOTFALL" }),
    ]) {
      expect(serialiseNotices([row])).toEqual([NEUTRAL_ONLY]);
    }
  });

  it("leaves a cause that involves no person whole", () => {
    const [served] = serialiseNotices([
      unjudged({ code: 43, cause_code: "operational.preceding_train" }),
    ]);
    expect(served).toMatchObject({ neutral: false, sourceCode: 43, kind: "delay_cause" });
    const [works] = serialiseNotices([
      unjudged({ kind: "him", category: "BAUARBEITEN", cause_code: "construction" }),
    ]);
    expect(works).toMatchObject({ neutral: false, category: "BAUARBEITEN" });
  });
});
