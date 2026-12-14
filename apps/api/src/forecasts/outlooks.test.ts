import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type ModelRegistry, readModelRegistry } from "@gerlines/schema/model-registry";
import { MODEL_REGISTRY } from "@gerlines/schema/model-registry-file";
import {
  DISRUPTION_DURATION_ID,
  DISRUPTION_DURATION_PATH,
  DisruptionDuration,
  DisruptionDurationFile,
  NETWORK_OUTLOOK_ID,
  NETWORK_OUTLOOK_PATH,
  NetworkOutlook,
  NetworkOutlookFile,
  PUNCTUALITY_LINES_PATH,
  PUNCTUALITY_OUTLOOK_ID,
  PUNCTUALITY_OUTLOOK_PATH,
  PunctualityIndexFile,
  PunctualityLines,
  PunctualityOutlook,
  shownStatements,
  TRANSFER_SUCCESS_ID,
  TRANSFER_SUCCESS_PATH,
  TransferSuccess,
  TransferSuccessFile,
} from "@gerlines/schema/outlooks";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../app.ts";
import { fixedWindowLimiter } from "../search/rate-limit.ts";
import { ArtefactFiles } from "./artefacts.ts";
import { berlinTomorrow } from "./outlooks.ts";
import { instantOf, transferQuestionOf } from "./routes.ts";
import { ForecastService } from "./service.ts";

const fixture = (name: string) => new URL(`../../test/fixtures/outlooks/${name}`, import.meta.url);
const sha256 = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
const pathOf = (id: string) => {
  const entry = MODEL_REGISTRY.entries.find((item) => item.id === id);
  if (!entry?.artefact) throw new Error(`the registry has no ${id} artefact`);
  return entry.artefact.path;
};

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "gerlines-outlooks-"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function place(path: string, content: string | Buffer): Promise<void> {
  const full = join(root, path);
  await mkdir(dirname(full), { recursive: true });
  await writeFile(full, content);
}

function app(registry: ModelRegistry = MODEL_REGISTRY, configured = true) {
  const forecasts = new ForecastService({
    registry,
    artefacts: configured ? new ArtefactFiles(root) : undefined,
  });
  return createApp({
    forecasts,
    forecastsLimiter: fixedWindowLimiter({ limit: 1_000, windowMs: 60_000 }),
    logger: { error: () => undefined },
  });
}

async function get(path: string, target = app()) {
  const response = await target.request(path);
  return { response, body: await response.json() };
}

/** The registry with one producer made showable for a file: every gate passed, the file's own cells and pin. */
function showing(
  id: string,
  path: string,
  text: string,
  file: Parameters<typeof shownStatements>[0],
): ModelRegistry {
  return readModelRegistry({
    ...MODEL_REGISTRY,
    entries: MODEL_REGISTRY.entries.map((entry) =>
      entry.id === id
        ? {
            ...entry,
            state: "may_be_shown",
            gates: entry.gates.map((gate) => ({ ...gate, result: "passed" })),
            shows: shownStatements(file),
            artefact: {
              path,
              format: file.format,
              formatVersion: 1,
              sha256: sha256(text),
              evidence: file.inputs,
            },
          }
        : entry,
    ),
  });
}

describe("GET /api/v1/forecasts/outlook", () => {
  const path = pathOf(NETWORK_OUTLOOK_ID);
  const ask = async (at: string) =>
    NetworkOutlook.parse((await get(`${NETWORK_OUTLOOK_PATH}?at=${encodeURIComponent(at)}`)).body);

  it("serves the committed file under the registry's pin, shown horizons only", async () => {
    const bytes = await readFile(fixture("network-outlook.json"));
    const file = NetworkOutlookFile.parse(JSON.parse(bytes.toString("utf8")));
    await place(path, bytes);

    const { response, body } = await get(NETWORK_OUTLOOK_PATH);

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("public, max-age=300");
    const answer = NetworkOutlook.parse(body);
    expect(answer.available).toBe(true);
    expect(answer.artefact?.sha256).toBe(sha256(bytes));
    expect(answer.at).toBeNull();
    expect(answer.tomorrow?.reason).toBe("beyond_series");
    for (const entity of answer.entities) {
      const source = file.entities.find((item) => item.id === entity.id);
      const newest = source?.origins.at(-1);
      expect(entity.lastObserved?.day).toBe("2026-10-31");
      expect(entity.horizons.map((cell) => cell.quantiles)).toEqual(
        newest?.forecasts.map((made) => made.quantiles),
      );
      expect(entity.horizons.length + entity.notShown.length).toBe(14);
      expect(entity.horizons.every((cell) => cell.shown && cell.scores !== null)).toBe(true);
      expect(entity.history).toEqual(source?.history);
    }
    const germany = answer.entities.find((entity) => entity.id === "germany");
    expect(germany?.horizons.map((cell) => cell.horizon)).toEqual([1]);
    expect(germany?.history).toHaveLength(363);
    expect(germany?.history[0]).toMatchObject({ day: "2025-11-03", dayAhead: null });
  });

  it("answers today and tomorrow from the last day complete before the instant", async () => {
    await place(path, await readFile(fixture("network-outlook.json")));

    const next = await ask("2026-11-01T08:00:00+01:00");
    expect(next.tomorrow).toEqual({ day: "2026-11-02", horizon: 2, reason: null });
    for (const entity of next.entities) {
      expect(entity.lastObserved?.day).toBe("2026-10-31");
      expect(entity.today?.targetDay).toBe("2026-11-01");
      expect(entity.today?.horizon).toBe(1);
    }
    const withTomorrow = next.entities.filter((entity) => entity.tomorrow !== null);
    expect(withTomorrow.map((entity) => entity.id)).toEqual(["long_distance"]);
    expect(withTomorrow[0]?.tomorrow?.horizon).toBe(2);

    const world = await ask("2026-11-05T08:00:00Z");
    expect(world.tomorrow).toEqual({ day: "2026-11-06", horizon: 6, reason: "not_shown" });
    expect(
      world.entities.every((entity) => entity.tomorrow === null && entity.today === null),
    ).toBe(true);

    const late = await ask("2026-12-03T08:00:00Z");
    expect(late.tomorrow).toEqual({ day: "2026-12-04", horizon: null, reason: "beyond_series" });
  });

  it("serves nothing known only after the instant: the origin and the history end the day before", async () => {
    const bytes = await readFile(fixture("network-outlook.json"));
    const file = NetworkOutlookFile.parse(JSON.parse(bytes.toString("utf8")));
    await place(path, bytes);

    for (const at of [
      "2026-10-31T22:30:00+01:00",
      "2026-07-15T06:00:00+02:00",
      "2026-04-02T12:00:00Z",
    ]) {
      const today = at.slice(0, 10);
      const answer = await ask(at);
      for (const entity of answer.entities) {
        const source = file.entities.find((item) => item.id === entity.id);
        const origin = source?.origins.findLast((made) => made.day < today);
        expect(entity.lastObserved?.day).toBe(origin?.day);
        expect((entity.lastObserved?.day ?? "") < today).toBe(true);
        expect(entity.history.every((past) => past.day < today)).toBe(true);
        expect(entity.history.at(-1)?.day).toBe(origin?.day);
        expect(entity.horizons.map((cell) => cell.quantiles)).toEqual(
          origin?.forecasts.map((made) => made.quantiles),
        );
        expect(entity.today?.targetDay ?? today).toBe(today);
      }
    }
    const evening = await ask("2026-10-31T22:30:00+01:00");
    expect(evening.tomorrow).toEqual({ day: "2026-11-01", horizon: 2, reason: null });
    expect(evening.entities[0]?.lastObserved?.day).toBe("2026-10-30");
  });

  it("has no origin before the first forecast, and no history before the series", async () => {
    await place(path, await readFile(fixture("network-outlook.json")));

    const early = await ask("2026-03-01T08:00:00Z");
    expect(early.tomorrow).toEqual({ day: "2026-03-02", horizon: null, reason: "before_series" });
    for (const entity of early.entities) {
      expect(entity.lastObserved).toBeNull();
      expect(entity.horizons).toEqual([]);
      expect(entity.history.at(-1)?.day).toBe("2026-02-28");
      expect(entity.history.every((past) => past.dayAhead === null)).toBe(true);
    }
    const before = await ask("2025-10-01T08:00:00Z");
    expect(before.entities.every((entity) => entity.history.length === 0)).toBe(true);
  });

  it("refuses an instant that is not ISO with an offset", async () => {
    const { response, body } = await get(`${NETWORK_OUTLOOK_PATH}?at=tomorrow`);
    expect(response.status).toBe(400);
    expect(body).toEqual({ error: "invalid_at" });
  });

  it("holds no number when the file is missing or differs from the registry", async () => {
    const missing = NetworkOutlook.parse((await get(NETWORK_OUTLOOK_PATH)).body);
    expect(missing).toMatchObject({ available: false, reason: "artefact_missing", entities: [] });

    const bytes = await readFile(fixture("network-outlook.json"));
    await place(path, bytes.toString("utf8").replace("0.8987", "0.9987"));
    const { response, body } = await get(NETWORK_OUTLOOK_PATH);
    expect(response.headers.get("cache-control")).toBe("public, max-age=30");
    expect(NetworkOutlook.parse(body)).toMatchObject({
      available: false,
      reason: "registry_mismatch",
      quantiles: null,
      entities: [],
    });
  });

  it("answers 503 without an artefact folder", async () => {
    const { response, body } = await get(NETWORK_OUTLOOK_PATH, app(MODEL_REGISTRY, false));
    expect(response.status).toBe(503);
    expect(body).toEqual({ error: "not_configured" });
  });
});

describe("GET /api/v1/forecasts/disruption-durations", () => {
  it("serves the classes the registry shows and no number for the others", async () => {
    const bytes = await readFile(fixture("disruption-duration.json"));
    const file = DisruptionDurationFile.parse(JSON.parse(bytes.toString("utf8")));
    await place(pathOf(DISRUPTION_DURATION_ID), bytes);

    const { response, body } = await get(DISRUPTION_DURATION_PATH);

    expect(response.status).toBe(200);
    const answer = DisruptionDuration.parse(body);
    expect(answer.available).toBe(true);
    expect(answer.classes.map((entry) => entry.id)).toEqual(
      file.classes.filter((entry) => entry.shown).map((entry) => entry.id),
    );
    expect(answer.classes.length + answer.notShown.length).toBe(file.classes.length);
    for (const hidden of answer.notShown) {
      expect(Object.keys(hidden).sort()).toEqual(["gates", "id", "level"]);
    }
    const signal = answer.classes.find((entry) => entry.id === "infrastructure.signal");
    expect(signal?.quantiles.p50).toBeGreaterThan(0);
    expect(signal?.survival.length).toBeGreaterThan(0);
    expect(answer.thirdTrain).toMatchObject({ evas: 573, minArrivalsPerDay: 100, applies: false });
    expect(answer.classes.every((entry) => entry.afterThirdTrain === null)).toBe(true);
    expect(answer.classes.every((entry) => entry.decay === null)).toBe(true);
    expect(answer.classes.every((entry) => !("within60" in entry))).toBe(true);
  });

  it("never holds the neutral class but under the rule that leaves it out", async () => {
    const bytes = await readFile(fixture("disruption-duration.json"));
    await place(pathOf(DISRUPTION_DURATION_ID), bytes);
    const answer = DisruptionDuration.parse((await get(DISRUPTION_DURATION_PATH)).body);
    const ids = [...answer.classes, ...answer.notShown].map((entry) => entry.id);
    expect(ids).not.toContain("external.emergency");
    expect(answer.notShownByRule).toEqual([{ id: "external.emergency", reason: "persons_rule" }]);
    expect(bytes.toString("utf8").match(/external\.emergency/g)).toHaveLength(1);
  });
});

describe("the reading at the third train", () => {
  const durations = async (query: string) => {
    await place(
      pathOf(DISRUPTION_DURATION_ID),
      await readFile(fixture("disruption-duration.json")),
    );
    return get(`${DISRUPTION_DURATION_PATH}?${query}`);
  };

  it("is served for the group of stations it was judged at and for one of them", async () => {
    const file = DisruptionDurationFile.parse(
      JSON.parse((await readFile(fixture("disruption-duration.json"))).toString("utf8")),
    );
    const judged = file.thirdTrain?.stations ?? [];
    expect(judged).toHaveLength(573);
    for (const query of ["third_train=other_stations", `station=${judged[0]}`]) {
      const answer = DisruptionDuration.parse((await durations(query)).body);
      expect(answer.thirdTrain?.applies).toBe(true);
      expect(answer.classes.filter((entry) => entry.afterThirdTrain !== null)).toHaveLength(15);
      const signal = answer.classes.find((entry) => entry.id === "infrastructure.signal");
      expect(signal?.afterThirdTrain).toEqual({
        runs: 36880,
        within60: 0.586,
        remaining: { p50: 44, p75: 113, p90: 214 },
      });
      const works = answer.classes.find((entry) => entry.id === "construction");
      expect(works?.afterThirdTrain).toBeNull();
    }
  });

  it("never leaves beside a busy station, which it was not judged at", async () => {
    const answer = DisruptionDuration.parse((await durations("station=8000105")).body);
    expect(answer.thirdTrain).toMatchObject({ station: 8000105, applies: false });
    expect(answer.classes.length).toBeGreaterThan(0);
    expect(answer.classes.every((entry) => entry.afterThirdTrain === null)).toBe(true);
  });

  it("refuses a malformed scope, and the contract refuses the reading where it does not apply", async () => {
    for (const query of ["third_train=all", "station=x", "station=1&third_train=other_stations"]) {
      expect((await durations(query)).response.status).toBe(400);
    }
    const held = DisruptionDuration.parse((await durations("third_train=other_stations")).body);
    const misplaced = { ...held, thirdTrain: { ...held.thirdTrain, applies: false } };
    expect(DisruptionDuration.safeParse(misplaced).success).toBe(false);
  });
});

const TRANSFER_FILE = TransferSuccessFile.parse({
  format: "gerlines-transfer-success",
  formatVersion: 1,
  model: { id: TRANSFER_SUCCESS_ID, version: 1 },
  tests: null,
  needsMinutes: 3,
  slack: [1, 4],
  gapGrid: [-1, 1],
  window: { firstDay: "2025-11-03", lastDay: "2026-10-31" },
  groups: ["long_distance", "regional", "sbahn"],
  sizes: [
    { id: "small", arrivalsPerDay: [0, 200] },
    { id: "medium", arrivalsPerDay: [200, 450] },
    { id: "large", arrivalsPerDay: [450, 800] },
    { id: "hub", arrivalsPerDay: [800, null] },
  ],
  stations: { medium: [8000001], large: [8000002], hub: [8000105] },
  gates: { reliability_by_slack_band: "passed" },
  cells: [
    {
      from: "regional",
      to: "sbahn",
      size: "hub",
      chance: [0.25, 0.4, null, null],
      pairs: [900, 800, 700, 600],
      bands: [
        { slack: [1, 2], shown: true, pairs: 1700, cancelled: 100, gap: [300, 500, 800] },
        { slack: [3, 4], shown: false, pairs: null, cancelled: null, gap: null },
      ],
    },
  ],
  inputs: [{ file: "transfer/report.json", sha256: "a".repeat(64) }],
});

describe("GET /api/v1/forecasts/transfer", () => {
  it("serves the committed table under the registry's pin, a chance only in the cells shown", async () => {
    const bytes = await readFile(fixture("transfer-success.json"));
    const file = TransferSuccessFile.parse(JSON.parse(bytes.toString("utf8")));
    await place(pathOf(TRANSFER_SUCCESS_ID), bytes);

    const { response, body } = await get(
      `${TRANSFER_SUCCESS_PATH}?planned=7&from=regional&to=sbahn&size=hub`,
    );

    expect(response.status).toBe(200);
    const answer = TransferSuccess.parse(body);
    expect(answer.available).toBe(true);
    expect(answer.model.state).toBe("may_be_shown");
    const cell = file.cells.find(
      (item) => item.from === "regional" && item.to === "sbahn" && item.size === "hub",
    );
    expect(answer.lookup).toMatchObject({ chance: cell?.chance[6], reason: null });
    expect(answer.lookup?.chance).toBeGreaterThan(0.5);
    const shown = file.cells.flatMap((item) => item.bands.filter((band) => band.shown));
    expect(shown).toHaveLength(200);
    expect(answer.table?.tests).toMatchObject({
      shown: 200,
      passedOnArchive: 248,
      failedLater: 48,
      archiveMeanGap: 0.0184,
      laterMeanGap: 0.023,
    });
    for (const item of answer.table?.cells ?? []) {
      item.bands.forEach((band, index) => {
        const [first, last] = band.slack;
        const chances = item.chance.slice(first - 1, last);
        expect(chances.every((chance) => (chance !== null) === band.shown)).toBe(true);
        expect(band.gap === null).toBe(!band.shown);
        expect(index).toBeLessThan(7);
      });
    }
  });

  it("holds no table when the file is missing", async () => {
    const answer = TransferSuccess.parse((await get(TRANSFER_SUCCESS_PATH)).body);
    expect(answer).toMatchObject({ available: false, reason: "artefact_missing", table: null });
  });

  it("answers one question from a table the registry shows", async () => {
    const text = `${JSON.stringify(TRANSFER_FILE)}\n`;
    const path = "transfer-success/v1/transfer-success.json";
    await place(path, text);
    const target = app(showing(TRANSFER_SUCCESS_ID, path, text, TRANSFER_FILE));
    const ask = async (query: string) =>
      TransferSuccess.parse((await get(`${TRANSFER_SUCCESS_PATH}?${query}`, target)).body).lookup;

    expect(await ask("planned=2&from=regional&to=sbahn&station=8000105")).toEqual({
      planned: 2,
      from: "regional",
      to: "sbahn",
      size: "hub",
      station: 8000105,
      chance: 0.4,
      pairs: 800,
      reason: null,
    });
    expect(await ask("planned=3&from=regional&to=sbahn&size=hub")).toMatchObject({
      chance: null,
      reason: "not_shown",
    });
    expect(await ask("planned=9&from=regional&to=sbahn&size=hub")).toMatchObject({
      chance: null,
      reason: "outside_slack",
    });
    expect(await ask("planned=2&from=regional&to=sbahn&station=8099999")).toMatchObject({
      size: "small",
      reason: "not_shown",
    });
    const table = TransferSuccess.parse((await get(TRANSFER_SUCCESS_PATH, target)).body);
    expect(table.lookup).toBeNull();
    expect(table.table?.cells[0]?.bands[1]?.gap).toBeNull();
  });

  it("refuses half a question", async () => {
    const { response, body } = await get(`${TRANSFER_SUCCESS_PATH}?planned=5&from=regional`);
    expect(response.status).toBe(400);
    expect(body).toEqual({ error: "invalid_query" });
    expect(transferQuestionOf({})).toBeNull();
    expect(
      transferQuestionOf({
        planned: "5",
        from: "regional",
        to: "sbahn",
        size: "hub",
        station: "1",
      }),
    ).toBeUndefined();
  });

  it("finds the station of a stop id and never takes an unknown stop for a small station", () => {
    const question = { planned: "5", from: "regional", to: "sbahn", stop: "de:05315:11201" };
    expect(transferQuestionOf(question, () => 8000207)).toMatchObject({ station: 8000207 });
    expect(transferQuestionOf(question, () => null)).toBe("unknown_stop");
    expect(transferQuestionOf({ ...question, size: "hub" }, () => 8000207)).toBeUndefined();
  });
});

describe("GET /api/v1/forecasts/punctuality", () => {
  const station = {
    eva: 8000105,
    name: "Frankfurt(Main)Hbf",
    groups: [
      {
        group: "regional",
        arrivals: 5000,
        share: 0.81,
        bands: { under3: 0.6, under6: 0.81, under16: 0.95, under60: 0.99, cancelled: 0.03 },
        cells: [
          [0, 7, 0.78, 400, 26, 0.6, 0.9],
          [0, 8, 0.74, 380, 26, null, null],
        ],
      },
    ],
  };
  const line = { key: "S1@8000105", name: "S1", ends: ["Wiesbaden Hbf"], groups: station.groups };
  const stationShard = `${JSON.stringify({ kind: "station", shard: 0, entities: { "8000105": station } })}\n`;
  const lineShard = `${JSON.stringify({ kind: "line", shard: 0, entities: { "S1@8000105": line } })}\n`;
  const window = { firstDay: "2026-05-03", lastDay: "2026-10-31" };
  const kind = (path: string, text: string, index: unknown[]) => ({
    shards: 1,
    files: [{ path, sha256: sha256(text), bytes: Buffer.byteLength(text) }],
    entities: 1,
    window,
    pseudoCount: 100,
    shownGroups: ["regional"],
    index,
  });
  const stationPath = "punctuality-outlook/v1/station/00.json";
  const linePath = "punctuality-outlook/v1/line/00.json";
  const index = PunctualityIndexFile.parse({
    format: "gerlines-punctuality-outlook",
    formatVersion: 1,
    model: { id: PUNCTUALITY_OUTLOOK_ID, version: 1 },
    cellColumns: ["weekday", "hour", "chance", "arrivals", "days", "low", "high"],
    minimum: { arrivals: 20, days: 8, rangeDays: 12, rangeMedianArrivals: 8 },
    kinds: {
      station: kind(stationPath, stationShard, [8000105]),
      line: kind(linePath, lineShard, [
        {
          key: "S1@8000105",
          name: "S1",
          group: "sbahn",
          ends: ["Wiesbaden Hbf"],
          busiestEva: 8000105,
          stations: 30,
          shard: 0,
        },
      ]),
    },
    inputs: [{ file: "punctuality/report.json", sha256: "b".repeat(64) }],
  });
  const indexText = `${JSON.stringify(index)}\n`;
  const indexPath = "punctuality-outlook/v1/punctuality-outlook.json";
  const shown = () => app(showing(PUNCTUALITY_OUTLOOK_ID, indexPath, indexText, index));

  it("says not shown while the registry's entry failed its gates", async () => {
    const { response, body } = await get(`${PUNCTUALITY_OUTLOOK_PATH}?station=8000105`);
    expect(response.status).toBe(200);
    expect(PunctualityOutlook.parse(body)).toMatchObject({
      available: false,
      reason: "not_shown",
      station: null,
      line: null,
    });
    const lines = PunctualityLines.parse((await get(PUNCTUALITY_LINES_PATH)).body);
    expect(lines).toMatchObject({ available: false, reason: "not_shown", lines: [] });
  });

  it("serves the grid of a station and of a line from their shards", async () => {
    await place(indexPath, indexText);
    await place(stationPath, stationShard);
    await place(linePath, lineShard);

    const byStation = PunctualityOutlook.parse(
      (await get(`${PUNCTUALITY_OUTLOOK_PATH}?station=8000105`, shown())).body,
    );
    expect(byStation.station).toEqual(station);
    expect(byStation.line).toBeNull();
    expect(byStation.window).toEqual(window);

    const byLine = PunctualityOutlook.parse(
      (await get(`${PUNCTUALITY_OUTLOOK_PATH}?line=S1%408000105`, shown())).body,
    );
    expect(byLine.line).toEqual(line);

    const lines = PunctualityLines.parse((await get(PUNCTUALITY_LINES_PATH, shown())).body);
    expect(lines.lines).toEqual([
      {
        key: "S1@8000105",
        name: "S1",
        group: "sbahn",
        ends: ["Wiesbaden Hbf"],
        busiestEva: 8000105,
        stations: 30,
      },
    ]);
  });

  it("answers 404 for an entity the file does not hold and 400 for both or neither key", async () => {
    await place(indexPath, indexText);
    const unknown = await get(`${PUNCTUALITY_OUTLOOK_PATH}?station=8000001`, shown());
    expect(unknown.response.status).toBe(404);
    expect(unknown.body).toEqual({ error: "unknown_entity" });
    expect((await get(PUNCTUALITY_OUTLOOK_PATH, shown())).response.status).toBe(400);
    const both = await get(`${PUNCTUALITY_OUTLOOK_PATH}?station=8000105&line=S1`, shown());
    expect(both.response.status).toBe(400);
  });

  it("refuses a shard whose bytes are not the index's", async () => {
    await place(indexPath, indexText);
    await place(stationPath, stationShard.replace("0.78", "0.98"));
    const answer = PunctualityOutlook.parse(
      (await get(`${PUNCTUALITY_OUTLOOK_PATH}?station=8000105`, shown())).body,
    );
    expect(answer).toMatchObject({ available: false, reason: "registry_mismatch", station: null });
  });
});

describe("the instant of a request", () => {
  it("gives the Berlin day after the instant, across midnight and the clock change", () => {
    expect(berlinTomorrow(new Date("2026-11-05T22:59:00Z"))).toBe("2026-11-06");
    expect(berlinTomorrow(new Date("2026-11-05T23:00:00Z"))).toBe("2026-11-07");
    expect(berlinTomorrow(new Date("2026-10-24T22:30:00Z"))).toBe("2026-10-26");
    expect(berlinTomorrow(new Date("2026-12-31T12:00:00Z"))).toBe("2027-01-01");
  });

  it("reads at as null when absent and undefined when malformed", () => {
    const now = Date.parse("2026-11-05T12:00:00Z");
    expect(instantOf(undefined, now)).toBeNull();
    expect(instantOf("2026-11-05", now)).toBeUndefined();
    expect(instantOf("2026-11-05T08:00:00+01:00", now)?.toISOString()).toBe(
      "2026-11-05T07:00:00.000Z",
    );
  });

  it("refuses at outside 2000 to seven days ahead, as every other route does", () => {
    const now = Date.parse("2026-11-05T12:00:00Z");
    expect(instantOf("2999-12-31T23:00:00Z", now)).toBeUndefined();
    expect(instantOf("1999-12-31T23:00:00Z", now)).toBeUndefined();
    expect(instantOf("2026-11-12T11:00:00Z", now)?.toISOString()).toBe("2026-11-12T11:00:00.000Z");
  });
});
