import { describe, expect, it } from "vitest";
import { LAYER_CONFIDENCE, VehicleResolution } from "./vehicle-identity.ts";
import {
  carriedConfidence,
  type FleetRuleRow,
  fleetRuleOf,
  lineKey,
  resolveIdentity,
  type SeriesFacts,
  type TrainKey,
} from "./vehicle-resolver.ts";

const SERIES = new Map<string, SeriesFacts>(
  [
    { seriesId: "db-412", name: "ICE 4", br: "412", unitLengthMetres: 346 },
    { seriesId: "db-401", name: "ICE 1", unitLengthMetres: null },
    { seriesId: "db-402", name: "ICE 2", unitLengthMetres: 205.4 },
    { seriesId: "db-422", name: "DB Class 422", br: "422", unitLengthMetres: 69.1 },
    { seriesId: "db-481", name: "DB Class 481", unitLengthMetres: null },
  ].map((row) => [row.seriesId, row]),
);

function rule(
  overrides: Partial<FleetRuleRow> & Pick<FleetRuleRow, "ruleId" | "scope">,
): FleetRuleRow {
  return {
    operatorId: null,
    categoryCode: null,
    lineKeys: [],
    seriesIds: [],
    modelId: null,
    modelName: null,
    units: null,
    fleetCount: null,
    fleetTotal: null,
    validFrom: "2025-12-14",
    validTo: "2026-12-12",
    sourceId: "wikipedia-de-ice-linien",
    ...overrides,
  };
}

const RULES: FleetRuleRow[] = [
  rule({
    ruleId: "ice-line-12",
    scope: "line",
    operatorId: "db-fernverkehr-ag",
    categoryCode: "hsr",
    lineKeys: ["12"],
    seriesIds: ["db-412"],
  }),
  rule({
    ruleId: "ice-line-10",
    scope: "line",
    operatorId: "db-fernverkehr-ag",
    categoryCode: "hsr",
    lineKeys: ["10"],
    seriesIds: ["db-402", "db-412"],
  }),
  rule({
    ruleId: "ice-line-3",
    scope: "line",
    operatorId: "db-fernverkehr-ag",
    categoryCode: "hsr",
    lineKeys: ["3"],
    seriesIds: ["db-401", "db-402"],
  }),
  rule({
    ruleId: "nrw-s1",
    scope: "line",
    operatorId: "db-regio-ag-nrw",
    categoryCode: "sbahn",
    lineKeys: ["S1"],
    seriesIds: ["db-422"],
    units: 2,
    sourceId: "wikipedia-de-s-bahn-rhein-ruhr",
  }),
  rule({
    ruleId: "operator-db-fernverkehr-hsr",
    scope: "operator",
    operatorId: "db-fernverkehr-ag",
    categoryCode: "hsr",
    seriesIds: ["db-412"],
    fleetCount: 137,
    fleetTotal: 408,
    sourceId: "wikipedia-de-intercity-express-fleet",
  }),
  rule({
    ruleId: "operator-s-bahn-berlin",
    scope: "operator",
    operatorId: "s-bahn-berlin-gmbh",
    seriesIds: ["db-481"],
    fleetCount: 500,
    fleetTotal: 756,
    sourceId: "wikipedia-de-s-bahn-berlin",
  }),
  rule({
    ruleId: "generic-hsr",
    scope: "category",
    categoryCode: "hsr",
    modelId: "generic-hsr",
    modelName: "Generic high speed train",
    validFrom: null,
    validTo: null,
    sourceId: "gerlines",
  }),
  rule({
    ruleId: "generic-sbahn",
    scope: "category",
    categoryCode: "sbahn",
    modelId: "generic-sbahn",
    modelName: "Generic S-Bahn",
    validFrom: null,
    validTo: null,
    sourceId: "gerlines",
  }),
];

const ICE: TrainKey = {
  serviceDate: "2026-11-07",
  operatorId: "db-fernverkehr-ag",
  category: "hsr",
  line: "12",
  trainNumber: "379",
};

function resolve(key: Partial<TrainKey>, extra: object = {}) {
  const result = resolveIdentity({ ...ICE, ...key }, { rules: RULES, series: SERIES, ...extra });
  if (result) VehicleResolution.parse(result);
  return result;
}

describe("resolveIdentity", () => {
  it("answers a line with one series at layer L2 with the cited source", () => {
    expect(resolve({})).toMatchObject({
      seriesId: "db-412",
      seriesName: "ICE 4",
      layer: "L2",
      confidence: 0.8,
      source: "wikipedia-de-ice-linien",
      ruleId: "ice-line-12",
      alternatives: [],
    });
  });

  it("carries the series' Baureihe number, or null where the catalogue has none", () => {
    expect(resolve({})).toMatchObject({ seriesId: "db-412", br: "412" });
    expect(
      resolve({ operatorId: "s-bahn-berlin-gmbh", category: "sbahn", line: "S7" }),
    ).toMatchObject({ seriesId: "db-481", br: null });
    expect(resolve({ operatorId: "some-operator", line: "12" })).toMatchObject({ br: null });
  });

  it("takes the operator's dominant series when a line allows several and it is among them", () => {
    expect(resolve({ line: "10" })).toMatchObject({
      seriesId: "db-412",
      layer: "L2",
      confidence: 0.5,
      alternatives: ["db-402"],
    });
  });

  it("takes the first listed series at a lower confidence when the dominant one is not allowed", () => {
    expect(resolve({ line: "3" })).toMatchObject({
      seriesId: "db-401",
      layer: "L2",
      confidence: 0.45,
      alternatives: ["db-402"],
    });
  });

  it("keeps a line rule below the operator's confidence when it excludes the operator's series", () => {
    const line47 = rule({
      ruleId: "ice-line-47",
      scope: "line",
      operatorId: "db-fernverkehr-ag",
      categoryCode: "hsr",
      lineKeys: ["47"],
      seriesIds: ["db-401", "db-402", "db-422"],
    });
    const operator = resolve({ line: "99" });
    const result = resolve({ line: "47" }, { rules: [...RULES, line47] });
    expect(result).toMatchObject({
      seriesId: "db-401",
      layer: "L2",
      confidence: 0.3,
      alternatives: ["db-402", "db-422"],
    });
    expect(operator?.confidence).toBeGreaterThan(result?.confidence ?? 1);
    expect(line47.seriesIds).not.toContain(operator?.seriesId);
  });

  it("never answers a line below the operator's confidence with a series the operator rule names", () => {
    for (const line of ["10", "12"]) {
      const result = resolve({ line });
      expect(result?.layer).toBe("L2");
      expect(result?.confidence).toBeGreaterThanOrEqual(resolve({ line: "99" })?.confidence ?? 1);
    }
  });

  it("derives the length from the units a rule states and compares lines without case or spaces", () => {
    const result = resolve({ operatorId: "db-regio-ag-nrw", category: "sbahn", line: "s 1" });
    expect(result).toMatchObject({
      seriesId: "db-422",
      units: 2,
      lengthMetres: 138.2,
      layer: "L2",
    });
  });

  it("falls to the operator's dominant series at L3 for an unknown line", () => {
    expect(resolve({ line: "99" })).toMatchObject({
      seriesId: "db-412",
      layer: "L3",
      confidence: 0.37,
      units: null,
      lengthMetres: null,
    });
    expect(
      resolve({ operatorId: "s-bahn-berlin-gmbh", category: "sbahn", line: "S7" }),
    ).toMatchObject({ seriesId: "db-481", layer: "L3", confidence: 0.43 });
  });

  it("falls to the generic model of the category at L4", () => {
    expect(resolve({ operatorId: "some-operator", line: "12" })).toMatchObject({
      seriesId: "generic-hsr",
      seriesName: "Generic high speed train",
      layer: "L4",
      confidence: 0.1,
      source: "gerlines",
    });
  });

  it("ignores a rule before it starts", () => {
    expect(resolve({ serviceDate: "2025-12-13" })).toMatchObject({ layer: "L4" });
    expect(resolve({ serviceDate: "2025-12-14" })).toMatchObject({ layer: "L2", confidence: 0.8 });
  });

  it("answers as before on the day before and on the end date of a rule", () => {
    for (const serviceDate of ["2026-12-11", "2026-12-12"]) {
      const result = resolve({ serviceDate });
      expect(result).toMatchObject({ layer: "L2", confidence: 0.8, ruleId: "ice-line-12" });
      expect(result).not.toHaveProperty("ruleEnded");
      expect(resolve({ serviceDate, line: "99" })).toMatchObject({ layer: "L3", confidence: 0.37 });
    }
  });

  it("carries a line rule past its end date at a lower certainty, marked with its end date", () => {
    for (const serviceDate of ["2026-12-13", "2027-06-01"]) {
      expect(resolve({ serviceDate })).toMatchObject({
        seriesId: "db-412",
        layer: "L2",
        confidence: 0.7,
        ruleId: "ice-line-12",
        ruleEnded: "2026-12-12",
      });
    }
    expect(resolve({ serviceDate: "2026-12-13", line: "10" })).toMatchObject({
      seriesId: "db-412",
      confidence: 0.4,
      ruleEnded: "2026-12-12",
    });
  });

  it("carries an operator rule past its end date below its in-force certainty, above the generic model", () => {
    const carried = resolve({ serviceDate: "2026-12-13", line: "99" });
    expect(carried).toMatchObject({
      seriesId: "db-412",
      layer: "L3",
      confidence: 0.27,
      ruleEnded: "2026-12-12",
    });
    expect(carried?.confidence).toBeGreaterThan(
      resolve({ operatorId: "x", line: "1" })?.confidence ?? 1,
    );
  });

  it("never shows a carried rule as confirmed: at most likely", () => {
    const strongest = rule({
      ruleId: "strong",
      scope: "line",
      operatorId: "db-fernverkehr-ag",
      categoryCode: "hsr",
      lineKeys: ["77"],
      seriesIds: ["db-402"],
    });
    const result = resolve(
      { serviceDate: "2026-12-13", line: "77" },
      { rules: [...RULES, strongest] },
    );
    expect(result?.confidence).toBeGreaterThanOrEqual(0.6);
    expect(result?.confidence).toBeLessThan(0.8);
  });

  it("caps a carried certainty below the confirmed threshold, whatever the layer gave", () => {
    const { max } = LAYER_CONFIDENCE.carriedOver;
    expect(max).toBeLessThan(0.9);
    expect(carriedConfidence(0.97)).toBe(max);
    expect(carriedConfidence(1)).toBe(max);
    expect(carriedConfidence(0.92)).toBe(0.82);
    expect(carriedConfidence(0.8)).toBe(0.7);
    expect(carriedConfidence(0.37)).toBe(0.27);
    expect(carriedConfidence(0.05)).toBe(0);
  });

  it("keeps a carried rule until a successor starts, also after a gap", () => {
    const later = rule({
      ruleId: "ice-line-12-from-march",
      scope: "line",
      operatorId: "db-fernverkehr-ag",
      categoryCode: "hsr",
      lineKeys: ["12"],
      seriesIds: ["db-402"],
      validFrom: "2027-03-01",
      validTo: "2027-12-11",
    });
    const rules = [...RULES, later];
    expect(resolve({ serviceDate: "2027-02-28" }, { rules })).toMatchObject({
      ruleId: "ice-line-12",
      seriesId: "db-412",
      confidence: 0.7,
      ruleEnded: "2026-12-12",
    });
    const replaced = resolve({ serviceDate: "2027-03-01" }, { rules });
    expect(replaced).toMatchObject({
      ruleId: "ice-line-12-from-march",
      seriesId: "db-402",
      confidence: 0.8,
    });
    expect(replaced).not.toHaveProperty("ruleEnded");
  });

  it("prefers an operator rule in force over a carried one for the train's category", () => {
    const anyCategory = rule({
      ruleId: "operator-db-fernverkehr-2027",
      scope: "operator",
      operatorId: "db-fernverkehr-ag",
      seriesIds: ["db-402"],
      fleetCount: 200,
      fleetTotal: 400,
      validFrom: "2026-12-13",
      validTo: "2027-12-11",
      sourceId: "wikipedia-de-intercity-express-fleet",
    });
    const rules = [...RULES, anyCategory];
    expect(resolve({ serviceDate: "2026-12-12", line: "99" }, { rules })).toMatchObject({
      ruleId: "operator-db-fernverkehr-hsr",
    });
    const result = resolve({ serviceDate: "2026-12-13", line: "99" }, { rules });
    expect(result).toMatchObject({
      ruleId: "operator-db-fernverkehr-2027",
      seriesId: "db-402",
      layer: "L3",
      confidence: 0.4,
    });
    expect(result).not.toHaveProperty("ruleEnded");
  });

  it("marks a line answer as carried when it takes its series from a carried operator rule", () => {
    const line10 = rule({
      ruleId: "ice-line-10-2027",
      scope: "line",
      operatorId: "db-fernverkehr-ag",
      categoryCode: "hsr",
      lineKeys: ["10"],
      seriesIds: ["db-402", "db-412"],
      validFrom: "2026-12-13",
      validTo: "2027-12-11",
    });
    const rules = [...RULES.filter((r) => r.ruleId !== "ice-line-10"), line10];
    const result = resolve({ serviceDate: "2026-12-13", line: "10" }, { rules });
    expect(result).toMatchObject({
      ruleId: "ice-line-10-2027",
      seriesId: "db-412",
      confidence: 0.4,
      ruleEnded: "2026-12-12",
    });
    const renewed = rule({
      ruleId: "operator-db-fernverkehr-hsr-2027",
      scope: "operator",
      operatorId: "db-fernverkehr-ag",
      categoryCode: "hsr",
      seriesIds: ["db-412"],
      fleetCount: 204,
      fleetTotal: 408,
      validFrom: "2026-12-13",
      validTo: "2027-12-11",
      sourceId: "wikipedia-de-intercity-express-fleet",
    });
    const fresh = resolve(
      { serviceDate: "2026-12-13", line: "10" },
      { rules: [...rules, renewed] },
    );
    expect(fresh).toMatchObject({ seriesId: "db-412", confidence: 0.5 });
    expect(fresh).not.toHaveProperty("ruleEnded");
    const line3 = rule({
      ruleId: "ice-line-3-2027",
      scope: "line",
      operatorId: "db-fernverkehr-ag",
      categoryCode: "hsr",
      lineKeys: ["3"],
      seriesIds: ["db-401", "db-402"],
      validFrom: "2026-12-13",
      validTo: "2027-12-11",
    });
    const unrelated = resolve(
      { serviceDate: "2026-12-13", line: "3" },
      { rules: [...rules, line3] },
    );
    expect(unrelated).toMatchObject({
      ruleId: "ice-line-3-2027",
      seriesId: "db-401",
      confidence: 0.45,
    });
    expect(unrelated).not.toHaveProperty("ruleEnded");
  });

  it("lets a rule of the new year for the same line replace the carried one", () => {
    const next = rule({
      ruleId: "ice-line-12-2027",
      scope: "line",
      operatorId: "db-fernverkehr-ag",
      categoryCode: "hsr",
      lineKeys: ["12"],
      seriesIds: ["db-402"],
      validFrom: "2026-12-13",
      validTo: "2027-12-11",
    });
    const rules = [...RULES, next];
    expect(resolve({ serviceDate: "2026-12-12" }, { rules })).toMatchObject({
      seriesId: "db-412",
      ruleId: "ice-line-12",
      confidence: 0.8,
    });
    const after = resolve({ serviceDate: "2026-12-13" }, { rules });
    expect(after).toMatchObject({
      seriesId: "db-402",
      ruleId: "ice-line-12-2027",
      confidence: 0.8,
    });
    expect(after).not.toHaveProperty("ruleEnded");
    expect(resolve({ serviceDate: "2026-12-13", line: "3" }, { rules })).toMatchObject({
      ruleId: "ice-line-3",
      ruleEnded: "2026-12-12",
    });
  });

  it("keeps the newest of several ended rules for one line", () => {
    const older = rule({
      ruleId: "ice-line-12-2025",
      scope: "line",
      operatorId: "db-fernverkehr-ag",
      categoryCode: "hsr",
      lineKeys: ["12"],
      seriesIds: ["db-401"],
      validFrom: "2024-12-15",
      validTo: "2025-12-13",
    });
    expect(resolve({ serviceDate: "2027-01-12" }, { rules: [older, ...RULES] })).toMatchObject({
      ruleId: "ice-line-12",
      ruleEnded: "2026-12-12",
    });
  });

  it("lets a new operator rule replace the carried operator rule", () => {
    const next = rule({
      ruleId: "operator-db-fernverkehr-hsr-2027",
      scope: "operator",
      operatorId: "db-fernverkehr-ag",
      categoryCode: "hsr",
      seriesIds: ["db-412"],
      fleetCount: 204,
      fleetTotal: 408,
      validFrom: "2026-12-13",
      validTo: "2027-12-11",
      sourceId: "wikipedia-de-intercity-express-fleet",
    });
    const result = resolve({ serviceDate: "2026-12-13", line: "99" }, { rules: [...RULES, next] });
    expect(result).toMatchObject({ ruleId: "operator-db-fernverkehr-hsr-2027", confidence: 0.4 });
    expect(result).not.toHaveProperty("ruleEnded");
  });

  it("never lets a rule that has not started replace one", () => {
    const later = rule({
      ruleId: "ice-line-12-2028",
      scope: "line",
      operatorId: "db-fernverkehr-ag",
      categoryCode: "hsr",
      lineKeys: ["12"],
      seriesIds: ["db-402"],
      validFrom: "2027-12-12",
      validTo: "2028-12-09",
    });
    expect(resolve({ serviceDate: "2027-01-12" }, { rules: [...RULES, later] })).toMatchObject({
      ruleId: "ice-line-12",
      ruleEnded: "2026-12-12",
    });
  });

  it("carries route-limited line rules by train number until a new rule with a shared number replaces them", () => {
    const shared = (
      ruleId: string,
      seriesId: string,
      trainNumbers: string[],
      validFrom = "2025-12-14",
      validTo = "2026-12-12",
    ) =>
      rule({
        ruleId,
        scope: "line",
        operatorId: "db-regio-ag-nrw",
        categoryCode: "rfast",
        lineKeys: ["RE11"],
        seriesIds: [seriesId],
        trainNumbers,
        validFrom,
        validTo,
        sourceId: "wikipedia-de-spnv-st",
      });
    const old = [
      shared("st-re11", "db-422", ["80514", "80519"]),
      shared("th-re11", "db-402", ["16610"]),
    ];
    const at = (rules: FleetRuleRow[], serviceDate: string, trainNumber: string) =>
      resolveIdentity(
        {
          ...ICE,
          serviceDate,
          operatorId: "db-regio-ag-nrw",
          category: "rfast",
          line: "RE 11",
          trainNumber,
        },
        { rules, series: SERIES },
      );
    expect(at(old, "2026-12-12", "80519")).toMatchObject({ ruleId: "st-re11", confidence: 0.8 });
    expect(at(old, "2026-12-13", "80519")).toMatchObject({
      ruleId: "st-re11",
      confidence: 0.7,
      ruleEnded: "2026-12-12",
    });
    expect(at(old, "2026-12-13", "16610")).toMatchObject({
      ruleId: "th-re11",
      ruleEnded: "2026-12-12",
    });
    expect(at(old, "2026-12-13", "99999")).toBeNull();
    const renewed = [
      ...old,
      shared("th-re11-2027", "db-412", ["16610", "16612"], "2026-12-13", "2027-12-11"),
    ];
    expect(at(renewed, "2026-12-13", "16610")).toMatchObject({
      ruleId: "th-re11-2027",
      confidence: 0.8,
    });
    expect(at(renewed, "2026-12-13", "80519")).toMatchObject({
      ruleId: "st-re11",
      ruleEnded: "2026-12-12",
    });
    const wholeLine = [
      ...old,
      rule({
        ruleId: "re11-2027",
        scope: "line",
        operatorId: "db-regio-ag-nrw",
        categoryCode: "rfast",
        lineKeys: ["RE11"],
        seriesIds: ["db-412"],
        validFrom: "2026-12-13",
        validTo: "2027-12-11",
      }),
    ];
    expect(at(wholeLine, "2026-12-13", "80519")).toMatchObject({ ruleId: "re11-2027" });
    expect(at(wholeLine, "2026-12-13", "80519")).not.toHaveProperty("ruleEnded");
  });

  it("lets a new rule limited to train numbers replace an old rule for the whole line", () => {
    const limited = rule({
      ruleId: "ice-line-12-2027",
      scope: "line",
      operatorId: "db-fernverkehr-ag",
      categoryCode: "hsr",
      lineKeys: ["12"],
      trainNumbers: ["371"],
      seriesIds: ["db-402"],
      validFrom: "2026-12-13",
      validTo: "2027-12-11",
    });
    const rules = [...RULES, limited];
    expect(resolve({ serviceDate: "2026-12-13", trainNumber: "371" }, { rules })).toMatchObject({
      ruleId: "ice-line-12-2027",
    });
    expect(resolve({ serviceDate: "2026-12-13", trainNumber: "379" }, { rules })).toMatchObject({
      layer: "L3",
      ruleId: "operator-db-fernverkehr-hsr",
    });
  });

  it("keeps a line rule of another category out (ICE line 20 is not IC line 20)", () => {
    expect(resolve({ category: "ld", line: "12" })).toBeNull();
  });

  it("prefers the exact formation (L0), then a strict majority of at least two (L1)", () => {
    const exact = {
      seriesId: "db-412",
      units: 2,
      cars: 14,
      lengthMetres: 401.5,
      sourceId: "bahn-vehicle-sequence",
    };
    expect(resolve({ line: "3" }, { exact })).toMatchObject({
      layer: "L0",
      confidence: 0.97,
      units: 2,
      cars: 14,
      lengthMetres: 401.5,
    });
    const majority = {
      seriesId: "db-402",
      units: 1,
      count: 4,
      total: 5,
      sourceId: "bahn-vehicle-sequence",
    };
    expect(resolve({}, { majority })).toMatchObject({
      seriesId: "db-402",
      layer: "L1",
      confidence: 0.74,
      units: 1,
      lengthMetres: 205.4,
    });
    expect(resolve({}, { majority: { ...majority, count: 1, total: 1 } })).toMatchObject({
      layer: "L2",
    });
    expect(resolve({}, { majority: { ...majority, count: 2, total: 4 } })).toMatchObject({
      layer: "L2",
    });
  });

  it("skips a layer whose series the catalogue does not know", () => {
    const exact = {
      seriesId: "db-999",
      units: 1,
      cars: 1,
      lengthMetres: null,
      sourceId: "bahn-vehicle-sequence",
    };
    expect(resolve({}, { exact })).toMatchObject({ layer: "L2" });
  });

  it("answers a line key that names two lines by the train numbers each line rule holds", () => {
    const shared = (ruleId: string, seriesId: string, trainNumbers: string[]) =>
      rule({
        ruleId,
        scope: "line",
        operatorId: "db-regio-ag-nrw",
        categoryCode: "rfast",
        lineKeys: ["RE11"],
        seriesIds: [seriesId],
        trainNumbers,
        sourceId: "wikipedia-de-spnv-st",
      });
    const rules = [
      shared("st-re11", "db-422", ["80514", "80519"]),
      shared("th-re11", "db-402", ["16610"]),
      RULES.find((r) => r.ruleId === "generic-sbahn") as FleetRuleRow,
    ];
    const at = (trainNumber: string | null) =>
      resolveIdentity(
        { ...ICE, operatorId: "db-regio-ag-nrw", category: "rfast", line: "RE 11", trainNumber },
        { rules, series: SERIES },
      );
    expect(at("80519")).toMatchObject({ seriesId: "db-422", layer: "L2", ruleId: "st-re11" });
    expect(at("16610")).toMatchObject({ seriesId: "db-402", ruleId: "th-re11" });
    expect(at("99999")).toBeNull();
    expect(at(null)).toBeNull();
    const withOperator = [
      ...rules,
      rule({
        ruleId: "operator-nrw-rfast",
        scope: "operator",
        operatorId: "db-regio-ag-nrw",
        categoryCode: "rfast",
        seriesIds: ["db-412"],
        fleetCount: 10,
        fleetTotal: 20,
        sourceId: "wikipedia-de-spnv-st",
      }),
    ];
    const fallback = resolveIdentity(
      {
        ...ICE,
        operatorId: "db-regio-ag-nrw",
        category: "rfast",
        line: "RE11",
        trainNumber: "99999",
      },
      { rules: withOperator, series: SERIES },
    );
    expect(fallback).toMatchObject({
      seriesId: "db-412",
      layer: "L3",
      ruleId: "operator-nrw-rfast",
    });
  });

  it("reads a fleet rule row without train numbers as a rule for every train of its line", () => {
    const row = {
      rule_id: "nrw-s1",
      scope: "line" as const,
      operator_id: "db-regio-ag-nrw",
      category_code: "sbahn",
      line_keys: ["S1"],
      series_ids: ["db-422"],
      model_id: null,
      model_name: null,
      units: 2,
      fleet_count: null,
      fleet_total: null,
      valid_from: "2025-12-14",
      valid_to: "2026-12-12",
      source_id: "wikipedia-de-s-bahn-rhein-ruhr",
    };
    expect(fleetRuleOf(row).trainNumbers).toEqual([]);
    expect(fleetRuleOf({ ...row, train_numbers: ["1", "2"] }).trainNumbers).toEqual(["1", "2"]);
  });

  it("normalises line keys like the catalogue loader", () => {
    expect(lineKey(" re 10a ")).toBe("RE10A");
  });
});
