import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import {
  createDatabase,
  type DB,
  migrateUp,
  redactDatabaseUrl,
  resolveDatabaseUrl,
  withDatabase,
} from "@gerlines/db";
import type { Kysely } from "kysely";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { zip } from "../../realtime/zip.test-support.ts";
import { PayloadStore } from "../../storage/payload-store.ts";
import { warningCommands } from "./commands.ts";
import { parseRecordedWarnings } from "./parse.ts";
import { warningFingerprints, warningsReport } from "./report.ts";
import { readZip } from "./zip.ts";

const serverUrl = resolveDatabaseUrl(process.env);
const required =
  process.env.GERLINES_DB_TESTS === "required" || ["1", "true"].includes(process.env.CI ?? "");

async function reachable(): Promise<boolean> {
  const client = new pg.Client({ connectionString: serverUrl, connectionTimeoutMillis: 3_000 });
  try {
    await client.connect();
    return true;
  } catch (error) {
    const code = (error as { code?: string }).code ?? "";
    if (
      ["ECONNREFUSED", "ETIMEDOUT", "EHOSTUNREACH"].includes(code) ||
      /timeout/i.test(String(error))
    )
      return false;
    throw error;
  } finally {
    await client.end().catch(() => undefined);
  }
}

const available = await reachable();
if (!available && required) {
  throw new Error(
    `database ${redactDatabaseUrl(serverUrl)} is not reachable and database tests are required`,
  );
}

const FIXTURES = new URL("../../../test/fixtures/warnings/", import.meta.url);
const POLICE = new URL(
  "../../../test/fixtures/hazards/nina-police-mapdata-synthetic.json",
  import.meta.url,
);

const ALERT = "2.49.0.0.276.0.DWD.PVW.1794521580000.ce382b82-9519-4cd7-874f-019039f94a11";
const UPDATE_1 = "2.49.0.0.276.0.DWD.PVW.1794522660000.8d38dbb5-da40-483d-adf2-799b2da32431";
const UPDATE_2 = "2.49.0.0.276.0.DWD.PVW.1794522660000.3695a012-7a18-4574-8ad4-a0f966bb78dd";
const NINA_EXPIRED = "mow.DE-BY-N-SE137-20261112-166-000";

const RUNS: Readonly<Record<string, string>> = {
  "dwd-cap-warnings-de": "0199f000-0000-7000-8000-000000000131",
  "dwd-cap-warnings-en": "0199f000-0000-7000-8000-000000000132",
  "nina-mowas-map": "0199f000-0000-7000-8000-000000000133",
  "nina-police-map": "0199f000-0000-7000-8000-000000000134",
  "lhp-flood-alerts": "0199f000-0000-7000-8000-000000000135",
};

const URLS: Readonly<Record<string, string>> = {
  "dwd-cap-warnings-de":
    "https://opendata.dwd.de/weather/alerts/cap/COMMUNEUNION_DWD_STAT/Z_CAP_C_EDZW_LATEST_PVW_STATUS_PREMIUMDWD_COMMUNEUNION_DE.zip",
  "dwd-cap-warnings-en":
    "https://opendata.dwd.de/weather/alerts/cap/COMMUNEUNION_DWD_STAT/Z_CAP_C_EDZW_LATEST_PVW_STATUS_PREMIUMDWD_COMMUNEUNION_EN.zip",
  "nina-mowas-map": "https://warnung.bund.de/api31/mowas/mapData.json",
  "nina-police-map": "https://warnung.bund.de/api31/police/mapData.json",
  "lhp-flood-alerts": "https://api.hochwasserzentralen.de/public/v1/data/alerts?format=geojson",
};

/** The fixtures as the recorder stores them: source, observed time, payload. */
const RECORDED: readonly [string, string, string | Buffer][] = [
  ["nina-police-map", "2026-11-12T18:00:00.000Z", "police"],
  ["nina-mowas-map", "2026-11-12T19:01:35.710Z", "nina-mowas-mapdata-20261112T190135Z.json"],
  ["nina-police-map", "2026-11-12T20:00:00.000Z", Buffer.from("[]")],
  ["nina-mowas-map", "2026-11-12T20:17:23.870Z", "nina-mowas-mapdata-20261112T201723Z.json"],
  ["lhp-flood-alerts", "2026-11-12T21:00:00.000Z", "lhp-alerts-api-example.geojson"],
  ["dwd-cap-warnings-de", "2026-11-12T22:16:05.746Z", "dwd-cap-de-thunderstorm-alert.zip"],
  ["dwd-cap-warnings-en", "2026-11-12T22:16:37.765Z", "dwd-cap-en-thunderstorm-alert.zip"],
  ["dwd-cap-warnings-de", "2026-11-12T22:31:06.125Z", "dwd-cap-de-thunderstorm-update.zip"],
  ["dwd-cap-warnings-en", "2026-11-12T22:31:39.046Z", "dwd-cap-en-thunderstorm-update.zip"],
  ["lhp-flood-alerts", "2026-11-12T22:34:10.953Z", "lhp-alerts-20261112T223410Z.geojson"],
  ["dwd-cap-warnings-de", "2026-11-12T23:30:00.000Z", "dwd-cap-empty.zip"],
  ["dwd-cap-warnings-en", "2026-11-12T23:30:30.000Z", "dwd-cap-empty.zip"],
];

/** The members of a recorded archive in another archive (deflated again, without dates), with their CRC-32. */
function rezip(body: Buffer): Buffer {
  const members = readZip(body);
  const archive = zip(members);
  let at = archive.readUInt32LE(archive.length - 22 + 16);
  for (const member of members) {
    archive.writeUInt32LE(crc32(member.data), at + 16);
    at += 46 + Buffer.byteLength(member.name);
  }
  return archive;
}

async function payloadOf(item: string | Buffer): Promise<Buffer> {
  if (Buffer.isBuffer(item)) return item;
  return readFile(item === "police" ? POLICE : new URL(item, FIXTURES));
}

async function record(
  root: string,
  items: readonly [string, string, string | Buffer][] = RECORDED,
): Promise<void> {
  const stores = new Map<string, PayloadStore>();
  for (const [source, at, item] of items) {
    const store =
      stores.get(source) ??
      new PayloadStore({
        root,
        source,
        writer: "live",
        period: "day",
        contentType: source.startsWith("dwd") ? "application/zip" : "application/json",
      });
    stores.set(source, store);
    const payload = await payloadOf(item);
    await store.storePayload(
      {
        v: 1,
        type: "fetch",
        source,
        run: RUNS[source] as string,
        writer: "live",
        url: URLS[source] as string,
        method: "GET",
        startedAt: at,
        observedAt: at,
        durationMs: 50,
        status: 200,
        headers: {},
      },
      payload,
      createHash("sha256").update(payload).digest("hex"),
      Date.parse(at),
    );
  }
  for (const store of stores.values()) await store.close();
}

const at = (iso: string): number => Date.parse(iso);
const WINDOW = { from: at("2026-11-12T18:00:00Z"), to: at("2026-11-13T00:00:00Z") };
const SPLIT = at("2026-11-12T22:20:00Z");
const NOW = at("2026-11-13T01:00:00Z");

describe.skipIf(!available)("warnings parse against a throwaway database", () => {
  const name = `gerlines_test_${randomBytes(6).toString("hex")}`;
  const databaseUrl = withDatabase(serverUrl, name);
  let admin: pg.Client;
  let db: Kysely<DB>;
  let root: string;
  const options = () => ({ root, ...WINDOW, now: NOW });

  const rows = async <T>(text: string, values: unknown[] = []): Promise<T[]> => {
    const client = new pg.Client({ connectionString: databaseUrl });
    await client.connect();
    try {
      return (await client.query(text, values)).rows as T[];
    } finally {
      await client.end();
    }
  };

  const version = async (messageId: string) =>
    (
      await rows<{
        id: string;
        known_at: Date;
        closed_at: Date | null;
        closed_reason: string | null;
        closed_by: string | null;
        display: string;
        police: boolean;
        geom: string | null;
      }>(
        `SELECT warning_version_id AS id, known_at, closed_at, closed_reason, closed_by, display, police,
                ST_GeometryType(geom) AS geom
           FROM warning_version WHERE message_id = $1`,
        [messageId],
      )
    )[0];

  const inForce = async (moment: string, asOf?: string) =>
    (
      await rows<{ message_id: string }>(
        `SELECT message_id FROM warning_versions_in_force($1, $2) WHERE feed = 'dwd_cap' ORDER BY 1`,
        [moment, asOf ?? null],
      )
    ).map((row) => row.message_id);

  const clear = () =>
    rows(
      `TRUNCATE warning_version CASCADE; DELETE FROM signal_payload WHERE producer = 'signals.warnings@1'`,
    );

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: serverUrl });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${admin.escapeIdentifier(name)} TEMPLATE template0`);
    await migrateUp({ databaseUrl, lockWaitMs: 10_000 });
    db = createDatabase({
      databaseUrl,
      applicationName: "gerlines-warnings-test",
      maxConnections: 2,
    });
    root = await mkdtemp(join(tmpdir(), "gerlines-warnings-"));
    await record(root);
  });

  afterAll(async () => {
    await db?.destroy();
    await admin?.query(`DROP DATABASE IF EXISTS ${admin.escapeIdentifier(name)} WITH (FORCE)`);
    await admin?.end();
    await rm(root, { recursive: true, force: true });
  });

  it("marks no payload read when the run dies between its rows and the payload log", async () => {
    await expect(
      parseRecordedWarnings(db, {
        ...options(),
        afterRows: async () => {
          throw new Error("killed between the rows and the payload log");
        },
      }),
    ).rejects.toThrow(/killed between/);
    const [counts] = await rows<{ versions: number; payloads: number }>(
      `SELECT (SELECT count(*) FROM warning_version)::int AS versions,
              (SELECT count(*) FROM signal_payload)::int AS payloads`,
    );
    expect(counts).toEqual({ versions: 0, payloads: 0 });
  });

  it("parses the window twice into identical rows", async () => {
    const first = await parseRecordedWarnings(db, options());
    expect(first.failedPayloads).toBe(0);
    expect(first.payloads).toEqual({
      "dwd-cap-warnings-de": 3,
      "dwd-cap-warnings-en": 3,
      "lhp-flood-alerts": 2,
      "nina-mowas-map": 2,
      "nina-police-map": 2,
    });
    const digests = await warningFingerprints(db);
    const [processed] = await rows<{ at: Date }>(
      `SELECT max(processed_at) AS at FROM signal_payload`,
    );
    const second = await parseRecordedWarnings(db, options());
    expect(second).toEqual(first);
    expect(await warningFingerprints(db)).toEqual(digests);
    const [again] = await rows<{ at: Date }>(`SELECT max(processed_at) AS at FROM signal_payload`);
    expect(again?.at).toEqual(processed?.at);
  });

  it("chains the alert to the updates that replace it and closes them when they leave the feed", async () => {
    const alert = await version(ALERT);
    expect(alert).toMatchObject({
      known_at: new Date("2026-11-12T22:16:05.746Z"),
      closed_at: new Date("2026-11-12T22:31:06.125Z"),
      closed_reason: "updated",
      closed_by: UPDATE_2,
      display: "show",
      police: false,
    });
    for (const id of [UPDATE_1, UPDATE_2]) {
      expect(await version(id)).toMatchObject({
        known_at: new Date("2026-11-12T22:31:06.125Z"),
        closed_at: new Date("2026-11-12T23:30:30.000Z"),
        closed_reason: "vanished",
        closed_by: null,
      });
    }
    expect(await version(NINA_EXPIRED)).toMatchObject({
      closed_at: new Date("2026-11-12T20:17:23.870Z"),
      closed_reason: "expired",
    });
    expect(await version("BY_577")).toMatchObject({
      geom: "ST_Polygon",
      closed_at: new Date("2026-11-12T22:34:10.953Z"),
      closed_reason: "vanished",
    });
    const report = await warningsReport(db, new Date(WINDOW.from), new Date(WINDOW.to));
    expect(report.chains).toEqual({ referencing: 2, references: 2, resolved: 2, missing: [] });
    expect(report.dwdLanguages).toEqual({ "dwd-cap-warnings-de + dwd-cap-warnings-en": 3 });
    expect(report.seenAfterClosure).toBe(0);
  });

  it("returns a version only from the instant it was observed and until it was closed", async () => {
    expect(await inForce("2026-11-12T22:20:00Z")).toEqual([]);
    expect(await inForce("2026-11-12T22:35:00Z")).toEqual([UPDATE_2]);
    expect(await inForce("2026-11-12T22:50:00Z")).toEqual([UPDATE_2, UPDATE_1]);
    expect(await inForce("2026-11-12T22:50:00Z", "2026-11-12T22:20:00Z")).toEqual([ALERT]);
    expect(await inForce("2026-11-12T22:31:00Z", "2026-11-12T22:31:00Z")).toEqual([ALERT]);
    expect(await inForce("2026-11-12T23:45:00Z")).toEqual([]);
  });

  it("returns what was in force at an instant as known later, the later known update included", async () => {
    expect(await inForce("2026-11-12T22:35:00Z", "2026-11-12T23:00:00Z")).toEqual([UPDATE_2]);
    expect(await inForce("2026-11-12T22:31:00Z", "2026-11-12T23:00:00Z")).toEqual([
      ALERT,
      UPDATE_2,
    ]);
    expect(await inForce("2026-11-12T22:29:00Z", "2026-11-12T23:00:00Z")).toEqual([]);
    expect(await inForce("2026-11-12T23:45:00Z", "2026-11-13T01:00:00Z")).toEqual([]);
  });

  it("keeps every text exactly as issued with its source line", async () => {
    const xml = readZip(
      await readFile(new URL("dwd-cap-de-thunderstorm-alert.zip", FIXTURES)),
    )[0]?.data.toString("utf8");
    const description = /<description>([\s\S]*?)<\/description>/.exec(xml ?? "")?.[1];
    const instruction = /<instruction>([\s\S]*?)<\/instruction>/.exec(xml ?? "")?.[1];
    const texts = await rows<{
      language: string;
      description: string;
      instruction: string;
      source_line: string;
    }>(
      `SELECT s.language, s.description, s.instruction, s.source_line FROM warning_text_shown s
        WHERE s.message_id = $1 ORDER BY s.language`,
      [ALERT],
    );
    expect(texts.map((text) => [text.language, text.source_line])).toEqual([
      ["de-DE", "Quelle: Deutscher Wetterdienst"],
      ["en", "Quelle: Deutscher Wetterdienst"],
    ]);
    expect(texts[0]?.description).toBe(description);
    expect(texts[0]?.instruction).toBe(instruction);
    const nina = JSON.parse(
      (await readFile(new URL("nina-mowas-mapdata-20261112T190135Z.json", FIXTURES))).toString(
        "utf8",
      ),
    ) as { id: string; i18nTitle: Record<string, string> }[];
    const titles = await rows<{ message_id: string; language: string; headline: string }>(
      `SELECT v.message_id, t.language, t.headline FROM warning_text t JOIN warning_version v USING (warning_version_id)
        WHERE v.feed = 'nina_mowas'`,
    );
    for (const item of nina) {
      for (const [language, title] of Object.entries(item.i18nTitle)) {
        expect(
          titles.find((t) => t.message_id === item.id && t.language === language),
        ).toMatchObject({ headline: title });
      }
    }
    const shown = await rows<{ n: number }>(
      `SELECT count(*)::int AS n FROM warning_text_shown WHERE feed IN ('nina_mowas', 'nina_police')`,
    );
    expect(shown[0]?.n).toBe(0);
    const [flood] = await rows<{ source_updated_at: Date; source_line: string }>(
      `SELECT source_updated_at, source_line FROM warning_text_shown WHERE message_id = 'BY_577'`,
    );
    expect(flood).toEqual({
      source_updated_at: new Date("2024-10-04T21:03:16Z"),
      source_line: "Datenquelle: www.hochwasserzentralen.de",
    });
  });

  it("stores police warnings flagged, never joins them to places and deletes their texts with the warning", async () => {
    const police = await version("pol.DE-XX-TEST-0001");
    expect(police).toMatchObject({
      police: true,
      display: "facts_link",
      closed_reason: "vanished",
    });
    const [texts] = await rows<{ n: number }>(
      `SELECT count(*)::int AS n FROM warning_text WHERE warning_version_id = $1`,
      [police?.id],
    );
    expect(texts?.n).toBe(0);
    await expect(
      rows(
        `INSERT INTO warning_area (warning_version_id, area_kind, area_id) VALUES ($1, 'municipality', 801054168)`,
        [police?.id],
      ),
    ).rejects.toThrow(/never joined to places/);
  });

  it("reads the warnings of a stop place through its cells, near cells, heights and the LHP area", async () => {
    const [cell] = await rows<{ area_id: number }>(
      `SELECT area_id FROM warning_area a JOIN warning_version v USING (warning_version_id)
        WHERE v.message_id = $1 ORDER BY area_id LIMIT 1`,
      [UPDATE_2],
    );
    const id = cell?.area_id as number;
    const place = (n: number) => `00000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
    await rows(`
      SET session_replication_role = replica;
      INSERT INTO stop_place (stop_place_id, name, name_source_id, geom, geom_source_id) VALUES
        ('${place(1)}', 'Inside low', 'test', ST_SetSRID(ST_MakePoint(8, 54), 4326), 'test'),
        ('${place(2)}', 'Near', 'test', ST_SetSRID(ST_MakePoint(8, 54), 4326), 'test'),
        ('${place(3)}', 'Inside high', 'test', ST_SetSRID(ST_MakePoint(8, 54), 4326), 'test'),
        ('${place(4)}', 'Inside without height', 'test', ST_SetSRID(ST_MakePoint(8, 54), 4326), 'test'),
        ('${place(5)}', 'In the flood area', 'test', ST_SetSRID(ST_MakePoint(10.9, 49.05), 4326), 'test'),
        ('${place(6)}', 'At exactly 800 m', 'test', ST_SetSRID(ST_MakePoint(8, 54), 4326), 'test'),
        ('${place(7)}', 'At 799.99 m', 'test', ST_SetSRID(ST_MakePoint(8, 54), 4326), 'test');
      INSERT INTO area_place (feed_version_id, stop_place_id, area_kind, area_id, relation, cells_covering,
        distance_m, border_m) VALUES
        (1, '${place(1)}', 'municipality', ${id}, 'inside', 1, 0, 900),
        (1, '${place(2)}', 'municipality', ${id}, 'near', 0, 120, 120),
        (1, '${place(3)}', 'municipality', ${id}, 'inside', 1, 0, 400),
        (1, '${place(4)}', 'municipality', ${id}, 'inside', 1, 0, 400),
        (1, '${place(5)}', 'land', 909000000, 'inside', 1, 0, 50000),
        (1, '${place(6)}', 'municipality', ${id}, 'inside', 1, 0, 400),
        (1, '${place(7)}', 'municipality', ${id}, 'inside', 1, 0, 400);
      INSERT INTO stop_place_height (feed_version_id, stop_place_id, height_m, elevation_source, elevation_sha256)
        VALUES (1, '${place(1)}', 100, 'test', repeat('0', 64)), (1, '${place(2)}', 120, 'test', repeat('0', 64)),
               (1, '${place(3)}', 900, 'test', repeat('0', 64)), (1, '${place(6)}', 800, 'test', repeat('0', 64)),
               (1, '${place(7)}', 799.99, 'test', repeat('0', 64));
      INSERT INTO warning_version (warning_version_id, feed, source_id, message_id, variant, msg_type, status,
        onset_at, expires_at, police, display, licence, attribution, known_at, last_seen_at, first_raw_object_id,
        producer)
      SELECT '00000000-0000-5000-8000-000000000099', 'dwd_cap', source_id, 'test.ice.above.800', '0000000000000000',
        'Alert', 'Actual', '2026-11-12T22:00:00Z', '2026-11-13T06:00:00Z', false, 'show', 'CC-BY-4.0',
        'Source: Deutscher Wetterdienst', '2026-11-12T21:00:00Z', '2026-11-12T21:00:00Z', first_raw_object_id,
        'signals.warnings@1'
        FROM warning_version WHERE message_id = '${UPDATE_2}';
      INSERT INTO warning_area (warning_version_id, area_kind, area_id, altitude_ft, ceiling_ft)
        VALUES ('00000000-0000-5000-8000-000000000099', 'municipality', ${id}, 2624.67192, 9842.5197);
      SET session_replication_role = origin;`);
    const read = async (moment: string) =>
      (
        await rows<{ name: string; message_id: string; relation: string; height_rule: string }>(
          `SELECT p.name, v.message_id, w.relation, w.height_rule FROM stop_place_warnings(1, $1) w
             JOIN stop_place p USING (stop_place_id) JOIN warning_version v USING (warning_version_id)
            ORDER BY 1, 2`,
          [moment],
        )
      ).map(
        (row) =>
          `${row.name} ${row.message_id === UPDATE_2 ? "U2" : row.message_id} ${row.relation} ${row.height_rule}`,
      );
    expect(await read("2026-11-12T22:35:00Z")).toEqual([
      "At 799.99 m U2 inside no_limit",
      "At 799.99 m test.ice.above.800 inside outside",
      "At exactly 800 m U2 inside no_limit",
      "At exactly 800 m test.ice.above.800 inside inside",
      "Inside high U2 inside no_limit",
      "Inside high test.ice.above.800 inside inside",
      "Inside low U2 inside no_limit",
      "Inside low test.ice.above.800 inside outside",
      "Inside without height U2 inside no_limit",
      "Inside without height test.ice.above.800 inside no_height",
      "Near U2 near no_limit",
      "Near test.ice.above.800 near outside",
    ]);
    expect(await read("2026-11-12T21:30:00Z")).toEqual([
      "In the flood area BY_577 region no_limit",
    ]);
    expect(await read("2026-11-12T20:30:00Z")).toEqual([]);
  });

  it("ends a window parsed in two halves with the rows of one run over the whole", async () => {
    await clear();
    await parseRecordedWarnings(db, options());
    const whole = await warningFingerprints(db);
    await clear();
    const first = await parseRecordedWarnings(db, { ...options(), to: SPLIT });
    const second = await parseRecordedWarnings(db, { ...options(), from: SPLIT });
    expect(second.seedPayloads).toBeGreaterThan(0);
    expect(first.failedPayloads + second.failedPayloads).toBe(0);
    expect(await warningFingerprints(db)).toEqual(whole);
  });

  it("refuses a window earlier than payloads already read, unless told to parse it anyway", async () => {
    await clear();
    await parseRecordedWarnings(db, { ...options(), from: SPLIT });
    await expect(parseRecordedWarnings(db, { ...options(), to: SPLIT })).rejects.toThrow(
      /payload log already holds payloads observed after this window \(.*\): windows are parsed in order/,
    );
    const [before] = await rows<{ n: number }>(
      `SELECT count(*)::int AS n FROM signal_payload WHERE observed_at < $1`,
      [new Date(SPLIT)],
    );
    expect(before?.n).toBe(0);
    const early = await parseRecordedWarnings(db, {
      ...options(),
      to: SPLIT,
      allowEarlierWindow: true,
    });
    expect(early.failedPayloads).toBe(0);
    const [after] = await rows<{ n: number }>(
      `SELECT count(*)::int AS n FROM signal_payload WHERE observed_at < $1`,
      [new Date(SPLIT)],
    );
    expect(after?.n).toBeGreaterThan(0);
    await clear();
  });

  it("closes what left a slow feed between two runs more than six hours apart", async () => {
    const slow = await mkdtemp(join(tmpdir(), "gerlines-warnings-slow-"));
    try {
      const first = await readFile(new URL("nina-mowas-mapdata-20261112T190135Z.json", FIXTURES));
      const items = JSON.parse(first.toString("utf8")) as { id: string }[];
      const gone = "mow.DE-BW-HN-W282-20261112-000";
      const without = Buffer.from(JSON.stringify(items.filter((item) => item.id !== gone)));
      await record(slow, [
        ["nina-mowas-map", "2026-11-20T19:01:35.710Z", first],
        ["nina-police-map", "2026-11-20T19:01:38.000Z", "police"],
        ["nina-mowas-map", "2026-11-21T02:17:23.870Z", without],
        ["nina-police-map", "2026-11-21T02:20:00.000Z", Buffer.from("[]")],
      ]);
      await clear();
      await rows(`DELETE FROM raw_object WHERE source_id IN ('nina-mowas-map', 'nina-police-map')`);
      const runs = [
        ["2026-11-20T19:00:00Z", "2026-11-21T02:00:00Z"],
        ["2026-11-21T02:00:00Z", "2026-11-21T03:00:00Z"],
      ];
      const reports = [];
      for (const [from, to] of runs) {
        reports.push(
          await parseRecordedWarnings(db, {
            root: slow,
            from: at(from as string),
            to: at(to as string),
            now: at("2026-11-21T03:00:00Z"),
          }),
        );
      }
      expect(reports[1]?.seedPayloads).toBeGreaterThan(0);
      expect(await version(gone)).toMatchObject({
        closed_at: new Date("2026-11-21T02:17:23.870Z"),
        closed_reason: "vanished",
      });
      const police = await version("pol.DE-XX-TEST-0001");
      expect(police).toMatchObject({
        closed_at: new Date("2026-11-21T02:20:00.000Z"),
        closed_reason: "vanished",
      });
      const [texts] = await rows<{ n: number }>(
        `SELECT count(*)::int AS n FROM warning_text WHERE warning_version_id = $1`,
        [police?.id],
      );
      expect(texts?.n).toBe(0);
      const whole = await warningFingerprints(db);
      await clear();
      await parseRecordedWarnings(db, {
        root: slow,
        from: at("2026-11-20T19:00:00Z"),
        to: at("2026-11-21T03:00:00Z"),
        now: at("2026-11-21T03:00:00Z"),
      });
      expect(await warningFingerprints(db)).toEqual(whole);
    } finally {
      await clear();
      await rows(`DELETE FROM raw_object WHERE source_id IN ('nina-mowas-map', 'nina-police-map')`);
      await rm(slow, { recursive: true, force: true });
    }
  });

  it("closes nothing for an empty German archive between full snapshots of both languages", async () => {
    const bad = await mkdtemp(join(tmpdir(), "gerlines-warnings-bad-"));
    try {
      const six = await readFile(new URL("dwd-cap-de-20261112T2251-six.zip", FIXTURES));
      const sixEn = await readFile(new URL("dwd-cap-en-20261112T2251-six.zip", FIXTURES));
      const empty = await readFile(new URL("dwd-cap-empty.zip", FIXTURES));
      await record(bad, [
        ["dwd-cap-warnings-de", "2026-11-14T22:51:09.468Z", six],
        ["dwd-cap-warnings-en", "2026-11-14T22:51:39.693Z", sixEn],
        ["dwd-cap-warnings-de", "2026-11-14T22:56:00.000Z", empty],
        ["dwd-cap-warnings-de", "2026-11-14T23:01:00.000Z", six],
        ["dwd-cap-warnings-en", "2026-11-14T23:01:30.000Z", sixEn],
      ]);
      await clear();
      await rows(`DELETE FROM raw_object WHERE source_id LIKE 'dwd-cap-warnings-%'`);
      const window = {
        root: bad,
        from: at("2026-11-14T22:50:00Z"),
        to: at("2026-11-14T23:05:00Z"),
        now: NOW,
      };
      const report = await parseRecordedWarnings(db, window);
      expect(report.failedPayloads).toBe(1);
      expect(report.failures[0]).toMatch(/implausible snapshot: it drops 6 of 6 open messages/);
      expect(report.closures).toEqual({});
      expect(report.implausible).toEqual({ refused: 1, confirmed: 0, superseded: 1 });
      expect(report.failures[0]).toMatch(/superseded by the fetch of 2026-11-14T23:01:00.000Z/);
      const [inForce] = await rows<{ n: number }>(
        `SELECT count(*)::int AS n FROM warning_versions_in_force('2026-11-14T23:04:00Z')`,
      );
      expect(inForce?.n).toBe(6);
      const [closed] = await rows<{ n: number }>(
        `SELECT count(*)::int AS n FROM warning_version WHERE closed_at IS NOT NULL`,
      );
      expect(closed?.n).toBe(0);
      const whole = await warningFingerprints(db);
      await clear();
      await parseRecordedWarnings(db, { ...window, to: at("2026-11-14T22:58:00Z") });
      await parseRecordedWarnings(db, { ...window, from: at("2026-11-14T22:58:00Z") });
      expect(await warningFingerprints(db)).toEqual(whole);
    } finally {
      await clear();
      await rows(`DELETE FROM raw_object WHERE source_id LIKE 'dwd-cap-warnings-%'`);
      await rm(bad, { recursive: true, force: true });
    }
  });

  it("reopens a version a later run sees again, with the gap and one row", async () => {
    const back = await mkdtemp(join(tmpdir(), "gerlines-warnings-back-"));
    try {
      const alert = await readFile(new URL("dwd-cap-de-thunderstorm-alert.zip", FIXTURES));
      const empty = await readFile(new URL("dwd-cap-empty.zip", FIXTURES));
      await record(back, [
        ["dwd-cap-warnings-de", "2026-11-12T22:16:05.746Z", alert],
        ["dwd-cap-warnings-de", "2026-11-12T22:21:05.000Z", empty],
        ["dwd-cap-warnings-de", "2026-11-12T22:26:05.000Z", alert],
      ]);
      await clear();
      await rows(`DELETE FROM raw_object WHERE source_id LIKE 'dwd-cap-warnings-%'`);
      const window = {
        root: back,
        from: at("2026-11-12T22:10:00Z"),
        to: at("2026-11-12T22:30:00Z"),
        now: NOW,
      };
      await parseRecordedWarnings(db, { ...window, to: at("2026-11-12T22:23:00Z") });
      expect(await version(ALERT)).toMatchObject({
        closed_at: new Date("2026-11-12T22:21:05.000Z"),
        closed_reason: "vanished",
      });
      const second = await parseRecordedWarnings(db, {
        ...window,
        from: at("2026-11-12T22:23:00Z"),
      });
      expect(second.reopened).toBe(1);
      expect(await version(ALERT)).toMatchObject({ closed_at: null });
      const gaps = await rows<{ closed_at: Date; reopened_at: Date; closed_reason: string }>(
        `SELECT closed_at, reopened_at, closed_reason FROM warning_gap`,
      );
      expect(gaps).toEqual([
        {
          closed_at: new Date("2026-11-12T22:21:05.000Z"),
          reopened_at: new Date("2026-11-12T22:26:05.000Z"),
          closed_reason: "vanished",
        },
      ]);
      expect(await inForce("2026-11-12T22:40:00Z")).toEqual([ALERT]);
      expect(await inForce("2026-11-12T22:40:00Z", "2026-11-12T22:22:00Z")).toEqual([]);
      const [count] = await rows<{ n: number }>(`SELECT count(*)::int AS n FROM warning_version`);
      expect(count?.n).toBe(1);
      const split = await warningFingerprints(db);
      await parseRecordedWarnings(db, { ...window, from: at("2026-11-12T22:23:00Z") });
      expect(await warningFingerprints(db)).toEqual(split);
      await clear();
      await parseRecordedWarnings(db, window);
      expect(await warningFingerprints(db)).toEqual(split);
    } finally {
      await clear();
      await rows(`DELETE FROM raw_object WHERE source_id LIKE 'dwd-cap-warnings-%'`);
      await rm(back, { recursive: true, force: true });
    }
  });

  it("rewrites a refused payload as read once the next fetch confirms it, in one run or two", async () => {
    const mass = await mkdtemp(join(tmpdir(), "gerlines-warnings-mass-"));
    try {
      const full = await readFile(new URL("nina-mowas-mapdata-20261112T190135Z.json", FIXTURES));
      await record(mass, [
        ["nina-mowas-map", "2026-11-12T19:01:35.710Z", full],
        ["nina-mowas-map", "2026-11-12T19:06:35.000Z", Buffer.from("[]")],
        ["nina-mowas-map", "2026-11-12T19:11:35.000Z", Buffer.from("[]")],
      ]);
      await clear();
      await rows(`DELETE FROM raw_object WHERE source_id = 'nina-mowas-map'`);
      const window = {
        root: mass,
        from: at("2026-11-12T19:00:00Z"),
        to: at("2026-11-12T19:20:00Z"),
        now: NOW,
      };
      const report = await parseRecordedWarnings(db, window);
      expect(report.implausible).toEqual({ refused: 1, confirmed: 1, superseded: 0 });
      expect(report.failedPayloads).toBe(0);
      expect(report.failures).toEqual([]);
      expect(report.payloads).toEqual({ "nina-mowas-map": 2 });
      const payloadRows = () =>
        rows<{ observed_at: Date; error: string | null; counts: Record<string, number> }>(
          `SELECT observed_at, error, counts FROM signal_payload WHERE source_id = 'nina-mowas-map'
            ORDER BY observed_at`,
        );
      const [, refused] = await payloadRows();
      expect(refused).toMatchObject({
        observed_at: new Date("2026-11-12T19:06:35.000Z"),
        error: null,
        counts: { confirmedAt: at("2026-11-12T19:11:35.000Z"), dropped: 8, vanished: 8 },
      });
      const closed = await rows<{ n: number }>(
        `SELECT count(*)::int AS n FROM warning_version WHERE closed_at = '2026-11-12T19:11:35Z'`,
      );
      expect(closed[0]?.n).toBe(8);
      const whole = await warningFingerprints(db);
      await clear();
      const first = await parseRecordedWarnings(db, { ...window, to: at("2026-11-12T19:08:00Z") });
      expect(first.failedPayloads).toBe(1);
      expect((await payloadRows())[1]?.error).toMatch(/implausible snapshot/);
      const second = await parseRecordedWarnings(db, {
        ...window,
        from: at("2026-11-12T19:08:00Z"),
      });
      expect(second.failedPayloads).toBe(0);
      expect(second.implausible).toEqual({ refused: 0, confirmed: 1, superseded: 0 });
      expect(await warningFingerprints(db)).toEqual(whole);
    } finally {
      await clear();
      await rows(`DELETE FROM raw_object WHERE source_id = 'nina-mowas-map'`);
      await rm(mass, { recursive: true, force: true });
    }
  });

  it("confirms a real ending when the next snapshots bring only new messages (invented ids)", async () => {
    const ending = await mkdtemp(join(tmpdir(), "gerlines-warnings-ending-"));
    const before = process.env.RECORDINGS_DIR;
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      const full = await readFile(new URL("nina-mowas-mapdata-20261112T190135Z.json", FIXTURES));
      const [first] = JSON.parse(full.toString("utf8")) as Record<string, unknown>[];
      const fresh = (count: number) =>
        Buffer.from(
          JSON.stringify(
            Array.from({ length: count }, (_, i) => ({
              ...first,
              id: `mow.invented-0123456789abcdef-${i + 1}`,
            })),
          ),
        );
      await record(ending, [
        ["nina-mowas-map", "2026-11-12T19:01:35.710Z", full],
        ["nina-mowas-map", "2026-11-12T19:06:35.000Z", Buffer.from("[]")],
        ["nina-mowas-map", "2026-11-12T19:11:35.000Z", fresh(1)],
        ["nina-mowas-map", "2026-11-12T19:16:35.000Z", fresh(2)],
        ["nina-mowas-map", "2026-11-12T19:21:35.000Z", fresh(3)],
      ]);
      await clear();
      await rows(`DELETE FROM raw_object WHERE source_id = 'nina-mowas-map'`);
      const window = {
        root: ending,
        from: at("2026-11-12T19:00:00Z"),
        to: at("2026-11-12T19:30:00Z"),
        now: NOW,
      };
      const report = await parseRecordedWarnings(db, window);
      expect(report.failedPayloads).toBe(0);
      expect(report.implausible).toEqual({ refused: 1, confirmed: 1, superseded: 0 });
      const [refused] = await rows<{ error: string | null; counts: Record<string, number> }>(
        `SELECT error, counts FROM signal_payload WHERE observed_at = '2026-11-12T19:06:35Z'`,
      );
      expect(refused).toMatchObject({
        error: null,
        counts: { confirmedAt: at("2026-11-12T19:11:35.000Z"), dropped: 8 },
      });
      const open = await rows<{ message_id: string }>(
        `SELECT message_id FROM warning_version WHERE closed_at IS NULL ORDER BY 1`,
      );
      expect(open.map((row) => row.message_id)).toEqual(
        [1, 2, 3].map((n) => `mow.invented-0123456789abcdef-${n}`),
      );
      const [closed] = await rows<{ n: number }>(
        `SELECT count(*)::int AS n FROM warning_version WHERE closed_at = '2026-11-12T19:11:35Z'`,
      );
      expect(closed?.n).toBe(8);
      const whole = await warningFingerprints(db);
      for (const split of ["2026-11-12T19:08:00Z", "2026-11-12T19:13:00Z"]) {
        await clear();
        await parseRecordedWarnings(db, { ...window, to: at(split) });
        await parseRecordedWarnings(db, { ...window, from: at(split) });
        expect(await warningFingerprints(db)).toEqual(whole);
      }
      await clear();
      process.env.RECORDINGS_DIR = ending;
      const commands = warningCommands(async () =>
        createDatabase({
          databaseUrl,
          applicationName: "gerlines-warnings-cli",
          maxConnections: 1,
        }),
      );
      const args = ["--sources", "nina-mowas-map", "--from", "2026-11-12T19:00:00Z"];
      expect(await commands.warnings?.([...args, "--to", "2026-11-12T19:30:00Z"])).toBe(0);
    } finally {
      write.mockRestore();
      if (before === undefined) delete process.env.RECORDINGS_DIR;
      else process.env.RECORDINGS_DIR = before;
      await clear();
      await rows(`DELETE FROM raw_object WHERE source_id = 'nina-mowas-map'`);
      await rm(ending, { recursive: true, force: true });
    }
  });

  it("keeps a refusal an error when the next snapshot carries other messages, and closes nothing", async () => {
    const mixed = await mkdtemp(join(tmpdir(), "gerlines-warnings-mixed-"));
    const before = process.env.RECORDINGS_DIR;
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      const full = await readFile(new URL("nina-mowas-mapdata-20261112T190135Z.json", FIXTURES));
      const items = JSON.parse(full.toString("utf8")) as unknown[];
      const one = Buffer.from(JSON.stringify(items.slice(0, 1)));
      await record(mixed, [
        ["nina-mowas-map", "2026-11-12T19:01:35.710Z", full],
        ["nina-mowas-map", "2026-11-12T19:06:35.000Z", Buffer.from("[]")],
        ["nina-mowas-map", "2026-11-12T19:11:35.000Z", one],
        ["nina-mowas-map", "2026-11-12T19:16:35.000Z", full],
      ]);
      await clear();
      await rows(`DELETE FROM raw_object WHERE source_id = 'nina-mowas-map'`);
      const window = {
        root: mixed,
        from: at("2026-11-12T19:00:00Z"),
        to: at("2026-11-12T19:20:00Z"),
        now: NOW,
      };
      const report = await parseRecordedWarnings(db, window);
      expect(report.failedPayloads).toBe(2);
      expect(report.implausible).toEqual({ refused: 2, confirmed: 0, superseded: 2 });
      expect(report.closures).toEqual({});
      expect(report.gaps).toBe(0);
      const payloads = await rows<{ observed_at: Date; error: string | null }>(
        `SELECT observed_at, error FROM signal_payload WHERE source_id = 'nina-mowas-map'
          ORDER BY observed_at`,
      );
      expect(payloads.map((row) => row.error === null)).toEqual([true, false, false, true]);
      expect(payloads[1]?.error).toMatch(
        /^implausible snapshot: it drops \d of 8 open messages.*; superseded by the fetch of 2026-11-12T19:11:35.000Z$/,
      );
      expect(payloads[2]?.error).toMatch(
        /^implausible snapshot: it drops \d of 8 open messages.*; superseded by the fetch of 2026-11-12T19:16:35.000Z$/,
      );
      const [closed] = await rows<{ n: number }>(
        `SELECT count(*)::int AS n FROM warning_version WHERE closed_at IS NOT NULL`,
      );
      expect(closed?.n).toBe(0);
      const [gaps] = await rows<{ n: number }>(`SELECT count(*)::int AS n FROM warning_gap`);
      expect(gaps?.n).toBe(0);
      const whole = await warningFingerprints(db);
      for (const split of ["2026-11-12T19:08:00Z", "2026-11-12T19:13:00Z"]) {
        await clear();
        await parseRecordedWarnings(db, { ...window, to: at(split) });
        await parseRecordedWarnings(db, { ...window, from: at(split) });
        expect(await warningFingerprints(db)).toEqual(whole);
      }
      await clear();
      process.env.RECORDINGS_DIR = mixed;
      const commands = warningCommands(async () =>
        createDatabase({
          databaseUrl,
          applicationName: "gerlines-warnings-cli",
          maxConnections: 1,
        }),
      );
      const args = ["--sources", "nina-mowas-map", "--from", "2026-11-12T19:00:00Z"];
      expect(await commands.warnings?.([...args, "--to", "2026-11-12T19:20:00Z"])).toBe(1);
    } finally {
      write.mockRestore();
      if (before === undefined) delete process.env.RECORDINGS_DIR;
      else process.env.RECORDINGS_DIR = before;
      await clear();
      await rows(`DELETE FROM raw_object WHERE source_id = 'nina-mowas-map'`);
      await rm(mixed, { recursive: true, force: true });
    }
  });

  it("exits 0 when every refusal of the run was confirmed", async () => {
    const mass = await mkdtemp(join(tmpdir(), "gerlines-warnings-exit-"));
    const before = process.env.RECORDINGS_DIR;
    const write = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      const full = await readFile(new URL("nina-mowas-mapdata-20261112T190135Z.json", FIXTURES));
      await record(mass, [
        ["nina-mowas-map", "2026-11-12T19:01:35.710Z", full],
        ["nina-mowas-map", "2026-11-12T19:06:35.000Z", Buffer.from("[]")],
        ["nina-mowas-map", "2026-11-12T19:11:35.000Z", Buffer.from("[]")],
      ]);
      await clear();
      await rows(`DELETE FROM raw_object WHERE source_id = 'nina-mowas-map'`);
      process.env.RECORDINGS_DIR = mass;
      const commands = warningCommands(async () =>
        createDatabase({
          databaseUrl,
          applicationName: "gerlines-warnings-cli",
          maxConnections: 1,
        }),
      );
      const window = ["--sources", "nina-mowas-map", "--from", "2026-11-12T19:00:00Z"];
      expect(await commands.warnings?.([...window, "--to", "2026-11-12T19:08:00Z"])).toBe(1);
      const later = ["--sources", "nina-mowas-map", "--from", "2026-11-12T19:08:00Z"];
      expect(await commands.warnings?.([...later, "--to", "2026-11-12T19:20:00Z"])).toBe(0);
      await clear();
      expect(await commands.warnings?.([...window, "--to", "2026-11-12T19:20:00Z"])).toBe(0);
    } finally {
      write.mockRestore();
      if (before === undefined) delete process.env.RECORDINGS_DIR;
      else process.env.RECORDINGS_DIR = before;
      await clear();
      await rows(`DELETE FROM raw_object WHERE source_id = 'nina-mowas-map'`);
      await rm(mass, { recursive: true, force: true });
    }
  });

  it("judges a gap at the earlier of the two instants, so history as known later keeps the gap", async () => {
    const back = await mkdtemp(join(tmpdir(), "gerlines-warnings-gap-"));
    try {
      const alert = await readFile(new URL("dwd-cap-de-thunderstorm-alert.zip", FIXTURES));
      const empty = await readFile(new URL("dwd-cap-empty.zip", FIXTURES));
      await record(back, [
        ["dwd-cap-warnings-de", "2026-11-12T22:31:00.000Z", alert],
        ["dwd-cap-warnings-de", "2026-11-12T22:36:00.000Z", empty],
        ["dwd-cap-warnings-de", "2026-11-12T22:41:00.000Z", alert],
      ]);
      await clear();
      await rows(`DELETE FROM raw_object WHERE source_id LIKE 'dwd-cap-warnings-%'`);
      await parseRecordedWarnings(db, {
        root: back,
        from: at("2026-11-12T22:25:00Z"),
        to: at("2026-11-12T22:50:00Z"),
        now: NOW,
      });
      const gaps = await rows<{ n: number }>(`SELECT count(*)::int AS n FROM warning_gap`);
      expect(gaps[0]?.n).toBe(1);
      expect(await inForce("2026-11-12T22:33:00Z")).toEqual([ALERT]);
      expect(await inForce("2026-11-12T22:38:00Z")).toEqual([]);
      expect(await inForce("2026-11-12T22:38:00Z", "2026-11-12T22:50:00Z")).toEqual([]);
      expect(await inForce("2026-11-12T22:33:00Z", "2026-11-12T22:38:00Z")).toEqual([ALERT]);
      expect(await inForce("2026-11-12T22:45:00Z", "2026-11-12T22:50:00Z")).toEqual([ALERT]);
    } finally {
      await clear();
      await rows(`DELETE FROM raw_object WHERE source_id LIKE 'dwd-cap-warnings-%'`);
      await rm(back, { recursive: true, force: true });
    }
  });

  it("closes a message one language dropped once the other has stored nothing for an hour", async () => {
    const stale = await mkdtemp(join(tmpdir(), "gerlines-warnings-stale-"));
    try {
      const alert = await readFile(new URL("dwd-cap-de-thunderstorm-alert.zip", FIXTURES));
      const alertEn = await readFile(new URL("dwd-cap-en-thunderstorm-alert.zip", FIXTURES));
      const rezipped = rezip(alert);
      expect(rezipped.equals(alert)).toBe(false);
      expect(readZip(rezipped)).toEqual(readZip(alert));
      const empty = await readFile(new URL("dwd-cap-empty.zip", FIXTURES));
      await record(stale, [
        ["dwd-cap-warnings-de", "2026-11-12T22:16:05.746Z", alert],
        ["dwd-cap-warnings-en", "2026-11-12T22:16:37.765Z", alertEn],
        ["dwd-cap-warnings-de", "2026-11-12T23:16:40.000Z", rezipped],
        ["dwd-cap-warnings-de", "2026-11-12T23:21:40.000Z", empty],
      ]);
      await clear();
      await rows(`DELETE FROM raw_object WHERE source_id LIKE 'dwd-cap-warnings-%'`);
      const window = {
        root: stale,
        from: at("2026-11-12T22:10:00Z"),
        to: at("2026-11-12T23:30:00Z"),
        now: NOW,
      };
      const report = await parseRecordedWarnings(db, window);
      expect(report.failedPayloads).toBe(0);
      expect(await version(ALERT)).toMatchObject({
        closed_at: new Date("2026-11-12T23:21:40.000Z"),
        closed_reason: "vanished",
      });
      const [last] = await rows<{ counts: Record<string, number> }>(
        `SELECT counts FROM signal_payload WHERE observed_at = '2026-11-12T23:21:40Z'`,
      );
      expect(last?.counts).toMatchObject({ dropped: 1, vanished: 1, staleReleased: 1 });
      const whole = await warningFingerprints(db);
      for (const split of ["2026-11-12T23:00:00Z", "2026-11-12T23:20:00Z"]) {
        await clear();
        await parseRecordedWarnings(db, { ...window, to: at(split) });
        await parseRecordedWarnings(db, { ...window, from: at(split) });
        expect(await warningFingerprints(db)).toEqual(whole);
      }
    } finally {
      await clear();
      await rows(`DELETE FROM raw_object WHERE source_id LIKE 'dwd-cap-warnings-%'`);
      await rm(stale, { recursive: true, force: true });
    }
  });

  it("marks a payload that does not read with its error and keeps the state of the one before", async () => {
    const broken = await mkdtemp(join(tmpdir(), "gerlines-warnings-broken-"));
    try {
      const store = new PayloadStore({
        root: broken,
        source: "dwd-cap-warnings-de",
        writer: "live",
        period: "day",
        contentType: "application/zip",
      });
      const payloads: [string, Buffer][] = [
        [
          "2026-11-12T22:16:05.746Z",
          await readFile(new URL("dwd-cap-de-thunderstorm-alert.zip", FIXTURES)),
        ],
        ["2026-11-12T22:21:05.000Z", Buffer.from("PK\u0005\u0006 not a whole archive")],
        [
          "2026-11-12T22:26:05.000Z",
          await readFile(new URL("dwd-cap-de-thunderstorm-alert.zip", FIXTURES)),
        ],
      ];
      for (const [moment, payload] of payloads) {
        await store.storePayload(
          {
            v: 1,
            type: "fetch",
            source: "dwd-cap-warnings-de",
            run: RUNS["dwd-cap-warnings-de"] as string,
            writer: "live",
            url: URLS["dwd-cap-warnings-de"] as string,
            method: "GET",
            startedAt: moment,
            observedAt: moment,
            durationMs: 50,
            status: 200,
            headers: {},
          },
          payload,
          createHash("sha256").update(payload).digest("hex"),
          Date.parse(moment),
        );
      }
      await store.close();
      await clear();
      await rows(`DELETE FROM raw_object WHERE source_id = 'dwd-cap-warnings-de'`);
      const report = await parseRecordedWarnings(db, { root: broken, ...WINDOW, now: NOW });
      expect(report.failedPayloads).toBe(1);
      expect(report.closures).toEqual({});
      const [errors] = await rows<{ n: number }>(
        `SELECT count(*)::int AS n FROM signal_payload WHERE error IS NOT NULL AND producer = 'signals.warnings@1'`,
      );
      expect(errors?.n).toBe(1);
      expect(await version(ALERT)).toMatchObject({ closed_at: null });
    } finally {
      await rm(broken, { recursive: true, force: true });
    }
  });
});
