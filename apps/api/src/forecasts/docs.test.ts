import { readFileSync } from "node:fs";
import { WeatherDelayFile } from "@gerlines/schema/forecasts";
import { MODEL_REGISTRY, registryEntry } from "@gerlines/schema/model-registry-file";
import { describe, expect, it } from "vitest";

const read = (relative: string) => readFileSync(new URL(relative, import.meta.url), "utf8");
const weatherNote = read("../../../../docs/weather-delay.md");
const forecasting = read("../../../../docs/forecasting.md");
const assistant = read("../../../../docs/assistant.md");
const dataSources = read("../../../../docs/data-sources.md");
const fixture = WeatherDelayFile.parse(JSON.parse(read("../../test/fixtures/weather-delay.json")));

const flat = (text: string) => text.split(/\s+/).join(" ");
const quoted = (text: string) =>
  text
    .split(/\n[ \t]*\n/)
    .map((block) => block.trim())
    .filter((block) => block.startsWith(">"))
    .map((block) => flat(block.replace(/^> ?/gm, "")).trim());

function section(text: string, heading: string): string {
  const start = text.indexOf(`## ${heading}`);
  if (start < 0) throw new Error(`no section ${heading}`);
  const end = text.indexOf("\n## ", start + 1);
  return text.slice(start, end < 0 ? undefined : end);
}

const BINS: Record<string, string> = {
  "30 °C and above against 10 to 15 °C": "temperature.9",
  "5 to 14.9 mm of rain in the hour against a dry hour": "precipitation.3",
  "5 to 14 cm of snow against none": "snow.2",
};
const GROUPS: Record<string, string> = {
  "long-distance": "long_distance",
  regional: "regional",
  "S-Bahn": "sbahn",
};

function allowedRows() {
  return section(weatherNote, "Statements allowed on screen")
    .split("\n")
    .filter(
      (line) => line.startsWith("| ") && !line.startsWith("| Weather") && !line.startsWith("| ---"),
    )
    .map((line) =>
      line
        .split("|")
        .slice(1, -1)
        .map((cell) => cell.trim()),
    );
}

const NUMBER = /-?\d+(?:\.\d+)?(?:e-\d+)?/g;
const numbersIn = (cell: string) => (cell.match(NUMBER) ?? []).map(Number);

describe("the served weather fixture against docs/weather-delay.md", () => {
  it("holds the six rows of the table of statements allowed on screen, number for number", () => {
    const rows = allowedRows();
    expect(rows).toHaveLength(6);
    expect(fixture.statements).toHaveLength(6);
    for (const [bin, group, difference, blocks, paired, holm, counts, window, mark] of rows) {
      const id = `DE.${GROUPS[group ?? ""]}.${BINS[bin ?? ""]}`;
      const statement = fixture.statements.find((item) => item.id === id);
      expect(statement, id).toBeDefined();
      if (!statement) continue;
      expect(numbersIn(difference ?? "")).toEqual([
        statement.difference.estimate,
        statement.difference.low,
        statement.difference.high,
      ]);
      expect(numbersIn(blocks ?? "")).toEqual([statement.blocks.low, statement.blocks.high]);
      expect(numbersIn(paired ?? "")).toEqual([
        statement.paired.estimate,
        statement.paired.low,
        statement.paired.high,
        statement.paired.blockLow,
        statement.paired.blockHigh,
      ]);
      expect(Number(holm)).toBe(statement.holmP);
      expect(holm).toBe(statement.holmP.toExponential(1).replace(/e([+-])(\d)$/, "e$10$2"));
      expect(numbersIn(counts ?? "")).toEqual([
        statement.counts.days,
        statement.counts.effectiveDays,
        statement.counts.spells,
        statement.counts.effectiveEpisodes,
      ]);
      expect(window).toBe(
        `${statement.window?.firstDay} to ${statement.window?.lastDay}, ${statement.window?.days} days`,
      );
      expect(mark).toBe(statement.mark);
    }
  });

  it("holds each statement in the fixed sentence word for word as the note quotes it", () => {
    const quotes = quoted(section(weatherNote, "Statements allowed on screen"));
    expect(fixture.statements.map((statement) => statement.sentence).sort()).toEqual(quotes.sort());
  });

  it("holds the window, the rows and the stations of the note's data and second-year sections", () => {
    const data = flat(section(weatherNote, "Data"));
    const pooled = flat(section(weatherNote, "Second year"));
    const english = (value: number) => value.toLocaleString("en-US");
    expect(pooled).toContain(
      `service days ${fixture.window.firstDay} to ${fixture.window.lastDay} (${fixture.window.days} days), ${english(fixture.rows.planned)} planned arrivals, ${english(fixture.rows.observed)} observed, ${english(fixture.rows.cancelled)} cancelled`,
    );
    expect(data).toContain(
      `${fixture.stations.stations} stations with ${fixture.stations.evaNumbers} EVA numbers`,
    );
    expect(data).toContain(`the ${fixture.stations.perLand} busiest per Land`);
    expect(pooled).toContain(`left out: ${fixture.window.daysLeftOut.join(", ")}`);
  });

  it("lists every other bin of the primary set of 33 as not shown", () => {
    expect(flat(weatherNote)).toContain("33 bins with the outcome late by 6 minutes");
    expect(fixture.statements.length + fixture.notShown.primary.length).toBe(33);
  });
});

describe("the model registry against the method documents", () => {
  it("gives the weather statements the fixed sentence and the label of the note", () => {
    const entry = registryEntry("weather-delay", 2);
    expect(quoted(weatherNote.slice(0, weatherNote.indexOf("## Question")))).toContain(
      entry?.sentence,
    );
    expect(entry?.labels?.en).toBe(fixture.label);
    expect(flat(assistant)).toContain(`German "${entry?.labels?.de}"`);
    expect(flat(assistant)).toContain(`Polish "${entry?.labels?.pl}"`);
    expect(fixture.statements.every((s) => s.sentence.endsWith(` ${entry?.labels?.en}`))).toBe(
      true,
    );
  });

  it("gives each version of E1 the one sentence of docs/forecasting.md section 4, word for word", () => {
    const paragraphs: Record<number, [string, string]> = {
      1: ["**The one sentence that may be said about E1 today**", "**Before the next fit**"],
      2: ["**The one sentence that may be said about E1 version 2:**", "**The adjustment layer**"],
    };
    const versions = MODEL_REGISTRY.entries.filter((entry) => entry.id === "e1");
    expect(versions.map((entry) => entry.version)).toEqual([1, 2]);
    for (const entry of versions) {
      const [from, to] = paragraphs[entry.version] ?? ["", ""];
      expect(forecasting.indexOf(from), from).toBeGreaterThan(0);
      const paragraph = flat(forecasting.slice(forecasting.indexOf(from), forecasting.indexOf(to)));
      expect(paragraph, `e1 ${entry.version}`).toContain(`"${entry.sentence}"`);
    }
  });

  it("records E1 version 2's gates as section 4 prints them", () => {
    const printed = flat(
      forecasting.slice(
        forecasting.indexOf("**The gates as printed** (E1 against the bucket-only table"),
        forecasting.indexOf("**A reading of the failure"),
      ),
    );
    for (const text of [
      "Late by 6: **fail**",
      "Late by 16: **fail**",
      "The bound: **fail**",
      "Under DB's rule, late by 6: fail",
      "**late by 16: pass**",
      "fail for 6 minutes under both rules and for 16 under DB's rule, not enough data for 16 under the default rule",
      "Against the feed's yes or no, feed or plan and persistence every beats gate passes",
      "Every beats gate fails on the month",
    ]) {
      expect(printed).toContain(text);
    }
    const results = Object.fromEntries(
      (registryEntry("e1", 2)?.gates ?? []).map((gate) => [gate.id, gate.result]),
    );
    expect(results).toEqual({
      beats_bucket_table_late6: "failed",
      beats_bucket_table_late16: "failed",
      beats_bucket_table_bound: "failed",
      beats_bucket_table_late6_db_rule: "failed",
      beats_bucket_table_late16_db_rule: "passed",
      untouched_month: "failed",
      beats_feed_late6: "passed",
      beats_feed_late16: "passed",
      beats_feed_or_plan_late6: "passed",
      beats_feed_or_plan_late16: "passed",
      beats_persistence_late6: "passed",
      beats_persistence_late16: "passed",
      calibration_late6: "failed",
      calibration_late6_db_rule: "failed",
      calibration_late16: "not_enough_data",
      calibration_late16_db_rule: "failed",
      range: "not_run",
      shadow: "not_run",
    });
  });

  it("names the gate window in every window gate of E1 version 2, so no pass reads as overall", () => {
    const window = "Mondays 2025-06-16, 06-23, 06-30, 07-14";
    expect(flat(forecasting)).toContain(`(${window}: 28 days`);
    expect(flat(forecasting)).toContain(
      "does not beat the bucket-only table on any question, the chance of 16 under DB's rule included",
    );
    const gates = registryEntry("e1", 2)?.gates ?? [];
    const beyond = new Set(["untouched_month", "range", "shadow"]);
    for (const gate of gates.filter((item) => !beyond.has(item.id))) {
      expect(gate.rule, gate.id).toContain(
        `Judged on the gate window only, the test weeks with ${window}`,
      );
      expect(gate.rule, gate.id).toContain("the untouched month is the gate untouched_month");
    }
    expect(gates.find((gate) => gate.id === "untouched_month")?.rule).toContain("2025-08");
  });

  it("records E1's gates as the method prints them: failed, and nothing shown", () => {
    const gates = flat(
      forecasting.slice(
        forecasting.indexOf("**The gates as the scorer printed them.**"),
        forecasting.indexOf("**What the intervals mean.**"),
      ),
    );
    expect(gates).toContain("Nothing of E1 may be shown.");
    expect(gates).toContain("Calibration of E1's chances of 6 and of 16 minutes: **fail**");
    expect(gates).toContain("No range gate is printed");
    const e1 = registryEntry("e1", 1);
    expect(e1?.gates.find((gate) => gate.id === "range")?.result).toBe("not_run");
    expect(
      e1?.gates.filter((gate) => gate.id.startsWith("beats_")).every((g) => g.result === "failed"),
    ).toBe(true);
  });
});

/** The row of docs/data-sources.md that each registry input stands for, by the start of its first cell. */
const SOURCE_ROWS: Record<string, string> = {
  "piebro-deutsche-bahn-data": "piebro/deutsche-bahn-data (Hugging Face)",
  "db-stada": "DB StaDa, FaSta",
  "dwd-cdc-observations": "DWD climate observations, hourly and daily (CDC)",
  openholidays: "OpenHolidays API",
  "bahn-vorhersage": "Bahn-Vorhersage dataset (Mobilithek offer 938616012299546624, K3)",
};
const LICENCE_WORDS: Record<string, string> = { "CC-BY-4.0": "CC BY 4.0", "ODbL-1.0": "ODbL" };

function sourceRow(name: string): string {
  const rows = dataSources.split("\n").filter((line) => line.startsWith(`| ${name}`));
  expect(rows, name).toHaveLength(1);
  return rows[0] ?? "";
}

describe("the registry's inputs against docs/data-sources.md", () => {
  const inputs = MODEL_REGISTRY.entries.flatMap((entry) =>
    entry.inputs.map((input) => ({ entry, input })),
  );

  it("has a row of the document for every input", () => {
    expect(inputs.filter(({ input }) => !(input.id in SOURCE_ROWS))).toEqual([]);
  });

  it("gives each input the licence and the exact attribution line of its row, or none where the row has none", () => {
    for (const { entry, input } of inputs) {
      const row = sourceRow(SOURCE_ROWS[input.id] ?? "");
      const where = `${entry.id} ${entry.version} ${input.id}`;
      expect(row, where).toContain(LICENCE_WORDS[input.licence.id] ?? input.licence.id);
      const quoted = [...row.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
      if (input.attribution === null) expect(quoted, where).toEqual([]);
      else expect(quoted, where).toContain(input.attribution);
    }
  });

  it("gives the weather curves the line for data derived from DWD's", () => {
    const row = sourceRow(SOURCE_ROWS["dwd-cdc-observations"] ?? "");
    const derived = /for our curves "([^"]+)"/.exec(row)?.[1];
    const dwd = registryEntry("weather-delay", 1)?.inputs.find(
      (input) => input.id === "dwd-cdc-observations",
    );
    expect(derived).toBe("Based on data from Deutscher Wetterdienst, own elements added");
    expect(dwd?.attribution).toBe(derived);
  });
});
