import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ActionPart, type ScreenAction } from "@gerlines/assistant-contract";
import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { RecordedStream } from "../src/recorded.ts";

const dir = fileURLToPath(new URL("../recorded/", import.meta.url));

/**
 * The world's database, read only: `WORLD_DATABASE_URL`, or `WORLD_DATABASE` (its name) with the
 * `POSTGRES_USER`, `POSTGRES_PASSWORD` and `POSTGRES_PORT` of the environment file. Without either
 * this file is skipped: the recordings can then only be checked for their form.
 */
function connection(): pg.ClientConfig | null {
  const env = process.env;
  if (env.WORLD_DATABASE_URL) return { connectionString: env.WORLD_DATABASE_URL };
  if (!env.WORLD_DATABASE) return null;
  return {
    host: "127.0.0.1",
    port: Number(env.POSTGRES_PORT || "5433"),
    user: env.POSTGRES_USER ?? "gerlines",
    password: env.POSTGRES_PASSWORD ?? "",
    database: env.WORLD_DATABASE,
  };
}

interface Named {
  readonly file: string;
  readonly id: string;
}

function idsOf(action: ScreenAction): { trains: string[]; stations: string[] } {
  switch (action.type) {
    case "openTrain":
      return { trains: [action.trainId], stations: [] };
    case "openStation":
      return { trains: [], stations: [action.stationId] };
    case "openJourney":
      return { trains: [], stations: [action.fromStationId, action.toStationId] };
    case "flyTo":
      return {
        trains: action.target.kind === "train" ? [action.target.trainId] : [],
        stations: action.target.kind === "station" ? [action.target.stationId] : [],
      };
    default:
      return { trains: [], stations: [] };
  }
}

function recordedIds(): { trains: Named[]; stations: Named[] } {
  const trains: Named[] = [];
  const stations: Named[] = [];
  for (const file of readdirSync(dir).filter((name) => name !== "index.json")) {
    const stream = RecordedStream.parse(JSON.parse(readFileSync(`${dir}${file}`, "utf8")));
    for (const chunk of stream.chunks as { type: string; data?: unknown }[]) {
      if (chunk.type !== "data-action") continue;
      const ids = idsOf(ActionPart.parse(chunk.data).action);
      trains.push(...ids.trains.map((id) => ({ file, id })));
      stations.push(...ids.stations.map((id) => ({ file, id })));
    }
  }
  return { trains, stations };
}

const config = connection();
const client = config === null ? null : new pg.Client(config);
let connected: Promise<unknown> | null = null;

async function missing(table: string, column: string, named: readonly Named[]): Promise<Named[]> {
  if (client === null) return [];
  connected ??= client.connect();
  await connected;
  const ids = [...new Set(named.map((item) => item.id))];
  const found = await client.query<{ id: string }>(
    `select ${column}::text as id from ${table} where ${column} = any($1::uuid[])`,
    [ids],
  );
  const known = new Set(found.rows.map((row) => row.id));
  return named.filter((item) => !known.has(item.id));
}

afterAll(async () => {
  await connected;
  await client?.end();
});

describe.skipIf(config === null)("the ids in the recordings and the world's database", () => {
  const ids = recordedIds();

  it("finds screen actions to check", () => {
    expect(ids.trains.length + ids.stations.length).toBeGreaterThan(0);
  });

  it("knows every station a recording opens or flies to", async () => {
    expect(await missing("stop_place", "stop_place_id", ids.stations)).toEqual([]);
  });

  it("knows every train a recording opens or flies to", async () => {
    expect(await missing("trip_instance", "trip_instance_id", ids.trains)).toEqual([]);
  });

  it("would fail for an id the world does not hold", async () => {
    const invented = [{ file: "none", id: "00000000-0000-4000-8000-000000000000" }];
    expect(await missing("stop_place", "stop_place_id", invented)).toEqual(invented);
    expect(await missing("trip_instance", "trip_instance_id", invented)).toEqual(invented);
  });
});
