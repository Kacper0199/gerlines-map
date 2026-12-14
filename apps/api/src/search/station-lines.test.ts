import { describe, expect, it } from "vitest";
import {
  type StationLineRow,
  type StationRow,
  stationLinesOf,
  stationRecordsOf,
} from "./timetable-source.ts";

/**
 * The distinct line, product, product source and category of the trips that call at four stations on Tuesday
 * 2026-10-27, read from the DELFI GTFS of 2026-10-19 (CC BY 4.0) with the products of that load, from DELFI's own
 * route names and numbers and from the gtfs.de long-distance timetable of 2026-10-25 (CC BY 4.0). A dash is a trip
 * without a product. At Bremen Hbf DELFI files line 56 twice: as route IC56 for the trips of DB's codesharing
 * operator and as route 56, whose product IC comes from gtfs.de.
 */
const REAL = {
  "Bremen Hbf": `
    26 ICE gtfsde-static-fv hsr
    33 ICE gtfsde-static-fv hsr
    42 ICE gtfsde-static-fv hsr
    43 ICE delfi-gtfs hsr
    43 ICE gtfsde-static-fv hsr
    56 IC gtfsde-static-fv ld
    IC56 IC delfi-gtfs ld
    20N IC delfi-gtfs night
    20N NJ delfi-gtfs night
    RB37 RB delfi-gtfs reg
    RB41 RB delfi-gtfs reg
    RB58 RB delfi-gtfs reg
    RE1 RE delfi-gtfs rfast
    RE4 RE delfi-gtfs rfast
    RE8 RE delfi-gtfs rfast
    RE9 RE delfi-gtfs rfast
    RS1 RS delfi-gtfs sbahn
    RS2 RS delfi-gtfs sbahn
    RS3 RS delfi-gtfs sbahn
    RS30 RS delfi-gtfs sbahn
    RS4 RS delfi-gtfs sbahn`,
  "Frankfurt (Main) Hbf": `
    1 ICE gtfsde-static-fv hsr
    11 ICE gtfsde-static-fv hsr
    12 ICE delfi-gtfs hsr
    12 ICE gtfsde-static-fv hsr
    20 ICE gtfsde-static-fv hsr
    22 ICE gtfsde-static-fv hsr
    24 ICE gtfsde-static-fv hsr
    26 ICE gtfsde-static-fv hsr
    41 ICE gtfsde-static-fv hsr
    42 ICE gtfsde-static-fv hsr
    45 ICE gtfsde-static-fv hsr
    50 ICE gtfsde-static-fv hsr
    78 ICE delfi-gtfs hsr
    79 ICE gtfsde-static-fv hsr
    82 ICE gtfsde-static-fv hsr
    55 IC gtfsde-static-fv ld
    43N IC delfi-gtfs night
    43N NJ delfi-gtfs night
    RB10 RB delfi-gtfs reg
    RB12 RB delfi-gtfs reg
    RB15 RB delfi-gtfs reg
    RB22 RB delfi-gtfs reg
    RB31 RB delfi-gtfs reg
    RB33 RB delfi-gtfs reg
    RB34 RB delfi-gtfs reg
    RB37 RB delfi-gtfs reg
    RB40 RB delfi-gtfs reg
    RB41 RB delfi-gtfs reg
    RB47 RB delfi-gtfs reg
    RB48 RB delfi-gtfs reg
    RB51 RB delfi-gtfs reg
    RB58 RB delfi-gtfs reg
    RB61 RB delfi-gtfs reg
    RB67 RB delfi-gtfs reg
    RB68 RB delfi-gtfs reg
    RB82 RB delfi-gtfs reg
    RE13 RE delfi-gtfs rfast
    RE14 RE delfi-gtfs rfast
    RE2 RE delfi-gtfs rfast
    RE20 RE delfi-gtfs rfast
    RE3 RE delfi-gtfs rfast
    RE30 RE delfi-gtfs rfast
    RE4 RE delfi-gtfs rfast
    RE5 RE delfi-gtfs rfast
    RE50 RE delfi-gtfs rfast
    RE54 RE delfi-gtfs rfast
    RE55 RE delfi-gtfs rfast
    RE60 RE delfi-gtfs rfast
    RE85 RE delfi-gtfs rfast
    RE98 RE delfi-gtfs rfast
    RE99 RE delfi-gtfs rfast
    S1 S delfi-gtfs sbahn`,
  "Berlin Hbf": `
    10 ICE gtfsde-static-fv hsr
    11 ICE gtfsde-static-fv hsr
    12 ICE delfi-gtfs hsr
    12 ICE gtfsde-static-fv hsr
    15 ICE gtfsde-static-fv hsr
    18 ICE gtfsde-static-fv hsr
    19 ICE gtfsde-static-fv hsr
    28 ICE gtfsde-static-fv hsr
    29 ICE gtfsde-static-fv hsr
    6 ICE gtfsde-static-fv hsr
    77 ICE delfi-gtfs hsr
    91 ICE delfi-gtfs hsr
    91 ICE gtfsde-static-fv hsr
    17 IC gtfsde-static-fv ld
    27 - - ld
    27 ICE gtfsde-static-fv ld
    27 RJ delfi-gtfs ld
    12N IC delfi-gtfs night
    12N NJ delfi-gtfs night
    27N EN delfi-gtfs night
    27N NJ delfi-gtfs night
    RB10 RB delfi-gtfs reg
    FEX FEX delfi-gtfs rfast
    RE20 RE delfi-gtfs rfast
    RE3 RE delfi-gtfs rfast
    RE4 RE delfi-gtfs rfast
    RE5 RE delfi-gtfs rfast
    RE8 RE delfi-gtfs rfast
    S15 S delfi-gtfs sbahn
    S3 S delfi-gtfs sbahn
    S5 S delfi-gtfs sbahn
    S7 S delfi-gtfs sbahn
    S9 S delfi-gtfs sbahn`,
  "München Hbf": `
    11 ICE gtfsde-static-fv hsr
    18 ICE gtfsde-static-fv hsr
    24 ICE delfi-gtfs hsr
    25 ICE gtfsde-static-fv hsr
    28 ICE gtfsde-static-fv hsr
    29 ICE gtfsde-static-fv hsr
    41 ICE gtfsde-static-fv hsr
    42 ICE gtfsde-static-fv hsr
    47 ICE delfi-gtfs hsr
    47 ICE gtfsde-static-fv hsr
    60 ICE gtfsde-static-fv hsr
    62 ICE delfi-gtfs hsr
    62 ICE gtfsde-static-fv hsr
    62 RJ delfi-gtfs hsr
    83 ICE gtfsde-static-fv hsr
    90 ICE delfi-gtfs hsr
    90 ICE gtfsde-static-fv hsr
    91 ICE delfi-gtfs hsr
    62 EC delfi-gtfs ld
    88 EC delfi-gtfs ld
    89 - - ld
    89 RJ delfi-gtfs ld
    90 EC delfi-gtfs ld
    90 RJX delfi-gtfs ld
    DRF - - ld
    27N - - night
    27N EN delfi-gtfs night
    27N IC delfi-gtfs night
    62N NJ delfi-gtfs night
    91N - - night
    91N NJ delfi-gtfs night
    RB16 RB delfi-gtfs reg
    RB33 RB delfi-gtfs reg
    RB48 RB delfi-gtfs reg
    RB54 RB delfi-gtfs reg
    RB55 RB delfi-gtfs reg
    RB56 RB delfi-gtfs reg
    RB57 RB delfi-gtfs reg
    RB58 RB delfi-gtfs reg
    RB74 RB delfi-gtfs reg
    RB86 RB delfi-gtfs reg
    RB87 RB delfi-gtfs reg
    RB89 RB delfi-gtfs reg
    RE1 RE delfi-gtfs rfast
    RE2 RE delfi-gtfs rfast
    RE23 RE delfi-gtfs rfast
    RE25 RE delfi-gtfs rfast
    RE3 RE delfi-gtfs rfast
    RE4 RE delfi-gtfs rfast
    RE5 RE delfi-gtfs rfast
    RE70 RE delfi-gtfs rfast
    RE72 RE delfi-gtfs rfast
    RE80 RE delfi-gtfs rfast
    RE89 RE delfi-gtfs rfast
    RE9 RE delfi-gtfs rfast
    RE96 RE delfi-gtfs rfast
    S7 S delfi-gtfs sbahn`,
} as const;

function rowsOf(table: string): StationLineRow[] {
  return table
    .trim()
    .split("\n")
    .map((row) => {
      const [line = "", product = "-", source = "-", category = ""] = row.trim().split(" ");
      return {
        line,
        product: product === "-" ? null : product,
        source: source === "-" ? null : source,
        category,
      };
    });
}

describe("stationLinesOf over four stations of 2026-10-27", () => {
  it("gives Bremen's line 56 one chip, IC 56, whether DELFI names it IC56 or files it by number", () => {
    expect(stationLinesOf(rowsOf(REAL["Bremen Hbf"]))).toEqual({
      lines: [
        "ICE 26",
        "ICE 33",
        "ICE 42",
        "ICE 43",
        "IC 56",
        "20N",
        "RE1",
        "RE4",
        "RE8",
        "RE9",
        "RB37",
        "RB41",
        "RB58",
        "RS1",
        "RS2",
        "RS3",
        "RS4",
        "RS30",
      ],
      sources: ["delfi-gtfs", "gtfsde-static-fv"],
      omitted: 0,
    });
  });

  it("names Frankfurt's long-distance lines by product, in category order, before its regional lines", () => {
    expect(stationLinesOf(rowsOf(REAL["Frankfurt (Main) Hbf"]))).toEqual({
      lines: [
        "ICE 1",
        "ICE 11",
        "ICE 12",
        "ICE 20",
        "ICE 22",
        "ICE 24",
        "ICE 26",
        "ICE 41",
        "ICE 42",
        "ICE 45",
        "ICE 50",
        "ICE 78",
        "ICE 79",
        "ICE 82",
        "IC 55",
        "43N",
        "RE2",
        "RE3",
        "RE4",
        "RE5",
        "RE13",
        "RE14",
        "RE20",
        "RE30",
      ],
      sources: ["delfi-gtfs", "gtfsde-static-fv"],
      omitted: 26,
    });
  });

  it("gives Berlin's line 27 one chip per product and none for its trip without one", () => {
    expect(stationLinesOf(rowsOf(REAL["Berlin Hbf"])).lines).toEqual([
      "ICE 6",
      "ICE 10",
      "ICE 11",
      "ICE 12",
      "ICE 15",
      "ICE 18",
      "ICE 19",
      "ICE 28",
      "ICE 29",
      "ICE 77",
      "ICE 91",
      "IC 17",
      "ICE 27",
      "RJ 27",
      "12N",
      "27N",
      "RE3",
      "RE4",
      "RE5",
      "RE8",
      "RE20",
      "RB10",
      "S3",
      "S5",
    ]);
  });

  it("keeps 16 of München's 23 long-distance lines and gives the other places to its regional lines", () => {
    const { lines, omitted } = stationLinesOf(rowsOf(REAL["München Hbf"]));
    expect(lines).toEqual([
      "ICE 11",
      "ICE 18",
      "ICE 24",
      "ICE 25",
      "ICE 28",
      "ICE 29",
      "ICE 41",
      "ICE 42",
      "ICE 47",
      "ICE 60",
      "ICE 62",
      "ICE 83",
      "ICE 90",
      "ICE 91",
      "RJ 62",
      "EC 62",
      "RE1",
      "RE2",
      "RE3",
      "RE4",
      "RE5",
      "RE9",
      "RE23",
      "RE25",
    ]);
    expect(omitted).toBe(25);
  });

  it("keeps München's EuroCity and Railjet lines and drops a name of letters alone", () => {
    const rows = rowsOf(REAL["München Hbf"]).filter((row) => row.product !== "ICE");
    const { lines } = stationLinesOf(rows);
    expect(lines.slice(0, 9)).toEqual([
      "RJ 62",
      "EC 62",
      "EC 88",
      "EC 90",
      "RJ 89",
      "RJX 90",
      "27N",
      "62N",
      "91N",
    ]);
    expect(lines).not.toContain("DRF");
    expect(lines).not.toContain("89");
  });

  it("counts the lines the cap leaves out, so a client can say how many more there are", () => {
    const counted = Object.values(REAL).map((table) => {
      const { lines, omitted } = stationLinesOf(rowsOf(table));
      return { shown: lines.length, omitted };
    });
    expect(counted).toEqual([
      { shown: 18, omitted: 0 },
      { shown: 24, omitted: 26 },
      { shown: 24, omitted: 3 },
      { shown: 24, omitted: 25 },
    ]);
  });

  it.each(Object.entries(REAL))("never shows a bare number for %s", (_name, table) => {
    for (const line of stationLinesOf(rowsOf(table)).lines) expect(line).not.toMatch(/^\d+$/);
  });
});

describe("stationLinesOf", () => {
  const row = (
    line: string,
    category: string,
    product: string | null = null,
    source: string | null = null,
  ) => ({
    line,
    product,
    source,
    category,
  });

  it("keeps a line named with letters and a digit as written, whatever its product", () => {
    expect(stationLinesOf([row("S 41", "sbahn", "S", "delfi-gtfs"), row("RE1", "rfast")])).toEqual({
      lines: ["RE1", "S 41"],
      sources: [],
      omitted: 0,
    });
  });

  it("drops a regional line filed by a bare number, and a long-distance one without a product", () => {
    expect(stationLinesOf([row("7", "reg", "RB", "delfi-gtfs"), row("41", "hsr")]).lines).toEqual(
      [],
    );
  });

  it("names only the product sources of the chips it keeps", () => {
    const many = Array.from({ length: 24 }, (_, n) =>
      row(String(n + 1), "hsr", "ICE", "delfi-gtfs"),
    );
    expect(stationLinesOf([...many, row("99", "ld", "IC", "gtfsde-static-fv")])).toEqual({
      lines: many.map((line) => `ICE ${line.line}`),
      sources: ["delfi-gtfs"],
      omitted: 1,
    });
  });

  it("keeps 24 chips at most, 16 long-distance ones unless the other lines leave places empty", () => {
    const longDistance = (count: number) =>
      Array.from({ length: count }, (_, n) => row(String(n + 1), "hsr", "ICE", "delfi-gtfs"));
    const regional = (count: number) =>
      Array.from({ length: count }, (_, n) => row(`RB${n + 1}`, "reg"));
    const split = (rows: ReturnType<typeof row>[]) => {
      const { lines, omitted } = stationLinesOf(rows);
      return {
        longDistance: lines.filter((line) => line.startsWith("ICE")).length,
        others: lines.filter((line) => !line.startsWith("ICE")).length,
        omitted,
      };
    };
    expect(split([...longDistance(20), ...regional(20)])).toEqual({
      longDistance: 16,
      others: 8,
      omitted: 16,
    });
    expect(split([...longDistance(20), ...regional(3)])).toEqual({
      longDistance: 20,
      others: 3,
      omitted: 0,
    });
    expect(split([...longDistance(30), ...regional(3)])).toEqual({
      longDistance: 21,
      others: 3,
      omitted: 9,
    });
    expect(split([...longDistance(30), ...regional(8)])).toEqual({
      longDistance: 16,
      others: 8,
      omitted: 14,
    });
    expect(split([...longDistance(5), ...regional(30)])).toEqual({
      longDistance: 5,
      others: 19,
      omitted: 11,
    });
    expect(split(regional(24))).toEqual({ longDistance: 0, others: 24, omitted: 0 });
  });

  it("puts a line in the first of its categories and reads none from null", () => {
    expect(
      stationLinesOf([row("RE1", "reg"), row("RE1", "rfast"), row("RE2", "rfast")]).lines,
    ).toEqual(["RE1", "RE2"]);
    expect(stationLinesOf(null)).toEqual({ lines: [], sources: [], omitted: 0 });
  });

  it("gives one line written with and without a space one chip, in the order of its first category", () => {
    expect(
      stationLinesOf([
        row("IC56", "ld", "IC", "delfi-gtfs"),
        row("56", "ld", "IC", "gtfsde-static-fv"),
        row("S41", "sbahn"),
        row("S 41", "sbahn"),
        row("RE1", "rfast"),
      ]),
    ).toEqual({ lines: ["IC 56", "RE1", "S 41"], sources: ["gtfsde-static-fv"], omitted: 0 });
    expect(stationLinesOf([row("IC56", "ld", "IC", "delfi-gtfs")]).lines).toEqual(["IC56"]);
  });

  it("gives a long-distance line no chip where its trains only pass, without letting anyone on or off", () => {
    const passing = { served: false };
    expect(
      stationLinesOf([
        { ...row("82", "hsr", "ICE", "gtfsde-static-fv"), ...passing },
        { ...row("83", "hsr", "ICE", "gtfsde-static-fv"), ...passing },
        row("83", "hsr", "ICE", "delfi-gtfs"),
        { ...row("43N", "night", "NJ", "delfi-gtfs"), ...passing },
        { ...row("RS4", "sbahn", "RS", "delfi-gtfs"), ...passing },
      ]),
    ).toEqual({ lines: ["ICE 83", "RS4"], sources: ["delfi-gtfs"], omitted: 0 });
  });
});

describe("stationRecordsOf", () => {
  const station: StationRow = {
    stop_place_id: "30a23232-6791-5f12-b051-9eeb831b14e8",
    name: "Frankfurt (Main) Hbf",
    other_names: null,
    eva: 8000105,
    dhid: "de:06412:10",
    stop_id: "de:06412:10",
    lon: 8.663,
    lat: 50.107,
    trains: 882,
    lines: rowsOf(REAL["Frankfurt (Main) Hbf"]),
    in_newest_feed: true,
    stop_id_seen_ms: null,
    stop_id_is_row: false,
    stop_id_synthesised: false,
  };

  it("gives a station its chips and the sources of the products they name", () => {
    const [record] = stationRecordsOf([station]);
    expect(record?.lines.slice(0, 3)).toEqual(["ICE 1", "ICE 11", "ICE 12"]);
    expect(record?.lineSources).toEqual(["delfi-gtfs", "gtfsde-static-fv"]);
    expect(record?.linesOmitted).toBe(26);
  });

  it("gives a station whose chips name no product no product sources", () => {
    const [record] = stationRecordsOf([
      {
        ...station,
        lines: [{ line: "RE1", product: "RE", source: "delfi-gtfs", category: "rfast" }],
      },
    ]);
    expect(record?.lines).toEqual(["RE1"]);
    expect(record?.lineSources).toBeUndefined();
  });
});
