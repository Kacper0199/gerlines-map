import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  FORECAST_MODELS_PATH,
  ForecastModels,
  TRACK_RECORD_PATH,
  TrackRecord,
  WEATHER_DELAY_PATH,
  WeatherDelay,
} from "@gerlines/schema/forecasts";
import { type ModelRegistry, readModelRegistry } from "@gerlines/schema/model-registry";
import { MODEL_REGISTRY, registryEntry } from "@gerlines/schema/model-registry-file";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../app.ts";
import { fixedWindowLimiter } from "../search/rate-limit.ts";
import { ArtefactFiles } from "./artefacts.ts";
import { FORECASTS_RATE_LIMIT } from "./routes.ts";
import { ForecastService } from "./service.ts";

const FIXTURE = new URL("../../test/fixtures/weather-delay.json", import.meta.url);
const ENTRY = registryEntry("weather-delay", 2);
if (!ENTRY?.artefact) throw new Error("the registry has no weather-delay 2 with its artefact");
const ARTEFACT_PATH = ENTRY.artefact.path;

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

let root: string;
let fixtureBytes: Buffer;
let fixture: { [key: string]: Json };

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "gerlines-forecasts-"));
  fixtureBytes = await readFile(FIXTURE);
  fixture = JSON.parse(fixtureBytes.toString("utf8"));
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function place(content: string | Buffer, path = ARTEFACT_PATH): Promise<void> {
  const full = join(root, path);
  await mkdir(dirname(full), { recursive: true });
  await writeFile(full, content);
}

function app(registry: ModelRegistry = MODEL_REGISTRY, artefactsRoot: string | null = root) {
  const forecasts = new ForecastService({
    registry,
    artefacts: artefactsRoot === null ? undefined : new ArtefactFiles(artefactsRoot),
  });
  const lines: string[] = [];
  return {
    lines,
    app: createApp({
      forecasts,
      forecastsLimiter: fixedWindowLimiter({ limit: 1_000, windowMs: 60_000 }),
      logger: { error: (line) => void lines.push(line) },
    }),
  };
}

async function weather(target = app().app) {
  const response = await target.request(WEATHER_DELAY_PATH);
  return { response, body: (await response.json()) as { [key: string]: Json } };
}

/** Every number below `value`, with its path. */
function numbers(value: Json, path: (string | number)[] = []): [string, number][] {
  if (typeof value === "number") return [[path.join("."), value]];
  if (Array.isArray(value)) return value.flatMap((item, index) => numbers(item, [...path, index]));
  if (value && typeof value === "object") {
    return Object.entries(value).flatMap(([key, item]) => numbers(item, [...path, key]));
  }
  return [];
}

function at(value: Json, path: string): Json | undefined {
  let here: Json | undefined = value;
  for (const key of path.split(".")) {
    if (here === null || typeof here !== "object") return undefined;
    here = Array.isArray(here) ? here[Number(key)] : here[key];
  }
  return here;
}

/** Where a number of the answer comes from: the registry entry, the artefact's own header, or the artefact. */
function origin(path: string, answer: { [key: string]: Json }): Json | undefined {
  const registry = ENTRY as unknown as Json;
  if (path.startsWith("model.")) return at(registry, path.slice("model.".length));
  if (path === "artefact.formatVersion") return fixture.formatVersion;
  if (path.startsWith("artefact.inputs.")) return at(fixture, path.slice("artefact.".length));
  const statement = /^statements\.(\d+)\.(.+)$/.exec(path);
  if (statement) {
    const id = at(answer, `statements.${statement[1]}.id`);
    const index = (fixture.statements as { id: string }[]).findIndex((item) => item.id === id);
    return at(fixture, `statements.${index}.${statement[2]}`);
  }
  return at(fixture, path);
}

describe("GET /api/v1/weather-delay", () => {
  it("serves the five statements with every number equal to the artefact to the digit", async () => {
    await place(fixtureBytes);

    const { response, body } = await weather();

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("public, max-age=300");
    expect(WeatherDelay.safeParse(body).success).toBe(true);
    expect(body.available).toBe(true);
    const found = numbers(body);
    expect(found.length).toBeGreaterThan(150);
    for (const [path, value] of found) {
      expect({ path, value: origin(path, body) }).toEqual({ path, value });
    }
    for (const part of ["statements", "method", "window", "rows", "stations", "notShown"]) {
      expect(JSON.stringify(body[part])).toBe(JSON.stringify(fixture[part]));
    }
    expect(body.artefact).toEqual({
      format: "gerlines-weather-delay",
      formatVersion: 1,
      sha256: createHash("sha256").update(fixtureBytes).digest("hex"),
      inputs: fixture.inputs,
    });
  });

  it("names its sources with licence and the exact attribution line from the registry", async () => {
    await place(fixtureBytes);

    const { body } = await weather();

    expect(body.sources).toEqual(
      ENTRY.inputs.map((input) => ({ ...input, display: "show", newestKnownAt: null })),
    );
    expect((body.sources as { attribution: string }[]).map((s) => s.attribution)).toContain(
      "Based on data from Deutscher Wetterdienst, own elements added",
    );
  });

  it("answers 503 not_configured without an artefact folder in the environment", async () => {
    const { response, body } = await weather(app(MODEL_REGISTRY, null).app);

    expect(response.status).toBe(503);
    expect(body).toEqual({ error: "not_configured" });
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("says not available, with no number but the registry's, when the folder or file is absent", async () => {
    for (const target of [app().app, app(MODEL_REGISTRY, join(root, "absent")).app]) {
      const { response, body } = await weather(target);

      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("public, max-age=30");
      expect(WeatherDelay.safeParse(body).success).toBe(true);
      expect({ available: body.available, reason: body.reason }).toEqual({
        available: false,
        reason: "artefact_missing",
      });
      expect(body.statements).toEqual([]);
      expect(numbers(body).every(([path]) => path.startsWith("model."))).toBe(true);
    }
  });

  it("says the artefact is invalid for broken JSON, an unknown key, another format or an oversized file", async () => {
    const extra = structuredClone(fixture) as { statements: { [key: string]: Json }[] };
    if (extra.statements[0]) extra.statements[0].adjustedShare = 0.58;
    const other = { ...fixture, formatVersion: 2 };
    for (const content of [
      "{",
      JSON.stringify(extra),
      JSON.stringify(other),
      " ".repeat(2 * 1024 * 1024),
    ]) {
      await place(content);
      const { lines, app: target } = app();

      const { body } = await weather(target);

      expect({ available: body.available, reason: body.reason }).toEqual({
        available: false,
        reason: "artefact_invalid",
      });
      expect(lines.join("\n")).not.toContain(root);
    }
  });

  it("serves nothing when the artefact's evidence or statements differ from the registry", async () => {
    const edited = (change: (copy: { [key: string]: Json }) => void) => {
      const copy = structuredClone(fixture);
      change(copy);
      return JSON.stringify(copy);
    };
    const cases = [
      edited((copy) => {
        const [curves] = copy.inputs as { sha256: string }[];
        if (curves) curves.sha256 = "0123456789abcdef".repeat(4);
      }),
      edited((copy) => {
        const statements = copy.statements as { [key: string]: Json }[];
        statements.push({ ...statements[0], id: "DE.long_distance.snow.2" });
      }),
      edited((copy) => {
        (copy.statements as Json[]).pop();
      }),
    ];
    for (const content of cases) {
      await place(content);

      const { body } = await weather();

      expect({
        available: body.available,
        reason: body.reason,
        statements: body.statements,
      }).toEqual({ available: false, reason: "registry_mismatch", statements: [] });
    }
  });

  it("serves nothing from an artefact edited by hand that keeps every declared hash and statement", async () => {
    type Part = { [key: string]: Json };
    const edits: [string, string, number][] = [
      ["counts", "observed", 56000],
      ["referenceCounts", "days", 290],
      ["difference", "estimate", 11.5],
    ];
    for (const [part, key, value] of edits) {
      const copy = structuredClone(fixture) as { statements: { [part: string]: Part }[] };
      const first = copy.statements[0];
      if (first?.[part]) first[part] = { ...first[part], [key]: value };
      await place(`${JSON.stringify(copy, null, 2)}\n`);

      const { body } = await weather();

      expect({ available: body.available, reason: body.reason }).toEqual({
        available: false,
        reason: "registry_mismatch",
      });
    }
  });

  it("is served from the very bytes the registry pins, which the committed fixture is", () => {
    expect(createHash("sha256").update(fixtureBytes).digest("hex")).toBe(ENTRY.artefact?.sha256);
  });

  it("shows no statement while the registry's entry may not be shown", async () => {
    await place(fixtureBytes);
    const registry = readModelRegistry({
      ...MODEL_REGISTRY,
      entries: MODEL_REGISTRY.entries.map((entry) =>
        entry.id === "weather-delay" ? { ...entry, state: "not_shown", shows: [] } : entry,
      ),
    });

    const { body } = await weather(app(registry).app);

    expect(WeatherDelay.safeParse(body).success).toBe(true);
    expect(body.available).toBe(true);
    expect(body.statements).toEqual([]);
    expect((body.model as { state: string }).state).toBe("not_shown");
  });

  it("reads the newest version's entry, so a new entry without its artefact serves nothing", async () => {
    await place(fixtureBytes);
    const next = {
      ...ENTRY,
      version: 3,
      artefact: { ...ENTRY.artefact, path: "weather-delay/v3/weather-delay.json" },
    };
    const registry = readModelRegistry({
      ...MODEL_REGISTRY,
      entries: [...MODEL_REGISTRY.entries, next],
    });

    const { body } = await weather(app(registry).app);

    expect({ available: body.available, reason: body.reason }).toEqual({
      available: false,
      reason: "artefact_missing",
    });
    expect((body.model as { version: number }).version).toBe(3);
  });

  it("reads a replaced artefact at the next request", async () => {
    await place(fixtureBytes);
    const { app: target } = app();
    expect((await weather(target)).body.available).toBe(true);

    await place("{");

    expect((await weather(target)).body.reason).toBe("artefact_invalid");
  });

  it("parses an artefact once and answers from it until its bytes change", async () => {
    await place(fixtureBytes);
    const service = new ForecastService({
      registry: MODEL_REGISTRY,
      artefacts: new ArtefactFiles(root),
    });

    const first = await service.weatherDelay();

    expect(first?.available).toBe(true);
    expect(await service.weatherDelay()).toBe(first);
    await place(`${fixtureBytes.toString("utf8")} `);
    const changed = await service.weatherDelay();
    expect(changed).not.toBe(first);
    expect(changed?.reason).toBe("registry_mismatch");
  });

  it("counts requests against the client's limit", async () => {
    const forecasts = new ForecastService({ registry: MODEL_REGISTRY, artefacts: undefined });
    const target = createApp({
      forecasts,
      forecastsLimiter: fixedWindowLimiter({ limit: 2, windowMs: 60_000 }),
      logger: { error: () => undefined },
    });
    await target.request(TRACK_RECORD_PATH);
    await target.request(WEATHER_DELAY_PATH);

    const response = await target.request(TRACK_RECORD_PATH);

    expect(response.status).toBe(429);
    expect(FORECASTS_RATE_LIMIT).toBe(60);
  });
});

describe("GET /api/v1/forecasts/models", () => {
  it("lists the newest version of every producer with its gates, also without an artefact folder", async () => {
    const response = await app(MODEL_REGISTRY, null).app.request(FORECAST_MODELS_PATH);
    expect(response.status).toBe(200);
    const { models } = ForecastModels.parse(await response.json());
    const ids = new Set(MODEL_REGISTRY.entries.map((entry) => entry.id));
    expect(new Set(models.map((model) => model.id))).toEqual(ids);
    expect(models).toHaveLength(ids.size);
    for (const model of models) {
      const entry = registryEntry(model.id, model.version);
      expect(registryEntry(model.id, model.version + 1)).toBeNull();
      expect(model.gates).toEqual(entry?.gates);
      expect(model.state).toBe(entry?.state);
      expect(model.shown).toBe(entry?.shows.length);
    }
  });
});

describe("GET /api/v1/forecasts/track-record", () => {
  it("is collecting, each version of E1 with its one sentence and gates, and nothing else of it", async () => {
    const response = await createApp({ logger: { error: () => undefined } }).request(
      TRACK_RECORD_PATH,
    );
    const body = (await response.json()) as { [key: string]: Json };

    expect(response.status).toBe(200);
    expect(TrackRecord.safeParse(body).success).toBe(true);
    expect(Object.keys(body)).toEqual(["state", "producers"]);
    expect(body.state).toBe("collecting");
    const producers = body.producers as { [key: string]: Json }[];
    expect(producers.map((producer) => [producer.id, producer.version])).toEqual([
      ["e1", 2],
      ["e1", 1],
    ]);
    for (const producer of producers) {
      const entry = registryEntry(String(producer.id), Number(producer.version));
      expect(Object.keys(producer)).toEqual([
        "id",
        "version",
        "state",
        "gates",
        "sentence",
        "sources",
      ]);
      expect(producer.sentence).toBe(entry?.sentence);
      expect(producer.gates).toEqual(entry?.gates);
      expect(producer.state).toBe("collecting");
      expect((producer.sources as { id: string }[]).map((source) => source.id)).toEqual([
        "bahn-vorhersage",
      ]);
    }
    const registry = {
      producers: [registryEntry("e1", 2), registryEntry("e1", 1)],
    } as unknown as Json;
    for (const [path, value] of numbers(body)) {
      expect({ path, value: at(registry, path) }).toEqual({ path, value });
    }
    expect(JSON.stringify(body)).not.toMatch(/2025-10-27|2025-12-07|2025-04-19|e1\.bin/);
  });

  it("answers 503 rather than show a producer the registry allows while no score table exists", async () => {
    const e1 = registryEntry("e1", 1);
    if (!e1) throw new Error("no e1");
    const registry = readModelRegistry({
      ...MODEL_REGISTRY,
      entries: [
        ...MODEL_REGISTRY.entries.filter((entry) => entry.id !== "e1"),
        {
          ...e1,
          state: "may_be_shown",
          gates: e1.gates.map((gate) => ({ ...gate, result: "passed" })),
          shows: ["DE.regional.e1.1"],
        },
      ],
    });

    const response = await app(registry).app.request(TRACK_RECORD_PATH);

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "not_available" });
  });
});
